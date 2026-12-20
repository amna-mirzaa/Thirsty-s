import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { adminUrl, TEST_DB_NAME } from "./config";

/**
 * These tests need real commits from parallel connections, so they run in a
 * throwaway copy of the migrated test database instead of a rolled-back
 * transaction.
 */
const DB = `${TEST_DB_NAME}_concurrency`;
let owner = "";

function urlFor(db: string) {
  const url = new URL(adminUrl());
  url.pathname = `/${db}`;
  return url.toString();
}

async function admin<T>(fn: (c: Client) => Promise<T>): Promise<T> {
  const c = new Client({ connectionString: adminUrl() });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

/** A connection acting as a signed-in user, committing every statement. */
async function connectAs(userId: string): Promise<Client> {
  const c = new Client({ connectionString: urlFor(DB) });
  await c.connect();
  await c.query("set role authenticated");
  await c.query("select set_config('request.jwt.claims', $1, false)", [
    JSON.stringify({ sub: userId, role: "authenticated" }),
  ]);
  return c;
}

beforeAll(async () => {
  await admin(async (c) => {
    await c.query(`drop database if exists ${DB}`);
    await c.query(`create database ${DB} template ${TEST_DB_NAME}`);
  });
  const c = new Client({ connectionString: urlFor(DB) });
  await c.connect();
  owner = randomUUID();
  await c.query("insert into auth.users (id, email) values ($1, 'owner@example.test')", [owner]);
  await c.query(
    "insert into public.profiles (id, display_name, role, can_submit_closing) values ($1, 'Owner', 'owner', true)",
    [owner],
  );
  await c.end();
});

afterAll(async () => {
  await admin((c) => c.query(`drop database if exists ${DB} with (force)`));
});

describe("concurrent requests", () => {
  it("a request sent twice at the same moment creates one book", async () => {
    const [a, b] = [await connectAs(owner), await connectAs(owner)];
    try {
      const { rows } = await a.query("select id from public.ticket_types where price_cents = 1000");
      const args = [randomUUID(), rows[0].id, "2000", "SAME-REQ", null, true];
      const sql = "select public.add_book($1, $2, $3, $4, $5, $6) as r";
      const [ra, rb] = await Promise.all([a.query(sql, args), b.query(sql, args)]);
      const results = [ra.rows[0].r, rb.rows[0].r];
      expect(results[0].book_id).toBe(results[1].book_id);
      expect(results.map((r) => r.replayed).sort()).toEqual([false, true]);
      const count = await a.query("select count(*)::int as n from public.books where book_number = 'SAME-REQ'");
      expect(count.rows[0].n).toBe(1);
    } finally {
      await a.end();
      await b.end();
    }
  });

  it("two people ending the same book at once: exactly one succeeds", async () => {
    const [a, b] = [await connectAs(owner), await connectAs(owner)];
    try {
      const { rows } = await a.query("select id from public.ticket_types where price_cents = 1000");
      const created = await a.query("select public.add_book($1, $2, '2000', 'RACE', null, true) as r", [
        randomUUID(),
        rows[0].id,
      ]);
      const bookId = created.rows[0].r.book_id;
      const sql = "select public.end_book($1, $2, $3, $4, $5) as r";
      const outcomes = await Promise.allSettled([
        a.query(sql, [randomUUID(), bookId, "sold_out", null, null]),
        b.query(sql, [randomUUID(), bookId, "closed", 20, "Damaged"]),
      ]);
      const ok = outcomes.filter((o) => o.status === "fulfilled");
      const failed = outcomes.filter((o) => o.status === "rejected") as PromiseRejectedResult[];
      expect(ok).toHaveLength(1);
      expect(failed).toHaveLength(1);
      expect(String(failed[0].reason)).toMatch(/already ended/);
      const ev = await a.query(
        "select count(*)::int as n from public.book_events where book_id = $1 and event_type in ('sold_out','closed')",
        [bookId],
      );
      expect(ev.rows[0].n).toBe(1);
    } finally {
      await a.end();
      await b.end();
    }
  });
  it("two people saving tonight's closing at once: one closing, the other is told to reload", async () => {
    const [a, b] = [await connectAs(owner), await connectAs(owner)];
    try {
      const { rows } = await a.query("select id from public.ticket_types where price_cents = 1000");
      const created = await a.query("select public.add_book($1, $2, '2000', 'CLOSE-RACE', null, true) as r", [
        randomUUID(),
        rows[0].id,
      ]);
      const bookId = created.rows[0].r.book_id;
      const day = (await a.query("select public.store_business_date()::text as d")).rows[0].d;
      const sql = "select public.save_closing($1, $2, null, $3, false, null) as r";
      const outcomes = await Promise.allSettled([
        a.query(sql, [randomUUID(), day, JSON.stringify([{ book_id: bookId, next_position: 5 }])]),
        b.query(sql, [randomUUID(), day, JSON.stringify([{ book_id: bookId, next_position: 9 }])]),
      ]);
      const ok = outcomes.filter((o) => o.status === "fulfilled");
      const failed = outcomes.filter((o) => o.status === "rejected") as PromiseRejectedResult[];
      expect(ok).toHaveLength(1);
      expect(failed).toHaveLength(1);
      const n = await a.query("select count(*)::int as n from public.closings where business_date = $1", [day]);
      expect(n.rows[0].n).toBe(1);
      const lines = await a.query(
        `select count(*)::int as n from public.closing_lines l join public.closings c on c.id = l.closing_id
          where c.business_date = $1 and l.book_id = $2`,
        [day, bookId],
      );
      expect(lines.rows[0].n).toBe(1);
      expect(String(failed[0].reason)).toMatch(/Someone else changed this closing/);
    } finally {
      await a.end();
      await b.end();
    }
  });
});
