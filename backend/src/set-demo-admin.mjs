import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { connectDatabase } from "./db.mjs";
import { normalizeEmail } from "./auth.mjs";
import { tenantDatabaseUrl } from "./prepare-tenant-demo.mjs";
// Run by the trusted cPanel account owner, never exposed as a public API.
const email = normalizeEmail(process.argv[2] ?? "");
const sql = connectDatabase(tenantDatabaseUrl(process.env), { connectionLimit: 1 });
try {
  const [user] =
    await sql`SELECT u.id FROM auth_users u JOIN demo_tenants d ON d.uid=u.id WHERE u.email=${email}`;
  if (!user)
    throw Error(
      "Register and verify your own demo account first. No environment settings were changed.",
    );
  const path = resolve(process.argv[3] ?? ".env"),
    text = await readFile(path, "utf8");
  const line = `DEMO_SUPER_ADMIN_USER_ID=${user.id}`;
  const updated = /^DEMO_SUPER_ADMIN_USER_ID=.*$/m.test(text)
    ? text.replace(/^DEMO_SUPER_ADMIN_USER_ID=.*$/m, line)
    : `${text.trimEnd()}\n${line}\n`;
  await writeFile(path, updated, { mode: 0o600 });
  console.info(
    "Super-admin binding saved to the private environment file. Restart only the demo app. No business data was changed.",
  );
} finally {
  await sql.end();
}
