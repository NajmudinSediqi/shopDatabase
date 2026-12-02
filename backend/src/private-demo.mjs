import { createServer } from "node:http";
import { connectDatabase } from "./db.mjs";
import { createApiServer, configFromEnv } from "./server.mjs";
import { currentUser, register, login, normalizeEmail, sessionCookie } from "./auth.mjs";
import { loadColumns } from "./data.mjs";
import { assert } from "./errors.mjs";

const uuid = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
const databaseKey = (value) => {
  const url = new URL(value);
  assert(
    url.protocol === "mysql:" && url.pathname.length > 1,
    500,
    "Invalid demo database configuration",
  );
  return `${url.hostname.toLowerCase()}:${url.port || 3306}/${decodeURIComponent(url.pathname.slice(1))}`;
};
export function demoConfiguration(env) {
  assert(
    env.DEMO_REGISTRY_DATABASE_URL && env.DEMO_SHOPS_JSON,
    500,
    "Demo registry and shop databases must be explicitly configured",
  );
  let shops;
  try {
    shops = JSON.parse(env.DEMO_SHOPS_JSON);
  } catch {
    throw Error("DEMO_SHOPS_JSON must be a JSON array");
  }
  assert(
    Array.isArray(shops) && shops.length > 0 && shops.length <= 20,
    500,
    "Configure between 1 and 20 demo shop slots",
  );
  const keys = new Set([databaseKey(env.DEMO_REGISTRY_DATABASE_URL)]),
    ids = new Set();
  if (env.DATABASE_URL) {
    const live = databaseKey(env.DATABASE_URL);
    assert(!keys.has(live), 500, "Demo registry must not use DATABASE_URL");
    keys.add(live);
  }
  for (const shop of shops) {
    assert(
      typeof shop.id === "string" && uuid.test(shop.id) && !ids.has(shop.id),
      500,
      "Demo shop IDs must be unique UUIDs",
    );
    const key = databaseKey(shop.url);
    assert(!keys.has(key), 500, "Demo databases must be distinct from each other and DATABASE_URL");
    keys.add(key);
    ids.add(shop.id);
  }
  return { registryUrl: env.DEMO_REGISTRY_DATABASE_URL, shops };
}

// Reject global/cross-database grants and roles. Each pool is confined to one schema.
export async function assertRestrictedDatabase(sql) {
  const [{ name }] = await sql`SELECT DATABASE() AS name`;
  const grants = await sql.unsafe("SHOW GRANTS FOR CURRENT_USER");
  assert(
    grants.length > 0 &&
      grants.every((row) => {
        const grant = Object.values(row)[0];
        const schema =
          typeof grant === "string"
            ? / ON `((?:``|[^`])+)`\.\* TO /
                .exec(grant)?.[1]
                ?.replaceAll("``", "`")
                .replace(/\\([_%\\])/g, "$1")
            : undefined;
        return (
          typeof grant === "string" &&
          !grant.includes("WITH GRANT OPTION") &&
          (grant.startsWith("GRANT USAGE ON *.* TO ") || schema === name)
        );
      }),
    500,
    "Demo MySQL accounts must have grants only on their own database, without roles or grant option",
  );
}

const shopCookie = (id, secure, clear = false) =>
  `ledger_demo_shop=${id}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${clear ? 0 : 604800}${secure ? "; Secure" : ""}`;
const readShopCookie = (req) =>
  /(?:^|;\s*)ledger_demo_shop=([a-f\d-]{36})(?:;|$)/i.exec(req.headers.cookie ?? "")?.[1];
async function readBody(req) {
  assert((req.headers["content-type"] ?? "").startsWith("application/json"), 415, "JSON required");
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    assert(size <= 1024 * 1024, 413, "Request too large");
    chunks.push(chunk);
  }
  let data;
  try {
    data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    assert(false, 400, "Invalid JSON");
  }
  assert(data && typeof data === "object" && !Array.isArray(data), 400, "Invalid JSON");
  return data;
}

export async function createPrivateDemo({
  registry,
  shops,
  config,
  clock = Date.now,
  superAdminUserId = "",
  aiEnv = {},
}) {
  assert(!superAdminUserId || uuid.test(superAdminUserId), 500, "Invalid demo super admin user ID");
  // No production fallback, no on-demand database creation and no per-user process.
  const ids = new Set(shops.map((s) => s.id));
  const recorded = await registry`SELECT id,state FROM demo_shops`;
  assert(
    recorded.every((r) => ids.has(r.id)),
    500,
    "A registry shop is missing from demo configuration",
  );
  const handlers = new Map();
  for (const shop of shops) {
    const columns = await loadColumns(shop.sql);
    const [row] = await registry`SELECT state,email FROM demo_shops WHERE id=${shop.id}`;
    if (row?.state === "active") {
      const owners = await shop.sql`SELECT email FROM auth_users`;
      assert(
        owners.length === 1 && owners[0].email === row.email,
        500,
        "Active demo slot does not match its registered owner",
      );
    }
    if (!row || row.state === "free") {
      const [{ count }] = await shop.sql`SELECT COUNT(*) AS count FROM auth_users`;
      assert(Number(count) === 0, 500, "Unused demo slots must have no registered accounts");
      // A prefilled/used database is not an empty visitor slot.
      const defaults = new Set([
        "settings",
        "permissions",
        "roles",
        "expense_categories",
        "app_locks",
        "backend_migrations",
        "categories",
        "invoice_sequences",
      ]);
      for (const table of Object.keys(columns).filter((table) => !defaults.has(table))) {
        const [{ count }] = await shop.sql.unsafe(`SELECT COUNT(*) AS count FROM \`${table}\``);
        assert(Number(count) === 0, 500, "Unused demo slots must contain no business records");
      }
      await registry`INSERT IGNORE INTO demo_shops(id) VALUES (${shop.id})`;
    }
    assert(
      columns.products && columns.stock_movements?.has("exchange_rate") && columns.request_receipts,
      500,
      "Migrate each empty demo shop before starting",
    );
    const api = createApiServer({
      sql: shop.sql,
      columns,
      config: { ...config, allowSignup: false, smtpHost: undefined },
      aiEnv,
    });
    handlers.set(shop.id, { ...shop, api });
  }
  const attempts = new Map();
  function limit(req) {
    const key = req.socket.remoteAddress ?? "unknown",
      now = clock();
    if (attempts.size > 10000)
      for (const [k, v] of attempts) if (v.until <= now) attempts.delete(k);
    const previous = attempts.get(key),
      value = previous && previous.until > now ? previous : { count: 0, until: now + 60000 };
    value.count++;
    attempts.set(key, value);
    assert(value.count <= 20, 429, "Too many login or registration attempts");
  }
  return createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    const send = (status, data, error) => {
      res.statusCode = status;
      res.end(JSON.stringify({ data, ...(error ? { error: { message: error, status } } : {}) }));
    };
    try {
      const path = new URL(req.url, "http://localhost").pathname;
      if (req.method === "GET" && path === "/api/health") {
        await registry`SELECT 1`;
        send(200, { status: "ok", demo: true, reliableSubmissions: true });
        return;
      }
      if (req.method === "POST")
        assert(req.headers.origin === config.appOrigin, 403, "Untrusted request origin");
      if (req.method === "POST" && ["/api/auth/register", "/api/auth/login"].includes(path)) {
        limit(req);
        const data = await readBody(req),
          email = normalizeEmail(data.email);
        let shop, result;
        if (path.endsWith("register")) {
          assert(config.allowSignup, 403, "Demo registration is closed");
          assert(
            typeof data.password === "string" &&
              data.password.length >= 8 &&
              data.password.length <= 256,
            400,
            "Password must contain 8 to 256 characters",
          );
          const id = await registry.begin(async (tx) => {
            const duplicate = await tx`SELECT id FROM demo_shops WHERE email=${email}`;
            assert(!duplicate.length, 409, "An account already exists for this email");
            const [free] =
              await tx`SELECT id FROM demo_shops WHERE state='free' ORDER BY id LIMIT 1 FOR UPDATE`;
            assert(free, 503, "Demo capacity is full; contact the project owner");
            await tx`UPDATE demo_shops SET email=${email},state='provisioning' WHERE id=${free.id}`;
            return free.id;
          });
          shop = handlers.get(id);
          try {
            result = await register(shop.sql, data, true, { privateShop: true });
            await registry`UPDATE demo_shops SET state='active' WHERE id=${id} AND state='provisioning'`;
          } catch (error) {
            // Never reuse a possibly partially provisioned shop, even after a crash.
            await registry`UPDATE demo_shops SET state='quarantined' WHERE id=${id}`;
            throw error;
          }
        } else {
          const [row] =
            await registry`SELECT id FROM demo_shops WHERE email=${email} AND state='active'`;
          // Keep password hashing work even for unknown accounts.
          shop = row ? handlers.get(row.id) : handlers.values().next().value;
          if (!row) {
            const { checkPassword } = await import("./auth.mjs");
            await checkPassword(data.password, `scrypt:${"0".repeat(32)}:${"0".repeat(128)}`);
            assert(false, 401, "Invalid email or password");
          }
          result = await login(shop.sql, data);
        }
        res.setHeader("Set-Cookie", [
          sessionCookie(result.token, config.production),
          shopCookie(shop.id, config.production),
        ]);
        send(200, { user: result.user });
        return;
      }
      const id = readShopCookie(req),
        shop = id && handlers.get(id);
      const [active] = shop
        ? await registry`SELECT id FROM demo_shops WHERE id=${id} AND state='active'`
        : [];
      const account = active ? await currentUser(shop.sql, req) : null;
      if (!account) {
        if (req.method === "GET" && path === "/api/auth/session") {
          send(200, { user: null });
          return;
        }
        if (req.method === "GET" && path === "/api/branding") {
          send(200, {
            platform_title: "دموی فروشگاه — اطلاعات آزمایشی",
            branding_version: "private-demo",
          });
          return;
        }
        if (req.method === "GET" && path === "/api/branding/favicon") {
          res.statusCode = 204;
          res.end();
          return;
        }
        assert(false, 401, "Please sign in to your private demo shop");
      }
      const isSuperAdmin = !!superAdminUserId && account.id === superAdminUserId;
      if (req.method === "GET" && path === "/api/demo/access") {
        send(200, { demo: true, superAdmin: isSuperAdmin });
        return;
      }
      if (path.startsWith("/api/demo/admin/")) {
        assert(isSuperAdmin, 403, "Only the demo super administrator may inspect visitor shops");
        assert(req.method === "GET", 405, "Read-only demo administration");
        const tables = [
          "products",
          "customers",
          "suppliers",
          "sales",
          "purchases",
          "expenses",
          "employees",
          "salary_payments",
          "stock_movements",
          "customer_payments",
          "supplier_payments",
          "customer_debts",
          "supplier_debts",
          "categories",
        ];
        const url = new URL(req.url, "http://localhost");
        if (path === "/api/demo/admin/users") {
          const visitors = [];
          for (const slot of await registry`SELECT id,email,created_at FROM demo_shops WHERE state='active' ORDER BY created_at DESC`) {
            const target = handlers.get(slot.id);
            const [person] =
              await target.sql`SELECT u.id,u.email,p.full_name,u.created_at FROM auth_users u LEFT JOIN profiles p ON p.id=u.id LIMIT 1`;
            const counts = {};
            for (const table of tables) {
              const [count] = await target.sql.unsafe(`SELECT COUNT(*) AS total FROM \`${table}\``);
              counts[table] = Number(count.total);
            }
            const [session] =
              await target.sql`SELECT MAX(created_at) AS latest_login FROM auth_sessions`;
            visitors.push({
              shopId: slot.id,
              ...person,
              counts,
              latestLoginAt: session.latest_login,
            });
          }
          send(200, visitors);
          return;
        }
        assert(path === "/api/demo/admin/records", 404, "Unknown demo administration endpoint");
        const targetId = url.searchParams.get("shop"),
          table = url.searchParams.get("table");
        assert(tables.includes(table), 400, "Unsupported data table");
        const [targetSlot] =
          await registry`SELECT id FROM demo_shops WHERE id=${targetId} AND state='active'`;
        assert(targetSlot && handlers.has(targetId), 404, "Visitor shop not found");
        const page = Number(url.searchParams.get("page") ?? 1);
        assert(Number.isInteger(page) && page >= 1 && page <= 100000, 400, "Invalid page");
        const target = handlers.get(targetId);
        const [count] = await target.sql.unsafe(`SELECT COUNT(*) AS total FROM \`${table}\``);
        const rows = await target.sql.unsafe(
          `SELECT * FROM \`${table}\` ORDER BY created_at DESC,id DESC LIMIT 20 OFFSET ?`,
          [(page - 1) * 20],
        );
        send(200, { rows, total: Number(count.total), page, size: 20 });
        return;
      }
      assert(
        !path.startsWith("/api/users/") && path !== "/api/auth/invitation",
        403,
        "Invitations are disabled in the private demo",
      );
      if (req.method === "POST" && path === "/api/profile/update") {
        const data = await readBody(req);
        assert(
          data.email === undefined || normalizeEmail(data.email) === account.email,
          403,
          "Email changes are disabled in the demo",
        );
        const { updateProfile } = await import("./auth.mjs");
        send(200, await updateProfile(shop.sql, req, data));
        return;
      }
      shop.api.emit("request", req, res);
    } catch (error) {
      send(
        error.status ?? (error.code === "ER_DUP_ENTRY" ? 409 : 500),
        null,
        error.status ? error.message : "Demo request failed",
      );
    }
  });
}

export async function startPrivateDemo(env = process.env) {
  const settings = demoConfiguration(env),
    config = configFromEnv(env),
    pools = [];
  try {
    const registry = connectDatabase(settings.registryUrl, { connectionLimit: 2 });
    pools.push(registry);
    await assertRestrictedDatabase(registry);
    const shops = [];
    for (const item of settings.shops) {
      const sql = connectDatabase(item.url, { connectionLimit: 1 });
      pools.push(sql);
      await assertRestrictedDatabase(sql);
      shops.push({ id: item.id, sql });
    }
    const server = await createPrivateDemo({
      registry,
      shops,
      config,
      superAdminUserId: env.DEMO_SUPER_ADMIN_USER_ID ?? "",
      aiEnv: env,
    });
    server.requestTimeout = 30000;
    server.headersTimeout = 15000;
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(Number(env.PORT ?? 3001), env.HOST ?? "127.0.0.1", () => {
        server.removeListener("error", reject);
        resolve();
      });
    });
    let closing;
    const closePools = () => (closing ??= Promise.allSettled(pools.map((sql) => sql.end())));
    const shutdown = () =>
      server.close(async () => {
        await closePools();
        process.exit(0);
      });
    for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, shutdown);
    server.once("close", () => {
      for (const signal of ["SIGINT", "SIGTERM"]) process.removeListener(signal, shutdown);
      void closePools();
    });
    return server;
  } catch (error) {
    await Promise.allSettled(pools.map((sql) => sql.end()));
    throw error;
  }
}
