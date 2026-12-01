import { readdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { createServer } from "node:net";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
const root = new URL("../.output/public/", import.meta.url);
const port = await new Promise(resolve => {
  const server = createServer(); server.listen(0, "127.0.0.1", () => {
    const port = server.address().port; server.close(() => resolve(port));
  });
});
const child = spawn(process.execPath, [fileURLToPath(new URL("../.output/server/index.mjs", import.meta.url))], {
  env: { ...process.env, PORT: String(port), NITRO_PORT: String(port), HOST: "127.0.0.1", NITRO_HOST: "127.0.0.1", BACKEND_URL: "http://127.0.0.1:1", NODE_ENV: "production" },
  stdio: "ignore", windowsHide: true,
});
try {
  const deadline = Date.now() + 20000; let response;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw Error("Offline shell renderer exited before startup");
    try { response = await fetch(`http://127.0.0.1:${port}/`, { headers: { "X-TSS_SHELL": "true" }, signal: AbortSignal.timeout(4000) }); if (response.ok) break; } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  if (!response?.ok) throw Error("Offline shell rendering failed");
  const shell = await response.text();
  if (!shell.includes("<html") || !shell.includes("/assets/")) throw Error("Invalid offline shell");
  await writeFile(new URL("_shell.html", root), shell);
} finally {
  if (child.exitCode === null) {
    const exited = once(child, "exit"); child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), 1500);
    await exited; clearTimeout(timer);
  }
}
const assets = [];
async function walk(base, prefix) {
  for (const entry of await readdir(base, { withFileTypes: true })) {
    if (entry.isDirectory()) await walk(new URL(`${entry.name}/`, base), `${prefix}${entry.name}/`);
    else if (!entry.name.endsWith(".map")) assets.push(`${prefix}${entry.name}`);
  }
}
await walk(new URL("assets/", root), "/assets/");
assets.sort();
const worker = await readFile(new URL("../public/sw.js", import.meta.url), "utf8");
const html = await readFile(new URL("offline.html", root), "utf8");
const version = createHash("sha256").update(JSON.stringify(assets) + worker + html).digest("hex").slice(0, 16);
await writeFile(new URL("offline-assets.json", root), JSON.stringify(assets));
await writeFile(new URL("sw.js", root), worker.replaceAll("__NOOR_BUILD__", version));
console.info(`Offline recovery shell and ${assets.length} public assets prepared. No private API responses cached.`);
