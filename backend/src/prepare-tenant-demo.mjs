import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { connectDatabase, quote } from "./db.mjs";
import { migrate } from "./migrate.mjs";
import { tenantTables, tenantViews } from "./tenant-sql.mjs";
import { assert } from "./errors.mjs";

export const templateUid = "00000000-0000-4000-8000-000000000000";
export function tenantDatabaseUrl(env) {
  assert(env.DEMO_TENANT_MODE === "true", 500, "DEMO_TENANT_MODE=true is required");
  assert(
    env.DEMO_DATABASE_URL && env.DEMO_DATABASE_NAME,
    500,
    "Set DEMO_DATABASE_URL and DEMO_DATABASE_NAME for the dedicated demo database",
  );
  const url = new URL(env.DEMO_DATABASE_URL);
  assert(
    url.protocol === "mysql:" &&
      decodeURIComponent(url.pathname.slice(1)) === env.DEMO_DATABASE_NAME,
    500,
    "Demo database URL must match DEMO_DATABASE_NAME",
  );
  assert(
    /demo/i.test(env.DEMO_DATABASE_NAME),
    500,
    "Use an explicitly named demo database, never the live shop database",
  );
  return env.DEMO_DATABASE_URL;
}

export async function prepareTenantDemo(sql) {
  // Separate opt-in schema work: never placed in stable backend/migrations.
  await migrate(sql);
  await sql`CREATE TABLE IF NOT EXISTS demo_tenant_schema (id INT PRIMARY KEY, ready BOOLEAN NOT NULL DEFAULT FALSE)`;
  const [marker] = await sql`SELECT ready FROM demo_tenant_schema WHERE id=1`;
  if (marker?.ready) return;
  const owners = await sql`SELECT id FROM auth_users`;
  assert(
    owners.length <= 1,
    409,
    "Existing multi-user data cannot be assigned automatically. Use an empty demo database or review ownership first.",
  );
  if (!owners.length)
    for (const table of [
      "products",
      "sales",
      "purchases",
      "expenses",
      "customers",
      "suppliers",
      "employees",
    ]) {
      const [count] = await sql.unsafe(`SELECT COUNT(*) AS total FROM ${quote(table)}`);
      assert(
        Number(count.total) === 0,
        409,
        "Business data without an owner needs ownership review before tenant preparation",
      );
    }
  const owner = owners[0]?.id ?? templateUid;
  await sql`INSERT IGNORE INTO demo_tenant_schema(id,ready) VALUES(1,FALSE)`;
  await sql`CREATE TABLE IF NOT EXISTS demo_tenants (uid CHAR(36) PRIMARY KEY, created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), FOREIGN KEY(uid) REFERENCES auth_users(id) ON DELETE CASCADE)`;
  for (const table of tenantTables) {
    const cols = await sql.unsafe(`SHOW COLUMNS FROM ${quote(table)}`);
    if (!cols.some((c) => c.Field === "uid"))
      await sql.unsafe(
        `ALTER TABLE ${quote(table)} ADD COLUMN uid CHAR(36) NOT NULL DEFAULT '${owner}', ADD INDEX demo_uid(uid)`,
      );
    // Non-UUID natural keys must be unique within a shop, not across visitors.
    const indexes = await sql.unsafe(`SHOW INDEX FROM ${quote(table)}`);
    const grouped = new Map();
    for (const index of indexes)
      if (!index.Non_unique) {
        const list = grouped.get(index.Key_name) ?? [];
        list.push(index);
        grouped.set(index.Key_name, list);
      }
    for (const [name, list] of grouped) {
      const keys = list.sort((a, b) => a.Seq_in_index - b.Seq_in_index).map((i) => i.Column_name);
      const natural =
        (table === "settings" && name === "PRIMARY") ||
        (table === "invoice_sequences" && name === "PRIMARY") ||
        keys.some((k) => ["name", "code", "invoice_code"].includes(k));
      if (!natural || keys.includes("uid")) continue;
      await sql.unsafe(
        `ALTER TABLE ${quote(table)} DROP ${name === "PRIMARY" ? "PRIMARY KEY" : `INDEX ${quote(name)}`}, ADD ${name === "PRIMARY" ? "PRIMARY KEY" : `UNIQUE INDEX ${quote(name)}`} (uid,${keys.map(quote).join(",")})`,
      );
    }
  }
  // Original aggregate views remain valid because all UUID identities are global.
  // Wrap every exposed view with the owning entity's uid before applying read scope.
  for (const [view, [entity, key]] of Object.entries(tenantViews)) {
    const saved = `demo_all_${view}`;
    const exists =
      await sql`SELECT TABLE_NAME FROM information_schema.VIEWS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=${saved}`;
    if (!exists.length) {
      const [definition] = await sql.unsafe(`SHOW CREATE VIEW ${quote(view)}`);
      const select = definition["Create View"].replace(/^[\s\S]*?\bAS\s+/i, "");
      await sql.unsafe(`CREATE VIEW ${quote(saved)} AS ${select}`);
    }
    await sql.unsafe(
      `CREATE OR REPLACE VIEW ${quote(view)} AS SELECT v.*,p.uid FROM ${quote(saved)} v JOIN ${quote(entity)} p ON p.id=v.${quote(key)}`,
    );
  }
  // Enforce same-tenant foreign references even when a guessed UUID is submitted.
  const references =
    await sql`SELECT TABLE_NAME,COLUMN_NAME,REFERENCED_TABLE_NAME,REFERENCED_COLUMN_NAME FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA=DATABASE() AND REFERENCED_TABLE_NAME IS NOT NULL`;
  for (const table of tenantTables) {
    const ownRefs = references.filter(
      (r) => r.TABLE_NAME === table && tenantTables.has(r.REFERENCED_TABLE_NAME),
    );
    for (const operation of ["INSERT", "UPDATE"]) {
      const name = `demo_${table}_${operation.toLowerCase()}`;
      const exists =
        await sql`SELECT TRIGGER_NAME FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=DATABASE() AND TRIGGER_NAME=${name}`;
      if (exists.length) continue;
      let checks = ownRefs
        .map(
          (r) =>
            `IF NEW.${quote(r.COLUMN_NAME)} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ${quote(r.REFERENCED_TABLE_NAME)} WHERE ${quote(r.REFERENCED_COLUMN_NAME)}=NEW.${quote(r.COLUMN_NAME)} AND uid=NEW.uid) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Cross-tenant reference rejected'; END IF;`,
        )
        .join(" ");
      const columns = await sql.unsafe(`SHOW COLUMNS FROM ${quote(table)}`);
      for (const key of ["user_id", "created_by", ...(table === "profiles" ? ["id"] : [])])
        if (columns.some((c) => c.Field === key))
          checks += ` IF NEW.${quote(key)} IS NOT NULL AND NEW.${quote(key)}<>NEW.uid THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Cross-tenant identity rejected'; END IF;`;
      const unchanged =
        operation === "UPDATE"
          ? "IF NEW.uid<>OLD.uid THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Tenant ownership is immutable'; END IF;"
          : "";
      await sql.unsafe(
        `CREATE TRIGGER ${quote(name)} BEFORE ${operation} ON ${quote(table)} FOR EACH ROW BEGIN ${unchanged} ${checks} IF NEW.uid IS NULL THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Tenant is required'; END IF; END`,
      );
    }
  }
  // Preserve the old single-owner records; never reset/import/drop business data.
  if (owners.length) {
    await sql`INSERT IGNORE INTO demo_tenants(uid) VALUES(${owner})`;
    await sql`UPDATE auth_users SET metadata=JSON_SET(metadata,'$.demo_private_shop',1) WHERE id=${owner}`;
  }
  // Preserve clean settings/category templates separately for future automatic signup.
  await sql`CREATE TABLE IF NOT EXISTS demo_tenant_defaults (name VARCHAR(64) PRIMARY KEY, records LONGTEXT NOT NULL)`;
  // Never copy an existing owner's contact details, logo, categories or roles to visitors.
  if (owners.length) await sql`INSERT IGNORE INTO settings(id,uid) VALUES(1,${templateUid})`;
  for (const table of ["settings", "permissions", "roles", "categories", "expense_categories"]) {
    const source = owners.length ? templateUid : owner;
    const rows =
      table === "permissions"
        ? await sql.unsafe("SELECT * FROM permissions WHERE uid=? AND is_system=TRUE", [owner])
        : await sql.unsafe(`SELECT * FROM ${quote(table)} WHERE uid=?`, [source]);
    await sql`INSERT IGNORE INTO demo_tenant_defaults(name,records) VALUES(${table},${JSON.stringify(rows)})`;
  }
  for (const table of tenantTables)
    await sql.unsafe(`ALTER TABLE ${quote(table)} ALTER COLUMN uid DROP DEFAULT`);
  await sql`UPDATE demo_tenant_schema SET ready=TRUE WHERE id=1`;
}

export async function initializeTenant(tx, uid) {
  await tx`INSERT INTO demo_tenants(uid) VALUES(${uid})`;
  for (const table of ["settings", "permissions", "roles", "categories", "expense_categories"]) {
    const [saved] = await tx`SELECT records FROM demo_tenant_defaults WHERE name=${table}`;
    for (const original of JSON.parse(saved?.records ?? "[]")) {
      const row = { ...original, uid };
      if (!["settings", "permissions"].includes(table)) row.id = randomUUID();
      delete row.created_at;
      delete row.updated_at;
      const keys = Object.keys(row);
      await tx.unsafe(
        `INSERT INTO ${quote(table)} (${keys.map(quote)}) VALUES(${keys.map(() => "?")})`,
        keys.map((key) =>
          typeof row[key] === "object" && row[key] !== null ? JSON.stringify(row[key]) : row[key],
        ),
      );
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let sql;
  try {
    sql = connectDatabase(tenantDatabaseUrl(process.env));
    await prepareTenantDemo(sql);
    console.info(
      "Single-database tenant demo ready. New signups create private shops automatically.",
    );
  } catch (error) {
    console.error(
      "Tenant demo preparation failed:",
      error.status
        ? error.message
        : (error.code ?? "Check demo configuration and schema privileges"),
    );
    process.exitCode = 1;
  } finally {
    await sql?.end();
  }
}
