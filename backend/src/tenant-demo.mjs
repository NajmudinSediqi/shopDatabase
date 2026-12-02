import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { connectDatabase, insertRecord, lockIdentity, quote } from "./db.mjs";
import { assert } from "./errors.mjs";
import { currentUser, normalizeEmail, hashPassword, login, sessionCookie } from "./auth.mjs";
import { createApiServer, configFromEnv } from "./server.mjs";
import { loadColumns } from "./data.mjs";
import { initializeTenant, tenantDatabaseUrl } from "./prepare-tenant-demo.mjs";
import { tenantSql, tenantTables } from "./tenant-sql.mjs";

async function body(req) {
  assert((req.headers["content-type"] ?? "").startsWith("application/json"), 415, "JSON required");
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    assert(size <= 1024 * 1024, 413, "Request too large");
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks));
    assert(value && typeof value === "object" && !Array.isArray(value), 400, "Invalid JSON");
    return value;
  } catch {
    assert(false, 400, "Invalid JSON");
  }
}
export async function createTenantDemo({
  sql,
  config = configFromEnv(),
  superAdminUserId = "",
  aiEnv = {},
}) {
  const [ready] = await sql`SELECT ready FROM demo_tenant_schema WHERE id=1`;
  assert(ready?.ready, 500, "Prepare the single-database demo before starting");
  assert(
    !superAdminUserId || /^[a-f\d-]{36}$/i.test(superAdminUserId),
    500,
    "Invalid demo super admin ID",
  );
  const attempts = new Map();
  function limit(req) {
    const now = Date.now(),
      key = req.socket.remoteAddress ?? "unknown";
    if (attempts.size > 10000)
      for (const [ip, record] of attempts) if (record.until < now) attempts.delete(ip);
    const item = attempts.get(key);
    const record = item && item.until > now ? item : { count: 0, until: now + 60000 };
    record.count++;
    attempts.set(key, record);
    assert(record.count <= 20, 429, "Too many authentication attempts");
  }
  const handlers = new Map();
  async function handler(uid) {
    if (handlers.has(uid)) return handlers.get(uid);
    const scoped = tenantSql(sql, uid),
      columns = await loadColumns(scoped);
    const api = createApiServer({
      sql: scoped,
      columns,
      config: { ...config, allowSignup: false, smtpHost: undefined },
      aiEnv,
    });
    // A bounded cache of request handlers, never a connection or process per tenant.
    if (handlers.size >= 100) handlers.delete(handlers.keys().next().value);
    handlers.set(uid, api);
    return api;
  }
  const adminTables = [...tenantTables].filter(
    (t) =>
      ![
        "settings",
        "user_roles",
        "roles",
        "profiles",
        "invoice_sequences",
        "request_receipts",
        "assistant_chats",
      ].includes(t),
  );
  return createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    const send = (status, data, error) => {
      res.statusCode = status;
      res.end(JSON.stringify({ data, ...(error ? { error: { message: error, status } } : {}) }));
    };
    try {
      const url = new URL(req.url, "http://localhost"),
        path = url.pathname;
      if (req.method === "POST")
        assert(req.headers.origin === config.appOrigin, 403, "Untrusted request origin");
      if (req.method === "GET" && path === "/api/health") {
        await sql`SELECT 1`;
        send(200, {
          status: "ok",
          demo: true,
          tenantMode: "shared-database",
          reliableSubmissions: true,
        });
        return;
      }
      if (req.method === "POST" && ["/api/auth/register", "/api/auth/login"].includes(path)) {
        limit(req);
        const data = await body(req);
        let result;
        if (path.endsWith("register")) {
          assert(config.allowSignup, 403, "Demo registration is closed");
          const email = normalizeEmail(data.email),
            password = await hashPassword(data.password);
          result = await sql.begin(async (tx) => {
            await lockIdentity(tx);
            const existing = await tx`SELECT id FROM auth_users WHERE email=${email}`;
            assert(!existing.length, 409, "An account already exists for this email");
            const id = randomUUID();
            await insertRecord(tx, "auth_users", {
              id,
              email,
              password_hash: password,
              metadata: {
                full_name: String(data.fullName ?? "")
                  .trim()
                  .slice(0, 100),
                demo_private_shop: 1,
              },
            });
            await initializeTenant(tx, id);
            const scoped = tenantSql(tx, id);
            await insertRecord(scoped, "profiles", {
              id,
              email,
              full_name:
                String(data.fullName ?? "")
                  .trim()
                  .slice(0, 100) || email.split("@")[0],
            });
            await insertRecord(scoped, "user_roles", { user_id: id, role: "admin", role_id: null });
            return login(tx, data);
          });
        } else {
          result = await login(sql, data);
          const member = await sql`SELECT uid FROM demo_tenants WHERE uid=${result.user.id}`;
          assert(member.length, 403, "This account has no private demo shop");
        }
        res.setHeader("Set-Cookie", sessionCookie(result.token, config.production));
        send(200, { user: result.user });
        return;
      }
      const account = await currentUser(sql, req);
      if (!account) {
        if (req.method === "GET" && path === "/api/auth/session") {
          send(200, { user: null });
          return;
        }
        if (req.method === "GET" && path === "/api/branding") {
          send(200, {
            platform_title: "دموی فروشگاه — اطلاعات خصوصی آزمایشی",
            branding_version: "tenant-demo",
          });
          return;
        }
        if (req.method === "GET" && path === "/api/branding/favicon") {
          res.statusCode = 204;
          res.end();
          return;
        }
        assert(false, 401, "Please sign in");
      }
      const [member] = await sql`SELECT uid FROM demo_tenants WHERE uid=${account.id}`;
      assert(member, 403, "Private demo shop not found");
      const superAdmin = !!superAdminUserId && account.id === superAdminUserId;
      if (req.method === "GET" && path === "/api/demo/access") {
        send(200, { demo: true, superAdmin });
        return;
      }
      if (path.startsWith("/api/demo/admin/")) {
        assert(superAdmin, 403, "Only the demo super administrator may inspect other users");
        assert(req.method === "GET", 405, "Read-only demo administration");
        if (path === "/api/demo/admin/users") {
          const users =
            await sql`SELECT u.id,u.id AS shopId,u.email,p.full_name,u.created_at,(SELECT MAX(created_at) FROM auth_sessions s WHERE s.user_id=u.id) AS latestLoginAt FROM auth_users u JOIN demo_tenants d ON d.uid=u.id LEFT JOIN profiles p ON p.id=u.id AND p.uid=u.id ORDER BY u.created_at DESC`;
          for (const user of users) user.counts = {};
          for (const table of adminTables) {
            const counts = await sql.unsafe(
              `SELECT uid,COUNT(*) AS count FROM ${quote(table)} GROUP BY uid`,
            );
            const byId = new Map(counts.map((c) => [c.uid, Number(c.count)]));
            for (const user of users) user.counts[table] = byId.get(user.id) ?? 0;
          }
          send(200, users);
          return;
        }
        assert(path === "/api/demo/admin/records", 404, "Unknown endpoint");
        const uid = url.searchParams.get("shop"),
          table = url.searchParams.get("table"),
          page = Number(url.searchParams.get("page") ?? 1);
        assert(
          adminTables.includes(table) && Number.isInteger(page) && page > 0 && page <= 100000,
          400,
          "Invalid table or page",
        );
        const [target] = await sql`SELECT uid FROM demo_tenants WHERE uid=${uid}`;
        assert(target, 404, "Visitor not found");
        const [count] = await sql.unsafe(
          `SELECT COUNT(*) AS total FROM ${quote(table)} WHERE uid=?`,
          [uid],
        );
        const rows = await sql.unsafe(
          `SELECT * FROM ${quote(table)} WHERE uid=? ORDER BY id DESC LIMIT 20 OFFSET ?`,
          [uid, (page - 1) * 20],
        );
        send(200, { rows, total: Number(count.total), page, size: 20 });
        return;
      }
      assert(
        !path.startsWith("/api/users/") && path !== "/api/auth/invitation",
        403,
        "Each demo visitor owns one private shop; invitations are disabled",
      );
      // Auth session establishes the tenant. No query string, cookie hint or body uid can switch it.
      (await handler(account.id)).emit("request", req, res);
    } catch (error) {
      send(
        error.status ?? (error.code === "ER_DUP_ENTRY" ? 409 : 500),
        null,
        error.status ? error.message : "Demo request failed",
      );
    }
  });
}
export async function startTenantDemo(env = process.env) {
  const sql = connectDatabase(tenantDatabaseUrl(env), { connectionLimit: 5 });
  try {
    const server = await createTenantDemo({
      sql,
      config: configFromEnv(env),
      superAdminUserId: env.DEMO_SUPER_ADMIN_USER_ID ?? "",
      aiEnv: env,
    });
    server.requestTimeout = 30000;
    server.headersTimeout = 15000;
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(Number(env.PORT ?? 3001), env.HOST ?? "127.0.0.1", resolve);
    });
    let closing;
    const closePool = () => (closing ??= sql.end());
    const shutdown = () =>
      server.close(async () => {
        await closePool();
        process.exit(0);
      });
    for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, shutdown);
    server.once("close", () => {
      for (const signal of ["SIGINT", "SIGTERM"]) process.removeListener(signal, shutdown);
      void closePool();
    });
    return server;
  } catch (error) {
    await sql.end();
    throw error;
  }
}
