import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:net";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import { testDatabase } from "./database.mjs";
import { prepareTenantDemo } from "../src/prepare-tenant-demo.mjs";
import { createTenantDemo } from "../src/tenant-demo.mjs";
const { startLauncher } = createRequire(import.meta.url)("../../deploy/cpanel/launcher.cjs");

test(
  "built demo uses one database: two browser accounts have private pages and only the owner can inspect users",
  { skip: process.env.RUN_TENANT_BROWSER !== "1", timeout: 180000 },
  async () => {
    const db = await testDatabase({ triggers: true, demo: true });
    let bootstrap, app, browser;
    try {
      await prepareTenantDemo(db.sql);
      bootstrap = await createTenantDemo({
        sql: db.sql,
        config: { appOrigin: "http://localhost:8080", production: false, allowSignup: true },
      });
      bootstrap.listen(0, "127.0.0.1");
      await once(bootstrap, "listening");
      const response = await fetch(
        `http://127.0.0.1:${bootstrap.address().port}/api/auth/register`,
        {
          method: "POST",
          headers: { origin: "http://localhost:8080", "content-type": "application/json" },
          body: JSON.stringify({ email: "owner@example.test", password: "isolated-test-password" }),
        },
      );
      assert.equal(response.status, 200);
      const owner = (await response.json()).data.user;
      await new Promise((resolve) => bootstrap.close(resolve));
      bootstrap = null;
      const port = await new Promise((resolve) => {
        const s = createServer();
        s.listen(0, "127.0.0.1", () => {
          const port = s.address().port;
          s.close(() => resolve(port));
        });
      });
      const origin = `http://127.0.0.1:${port}`;
      app = startLauncher({
        root: fileURLToPath(new URL("../../", import.meta.url)),
        port,
        exit: () => {},
        env: {
          ...process.env,
          DEMO_TENANT_MODE: "true",
          DEMO_PRIVATE_SHOPS: "false",
          DEMO_DATABASE_NAME: new URL(db.url).pathname.slice(1),
          DEMO_DATABASE_URL: db.url,
          DEMO_SUPER_ADMIN_USER_ID: owner.id,
          APP_ORIGIN: origin,
          NODE_ENV: "test",
          ALLOW_SIGNUP: "true",
        },
      });
      assert(await app.ready);
      browser = await chromium.launch({
        headless: true,
        ...(process.env.PLAYWRIGHT_EXECUTABLE
          ? { executablePath: process.env.PLAYWRIGHT_EXECUTABLE }
          : process.platform === "win32"
            ? { channel: "chrome" }
            : {}),
      });
      const a = await browser.newContext(),
        b = await browser.newContext();
      assert.equal(
        (
          await a.request.post(origin + "/api/auth/login", {
            headers: { origin },
            data: { email: "owner@example.test", password: "isolated-test-password" },
          })
        ).status(),
        200,
      );
      assert.equal(
        (
          await b.request.post(origin + "/api/auth/register", {
            headers: { origin },
            data: { email: "visitor@example.test", password: "isolated-test-password" },
          })
        ).status(),
        200,
      );
      const saved = await a.request.post(origin + "/api/data/query", {
        headers: { origin },
        data: {
          table: "expenses",
          operation: "insert",
          values: {
            amount: 123,
            currency: "AFN",
            rate: 1,
            exchange_rate: 70,
            date: "2026-12-02",
            expense_type: "expense",
            description: "OWNER PRIVATE EXPENSE",
          },
        },
      });
      assert.equal(saved.status(), 200, await saved.text());
      const pageA = await a.newPage(),
        pageB = await b.newPage();
      await pageA.goto(origin + "/expenses");
      await expect(pageA.getByText("OWNER PRIVATE EXPENSE", { exact: true })).toBeVisible({
        timeout: 30000,
      });
      await pageB.goto(origin + "/expenses");
      await expect(pageB.getByRole("button", { name: "ثبت مصرف", exact: true })).toBeVisible({
        timeout: 30000,
      });
      await expect(pageB.getByText("OWNER PRIVATE EXPENSE", { exact: true })).toHaveCount(0);
      await pageB.goto(origin + "/dashboard");
      await expect(pageB.getByRole("heading", { name: /visitor/ })).toBeVisible({ timeout: 30000 });
      await pageB.goto(origin + "/settings");
      await expect(pageB.getByRole("tab", { name: "تاریخچهٔ همگام‌سازی" })).toBeVisible({
        timeout: 30000,
      });
      await expect(pageB.getByRole("tab", { name: "مدیریت کاربران دمو" })).toHaveCount(0);
      assert.equal((await b.request.get(origin + "/api/demo/admin/users")).status(), 403);
      await pageA.goto(origin + "/settings");
      await pageA.getByRole("tab", { name: "مدیریت کاربران دمو" }).click();
      await expect(
        pageA.getByRole("table").getByText("visitor@example.test", { exact: true }),
      ).toBeVisible({ timeout: 30000 });
      await pageA.getByRole("table").getByRole("button", { name: "جزئیات کاربر" }).first().click();
      await expect(pageA.getByRole("dialog")).toBeVisible();
      await pageA.screenshot({ path: "output/tenant-demo-user-review.png", fullPage: true });
      assert.equal(Number((await db.sql`SELECT COUNT(*) AS count FROM demo_tenants`)[0].count), 2);
    } finally {
      await browser?.close();
      await app?.shutdown();
      if (bootstrap) await new Promise((resolve) => bootstrap.close(resolve));
      await db.close();
    }
  },
);
