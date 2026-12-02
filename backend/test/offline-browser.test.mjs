import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import { testDatabase } from "./database.mjs";
import { migrate } from "../src/migrate.mjs";
const require = createRequire(import.meta.url);
const { startLauncher } = require("../../deploy/cpanel/launcher.cjs");

test(
  "real browser recovers drafts after offline reload and synchronizes multiple expenses once at their saved rate",
  { skip: process.env.RUN_OFFLINE_BROWSER !== "1", timeout: 180000 },
  async (t) => {
    const db = await testDatabase({ triggers: true });
    let app, browser;
    t.signal.addEventListener(
      "abort",
      () => {
        void browser?.close();
        void app?.shutdown();
      },
      { once: true },
    );
    try {
      await migrate(db.sql);
      const port = await new Promise((resolve) => {
        const server = createServer();
        server.listen(0, "127.0.0.1", () => {
          const port = server.address().port;
          server.close(() => resolve(port));
        });
      });
      const origin = `http://127.0.0.1:${port}`;
      app = startLauncher({
        root: fileURLToPath(new URL("../../", import.meta.url)),
        port,
        exit: () => {},
        env: {
          ...process.env,
          DEMO_PRIVATE_SHOPS: "false",
          DATABASE_URL: db.url,
          APP_ORIGIN: origin,
          NODE_ENV: "test",
          ALLOW_SIGNUP: "true",
        },
      });
      assert(await app.ready, "Isolated launcher must start successfully");
      browser = await chromium.launch({
        headless: true,
        ...(process.env.PLAYWRIGHT_EXECUTABLE
          ? { executablePath: process.env.PLAYWRIGHT_EXECUTABLE }
          : process.platform === "win32"
            ? { channel: "chrome" }
            : {}),
      });
      const context = await browser.newContext({ serviceWorkers: "allow" });
      const signedUp = await context.request.post(origin + "/api/auth/register", {
        headers: { origin },
        data: { email: "offline@example.test", password: "isolated-test-password" },
      });
      assert.equal(signedUp.status(), 200);
      const page = await context.newPage();
      await page.goto(origin + "/expenses");
      await expect(page.getByRole("button", { name: "ثبت مصرف", exact: true })).toBeVisible({
        timeout: 30000,
      });
      console.info("Browser: authenticated expense page loaded");
      await page.waitForFunction(() => !!navigator.serviceWorker.controller, undefined, {
        timeout: 30000,
      });
      console.info("Browser: offline worker installed and controlling the app");
      await page.getByRole("button", { name: "ثبت مصرف", exact: true }).click();
      await page.getByRole("spinbutton", { name: "مبلغ ثبت" }).fill("123");
      await page.getByRole("dialog").locator("input").last().fill("offline expense A");
      await page.waitForTimeout(350);
      await context.setOffline(true);
      await page.reload();
      await expect(page.getByRole("button", { name: "ثبت مصرف", exact: true })).toBeVisible({
        timeout: 30000,
      });
      await page.getByRole("button", { name: "ثبت مصرف", exact: true }).click();
      await expect(page.getByRole("spinbutton", { name: "مبلغ ثبت" })).toHaveValue("123");
      console.info("Browser: draft restored after disconnected reload");
      await page.getByRole("dialog").getByRole("button", { name: "ثبت", exact: true }).click();
      await expect(page.getByRole("dialog")).not.toBeVisible();
      await expect(page.locator("tr[data-offline-record]")).toHaveCount(1);
      await page.getByRole("button", { name: "ثبت مصرف", exact: true }).click();
      await page.getByRole("spinbutton", { name: "مبلغ ثبت" }).fill("200");
      await page.getByRole("dialog").locator("input").last().fill("offline expense B");
      await page.getByRole("dialog").getByRole("button", { name: "ثبت", exact: true }).click();
      await expect(page.getByRole("dialog")).not.toBeVisible();
      await expect(page.locator("tr[data-offline-record]")).toHaveCount(2);
    await page.screenshot({ path: "output/offline-table-pending.png", fullPage: true });
      assert.equal(Number((await db.sql`SELECT COUNT(*) AS count FROM expenses`)[0].count), 0);
      await page.reload();
      await expect(page.getByRole("button", { name: /همگام‌سازی/ })).toBeVisible({
        timeout: 30000,
      });
      await expect(page.locator("tr[data-offline-record]")).toHaveCount(2);
      await db.sql`UPDATE settings SET usd_to_afn=999 WHERE id=1`;
      await context.setOffline(false);
      await page.evaluate(() => {
        for (let n = 0; n < 4; n++) window.dispatchEvent(new Event("online"));
      });
      await expect
        .poll(async () => Number((await db.sql`SELECT COUNT(*) AS count FROM expenses`)[0].count), {
          timeout: 60000,
        })
        .toBe(2);
      const rows = await db.sql`SELECT amount,exchange_rate FROM expenses ORDER BY amount`;
      assert.deepEqual(
        rows.map((row) => Number(row.amount)),
        [123, 200],
      );
      assert(rows.every((row) => Number(row.exchange_rate) !== 999));
      assert.equal(
        Number((await db.sql`SELECT COUNT(*) AS count FROM request_receipts`)[0].count),
        2,
      );
      await expect(page.locator("tr[data-offline-record]")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "بررسی ثبت همگام‌شده" })).toHaveCount(2);
      await page.getByRole("button", { name: /همگام‌سازی/ }).click();
      await expect(page.getByRole("dialog").getByText("همگام‌شده", { exact: true })).toHaveCount(2);
      await page.screenshot({ path: "output/offline-sync-verified.png", fullPage: true });
      await page.keyboard.press("Escape");
      const account = (await (await context.request.get(origin + "/api/auth/session")).json()).data
        .user;
      await page.evaluate(async (owner) => {
        const db = await new Promise((resolve, reject) => {
          const request = indexedDB.open("noor-reliable-v1");
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        await new Promise((resolve, reject) => {
          const tx = db.transaction("submissions", "readwrite");
          tx.objectStore("submissions").add({
            id: "isolated-blocked-purchase",
            owner,
            path: "/actions/create_purchase",
            body: {
              payload: {
                date: "2026-12-01",
                currency: "AFN",
                exchange_rate: 70,
                notes: "offline blocked purchase",
                items: [{ product_id: "isolated-item", qty: 2, unit_price: 50 }],
              },
            },
            fingerprint: "isolated-ui-fixture",
            createdAt: Date.now(),
            status: "attention",
            lastStatus: 409,
            error: "سرور باید همراه با مهاجرت ثبت مطمئن به‌روز شود؛ اطلاعات ارسال نشد",
            attempts: 1,
            nextAttempt: Date.now() + 60000,
            leaseUntil: 0,
          });
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
        db.close();
      }, account.id);
      await page.goto(origin + "/purchases");
      await expect(page.locator("tr[data-offline-record]")).toHaveCount(1);
      await expect(page.getByText("سرور نیاز به به‌روزرسانی دارد", { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "بررسی ثبت", exact: true }).click();
    await page.getByRole("dialog").getByText("شناسهٔ پیگیری", { exact: true }).click();
      await expect(
        page.getByRole("dialog").getByText("isolated-blocked-purchase", { exact: true }),
      ).toBeVisible();
      await page.screenshot({ path: "output/offline-purchase-review.png", fullPage: true });
    } finally {
      if (browser) await browser.close();
      if (app) await app.shutdown();
      await db.close();
    }
  },
);
