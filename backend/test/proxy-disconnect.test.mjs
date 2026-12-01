import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import { start } from "./helpers/cpanel-processes.mjs";

test("client disconnects and truncated upstream streams never terminate the launcher", async () => {
  const { child, services, port } = await start({ TEST_FIXTURE: "1", TEST_MODE: "managed" });
  try {
    for (let n = 0; n < 10; n++) {
      await new Promise(resolve => {
        const request = http.get(`http://127.0.0.1:${port}/slow`, response => {
          response.on("error", resolve); response.once("data", () => { request.destroy(); resolve(); });
        });
        request.on("error", resolve);
      });
      try { await (await fetch(`http://127.0.0.1:${port}/abort`)).text(); } catch {}
    }
    assert.equal(child.exitCode, null);
    const healthy = await fetch(`http://127.0.0.1:${port}/api/health`);
    assert.equal(healthy.status, 200);
  } finally {
    if (child.exitCode === null) { const exited = once(child, "exit"); child.send("stop"); await exited; }
    for (const service of services) if (service.pid) try { process.kill(service.pid, "SIGKILL"); } catch {}
  }
});
