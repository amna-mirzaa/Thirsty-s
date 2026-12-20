/**
 * Browser smoke test of sign-in and role enforcement against a running app
 * backed by a LOCAL Supabase stack. Not part of `npm test` (needs Docker +
 * Chrome). Usage:
 *   OWNER_EMAIL=... OWNER_PASSWORD=... node tests/e2e/smoke.mjs
 */
import { chromium } from "playwright-core";
import assert from "node:assert/strict";

const BASE = process.env.APP_URL ?? "http://localhost:3000";
const OWNER_EMAIL = process.env.OWNER_EMAIL;
const OWNER_PASSWORD = process.env.OWNER_PASSWORD;
const CASHIER_EMAIL = `cashier-${Date.now()}@example.test`;
const CASHIER_PASSWORD = "CashierPass-123";
const CASHIER_NAME = `Test Cashier ${Date.now()}`;

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome",
  args: ["--no-sandbox"],
});
const results = [];
const step = async (name, fn) => {
  await fn();
  results.push(name);
  console.log(`PASS ${name}`);
};

async function signIn(page, email, password) {
  await page.goto(`${BASE}/login`);
  await page.fill("#email", email);
  await page.fill("#password", password);
  await page.click("button[type=submit]");
}

try {
  const owner = await browser.newPage();

  await step("signed-out visitor is sent to /login", async () => {
    await owner.goto(`${BASE}/staff`);
    assert.match(owner.url(), /\/login$/);
  });

  await step("wrong password shows a generic error", async () => {
    await signIn(owner, OWNER_EMAIL, "wrong-password-1");
    // Next.js adds an empty role="alert" route announcer, so match by text.
    await owner.getByRole("alert").filter({ hasText: /incorrect/ }).waitFor();
  });

  await step("owner signs in and sees the business date and Staff link", async () => {
    await signIn(owner, OWNER_EMAIL, OWNER_PASSWORD);
    await owner.waitForURL(`${BASE}/`);
    const body = await owner.locator("body").innerText();
    assert.match(body, /Business date: \d{4}-\d{2}-\d{2}/);
    assert.match(body, /Owner: full access/);
    assert.ok(await owner.getByRole("link", { name: "Staff" }).isVisible());
    assert.ok(await owner.getByRole("link", { name: "Books" }).isVisible());
  });

  await step("owner creates a cashier with closing access", async () => {
    await owner.goto(`${BASE}/staff`);
    await owner.fill("#displayName", CASHIER_NAME);
    await owner.fill("#email", CASHIER_EMAIL);
    await owner.fill("#password", CASHIER_PASSWORD);
    await owner.check("input[name=canSubmitClosing]");
    await owner.click("text=Create cashier");
    await owner.getByRole("status").filter({ hasText: "can now sign in" }).waitFor();
    assert.ok(await owner.locator("td", { hasText: CASHIER_NAME }).isVisible());
  });

  const cashierCtx = await browser.newContext();
  const cashier = await cashierCtx.newPage();

  await step("cashier signs in, sees no Staff link and cannot open /staff", async () => {
    await signIn(cashier, CASHIER_EMAIL, CASHIER_PASSWORD);
    await cashier.waitForURL(`${BASE}/`);
    assert.match(await cashier.locator("body").innerText(), /Cashier: can enter closings/);
    assert.equal(await cashier.getByRole("link", { name: "Staff" }).count(), 0);
    await cashier.goto(`${BASE}/staff`);
    await cashier.waitForURL(/\/\?denied=1$/);
    assert.match(await cashier.locator("body").innerText(), /owner only/);
  });

  await step("cashier sees Books but cannot open the add-book page", async () => {
    await cashier.goto(`${BASE}/books`);
    assert.match(await cashier.locator("h1").innerText(), /Books/);
    assert.equal(await cashier.getByRole("link", { name: "+ Add book" }).count(), 0);
    await cashier.goto(`${BASE}/books/new`);
    await cashier.waitForURL(/\/\?denied=1$/);
  });

  await step("owner disables the cashier; their open session loses access", async () => {
    await owner.goto(`${BASE}/staff`);
    const row = owner.locator("tr", { hasText: CASHIER_NAME });
    await row.getByRole("button", { name: "Disable" }).click();
    await row.getByText("Disabled").waitFor();
    await cashier.goto(`${BASE}/`);
    await cashier.waitForURL(/\/login/);
  });

  await step("disabled cashier cannot sign in again", async () => {
    await signIn(cashier, CASHIER_EMAIL, CASHIER_PASSWORD);
    await cashier.getByRole("alert").filter({ hasText: /incorrect|disabled/ }).waitFor();
    assert.match(cashier.url(), /\/login/);
  });

  console.log(`\n${results.length} smoke checks passed`);
} finally {
  await browser.close();
}
