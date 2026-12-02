// cPanel/lsnode loads this CommonJS entry. Keep .output as generated build output.
const path = require("node:path");
const { startLauncher } = require("./launcher.cjs");
process.chdir(__dirname);
try {
  process.loadEnvFile(path.join(__dirname, ".env"));
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
process.env.NODE_ENV = "production";
if (
  !(process.env.DEMO_TENANT_MODE === "true"
    ? process.env.DEMO_DATABASE_URL && process.env.DEMO_DATABASE_NAME
    : process.env.DEMO_PRIVATE_SHOPS === "true"
      ? process.env.DEMO_REGISTRY_DATABASE_URL && process.env.DEMO_SHOPS_JSON
      : process.env.DATABASE_URL) ||
  !process.env.APP_ORIGIN
)
  throw Error("Set DATABASE_URL and APP_ORIGIN in .env or cPanel environment variables");
startLauncher({ root: __dirname });
