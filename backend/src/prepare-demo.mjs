import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { connectDatabase } from "./db.mjs";
import { migrate, splitStatements } from "./migrate.mjs";
import { demoConfiguration, assertRestrictedDatabase } from "./private-demo.mjs";

export async function preparePrivateDemo(env = process.env) {
  if (env.DEMO_PRIVATE_SHOPS !== "true") throw Error("DEMO_PRIVATE_SHOPS=true is required");
  const config = demoConfiguration(env);
  const registry = connectDatabase(config.registryUrl, { connectionLimit: 1 });
  try {
    await assertRestrictedDatabase(registry);
    for (const statement of splitStatements(
      await readFile(new URL("../demo-registry.sql", import.meta.url), "utf8"),
    ))
      await registry.unsafe(statement);
  } finally {
    await registry.end();
  }
  for (const shop of config.shops) {
    const sql = connectDatabase(shop.url, { connectionLimit: 1 });
    try {
      await assertRestrictedDatabase(sql);
      await migrate(sql);
    } finally {
      await sql.end();
    }
  }
  console.info(
    "Dedicated demo registry and shop schemas are ready. No accounts or business data were imported.",
  );
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  preparePrivateDemo().catch(() => {
    console.error(
      "Demo preparation failed. Check dedicated database configuration and restricted account grants.",
    );
    process.exitCode = 1;
  });
}
