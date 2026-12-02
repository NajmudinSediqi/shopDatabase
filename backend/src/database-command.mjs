import { connectDatabase } from "./db.mjs";
import { migrate } from "./migrate.mjs";
import { tenantDatabaseUrl, prepareTenantDemo } from "./prepare-tenant-demo.mjs";
const demo = process.env.DEMO_TENANT_MODE === "true";
const sql = connectDatabase(demo ? tenantDatabaseUrl(process.env) : process.env.DATABASE_URL);
try {
  await (demo ? prepareTenantDemo(sql) : migrate(sql));
  console.info(demo ? "Tenant demo schema ready." : "Database migrations complete.");
} catch (error) {
  console.error(
    "Database preparation failed:",
    error.status ? error.message : (error.code ?? "Check configuration and schema privileges"),
  );
  process.exitCode = 1;
} finally {
  await sql.end();
}
