/**
 * Browser test of the daily closing journey against a running app backed by
 * a LOCAL Supabase stack with at least one active book and no closing yet
 * for today. Not part of `npm test` (needs Docker + Chrome). Usage:
 *   OWNER_EMAIL=... OWNER_PASSWORD=... CASHIER_EMAIL=... CASHIER_PASSWORD=... \
 *   [SHOTS_DIR=/path] node tests/e2e/closing.mjs
 */
import { chromium } from "playwright-core";
import assert from "node:assert/strict";

const BASE = process.env.APP_URL ?? "http://localhost:3000";
const { OWNER_EMAIL, OWNER_PASSWORD, CASHIER_EMAIL, CASHIER_PASSWORD, SHOTS_DIR } = process.env;

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome",
  args: ["--no-sandbox"],
});
const step = async (name, fn) => {
  await fn();
  console.log(`PASS ${name}`);
};
const shot = async (page, name) => {
  if (SHOTS_DIR) await page.screenshot({ path: `${SHOTS_DIR}/${name}.png`, fullPage: true });
};

async function signIn(page, email, password) {
  await page.goto(`${BASE}/login`);
  await page.fill("#email", email);
  await page.fill("#password", password);
  await page.click("button[type=submit]");
  await page.waitForURL(`${BASE}/`);
}

/** Reads each editable row: its input and last official count. */
async function rows(page) {
  return page.locator("tbody tr").evaluateAll((trs) =>
    trs
      .map((tr) => {
        const input = tr.querySelector("input");
        const cells = tr.querySelectorAll("td");
        return input ? { id: input.id, last: Number(cells[2].textContent) } : null;
      })
      .filter(Boolean),
  );
}

try {
  const cashier = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  await signIn(cashier, CASHIER_EMAIL, CASHIER_PASSWORD);

  let expectedTickets = 0;
  await step("cashier opens tonight's closing with last counts filled in and no dollar amounts", async () => {
    await cashier.goto(`${BASE}/closing`);
    await cashier.getByRole("heading", { name: "Daily closing" }).waitFor();
    const body = await cashier.locator("body").innerText();
    assert.match(body, /Not started|Draft/);
    assert.doesNotMatch(body, /\bSales\b/);
    assert.ok((await rows(cashier)).length > 0);
  });

  await step("a number lower than the last count is flagged and blocks submitting", async () => {
    const [first] = await rows(cashier);
    await cashier.fill(`[id="${first.id}"]`, String(Math.max(0, first.last - 1)));
    if (first.last > 1) {
      await cashier.getByText(`Can't be lower than ${first.last}`).waitFor();
      assert.ok(await cashier.getByRole("button", { name: "Submit to owner" }).isDisabled());
    }
  });

  await step("cashier enters every book and sees tickets sold since the last count", async () => {
    const list = await rows(cashier);
    for (const [i, r] of list.entries()) {
      const sold = i % 3; // 0, 1 or 2 tickets
      await cashier.fill(`[id="${r.id}"]`, String(r.last + sold));
      // A book that would go past sold-out falls back to no sales.
      if (await cashier.getByText(/Can't be more than/).count()) {
        await cashier.fill(`[id="${r.id}"]`, String(r.last));
      } else {
        expectedTickets += sold;
      }
    }
    // Books ended since the last closing (e.g. replaced) add their final tickets too.
    const soldCells = await cashier.locator("tbody tr").evaluateAll((trs) =>
      trs.map((tr) => (tr.querySelector("input") ? 0 : Number(tr.querySelectorAll("td")[4].textContent) || 0)),
    );
    expectedTickets += soldCells.reduce((a, b) => a + b, 0);
    const stat = await cashier.locator("dt", { hasText: "Tickets sold" }).locator("xpath=..").locator("dd").innerText();
    assert.equal(Number(stat), expectedTickets);
    await shot(cashier, "6-closing-cashier-phone");
  });

  await step("cashier submits; the owner must finalize", async () => {
    await cashier.getByRole("button", { name: "Submit to owner" }).click();
    await cashier.waitForURL(/done=submitted/);
    await cashier.getByText("Waiting for owner").first().waitFor();
    assert.equal(await cashier.getByRole("button", { name: "Finalize closing" }).count(), 0);
    assert.equal(await cashier.getByRole("button", { name: "Submit to owner" }).count(), 0);
  });

  await step("cashier cannot open the closing history", async () => {
    await cashier.goto(`${BASE}/closings`);
    await cashier.waitForURL(/denied=1/);
  });

  const owner = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await signIn(owner, OWNER_EMAIL, OWNER_PASSWORD);

  await step("owner sees the submitted closing with dollar amounts and finalizes it", async () => {
    await owner.goto(`${BASE}/closing`);
    await owner.getByText("Waiting for owner").first().waitFor();
    const body = await owner.locator("body").innerText();
    assert.match(body, /Sales/);
    await shot(owner, "7-closing-owner-review");
    assert.ok(await owner.getByRole("button", { name: "Finalize closing" }).isDisabled());
    await owner.check("text=I checked the numbers against the books");
    await owner.getByRole("button", { name: "Finalize closing" }).click();
    await owner.waitForURL(/done=finalized/);
    await owner.getByText("These numbers are now official").waitFor();
    const after = await owner.locator("body").innerText();
    assert.match(after, new RegExp(`Official totals: ${expectedTickets} tickets`));
  });

  await step("history lists the finalized closing", async () => {
    await owner.goto(`${BASE}/closings`);
    const body = await owner.locator("body").innerText();
    assert.match(body, /Finalized/);
    await shot(owner, "8-closing-history");
  });

  console.log("All closing checks passed");
} finally {
  await browser.close();
}
