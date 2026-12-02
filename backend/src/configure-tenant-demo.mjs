import { readFile, writeFile } from "node:fs/promises";
import { parseEnv } from "node:util";
import { resolve, dirname } from "node:path";

// Local/cPanel configuration only; does not connect to a database or print secrets.
const name = process.argv[2];
if (!name || !/^[a-zA-Z0-9_]*demo[a-zA-Z0-9_]*$/i.test(name))
  throw Error(
    "Usage: node backend/src/configure-tenant-demo.mjs YOUR_DEMO_DATABASE_NAME [env-file]",
  );
const path = resolve(process.argv[3] ?? ".env");
const text = await readFile(path, "utf8"),
  env = parseEnv(text);
let source = env.DEMO_DATABASE_URL || env.DATABASE_URL;
if (!source) {
  try {
    const backend = parseEnv(await readFile(resolve(dirname(path), "backend/.env"), "utf8"));
    source = backend.DEMO_DATABASE_URL || backend.DATABASE_URL;
  } catch {}
}
if (!source)
  throw Error("Set your existing MySQL DATABASE_URL privately first; no credentials were changed.");
const url = new URL(source);
if (url.protocol !== "mysql:") throw Error("Existing database URL must use mysql://");
url.pathname = `/${name}`;
const fields = {
  DEMO_TENANT_MODE: "true",
  DEMO_PRIVATE_SHOPS: "false",
  ALLOW_SIGNUP: "true",
  DEMO_DATABASE_NAME: name,
  DEMO_DATABASE_URL: url.href,
};
let updated = text;
for (const [key, value] of Object.entries(fields)) {
  const line = `${key}=${JSON.stringify(value)}`;
  const pattern = new RegExp(`^${key}=.*$`, "m");
  updated = pattern.test(updated)
    ? updated.replace(pattern, () => line)
    : `${updated.trimEnd()}\n${line}\n`;
}
await writeFile(path, updated, { mode: 0o600 });
console.info(
  "Demo tenant mode configured. Existing DATABASE_URL was preserved. No connection was made; ensure the configured MySQL user is assigned to this demo database.",
);
