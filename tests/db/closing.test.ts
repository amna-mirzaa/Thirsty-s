import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { Client } from "pg";
import { asUser, createUser, insertBook, withDb } from "./helpers";

type Json = Record<string, unknown>;
type Line = { book_id: string; next_position: number | string | null };

async function call(db: Client, user: string | null, fn: string, args: unknown[]): Promise<Json> {
  const ph = args.map((_, i) => `$${i + 1}`).join(", ");
  return asUser(db, user, async () => {
    const { rows } = await db.query(`select public.${fn}(${ph}) as r`, args);
    return rows[0].r as Json;
  });
}

async function today(db: Client): Promise<string> {
  const { rows } = await db.query("select public.store_business_date()::text as d");
  return rows[0].d;
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function save(
  db: Client,
  user: string,
  date: string,
  lines: Line[],
  opts: { submit?: boolean; version?: number | null; periodStart?: string | null; requestId?: string } = {},
) {
  return call(db, user, "save_closing", [
    opts.requestId ?? randomUUID(),
    date,
    opts.version ?? null,
    JSON.stringify(lines),
    opts.submit ?? false,
    opts.periodStart ?? null,
  ]);
}

function finalize(db: Client, owner: string, closingId: unknown, version: unknown) {
  return call(db, owner, "finalize_closing", [randomUUID(), closingId, version]);
}

/** Save, submit and finalize a closing in one go (as the owner). */
async function close(db: Client, owner: string, date: string, lines: Line[], periodStart?: string) {
  const s = await save(db, owner, date, lines, { submit: true, periodStart });
  return finalize(db, owner, s.closing_id, s.version);
}

async function line(db: Client, date: string, bookId: string) {
  const { rows } = await db.query(
    `select l.* from public.closing_lines l join public.closings c on c.id = l.closing_id
      where c.business_date = $1 and l.book_id = $2`,
    [date, bookId],
  );
  return rows[0];
}

async function sheet(db: Client, user: string, date?: string) {
  return call(db, user, "closing_sheet", [date ?? null]);
}

describe("daily sales come from consecutive official positions", () => {
  it("first closing for a book counts from ticket 1", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const book = await insertBook(db, { priceCents: 1000, ticketCount: 50 });
      const d = await today(db);
      await close(db, owner, d, [{ book_id: book.id, next_position: 13 }]);
      const l = await line(db, d, book.id);
      expect(l.previous_position).toBe(1);
      expect(l.tickets_sold).toBe(12);
      expect(Number(l.sales_cents)).toBe(12000);
    }));

  it("brief example: previous 13, today 18 on a $10 book = 5 tickets, $50 (not $180)", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const book = await insertBook(db, { priceCents: 1000, ticketCount: 50 });
      const d = await today(db);
      await close(db, owner, addDays(d, -1), [{ book_id: book.id, next_position: 13 }]);
      const r = await close(db, owner, d, [{ book_id: book.id, next_position: 18 }]);
      const l = await line(db, d, book.id);
      expect(l.previous_position).toBe(13);
      expect(l.tickets_sold).toBe(5);
      expect(Number(l.sales_cents)).toBe(5000);
      expect(Number(r.total_sales_cents)).toBe(5000);
    }));

  it("no sales between closings records zero", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const book = await insertBook(db);
      const d = await today(db);
      await close(db, owner, addDays(d, -1), [{ book_id: book.id, next_position: 13 }]);
      await close(db, owner, d, [{ book_id: book.id, next_position: 13 }]);
      expect((await line(db, d, book.id)).tickets_sold).toBe(0);
    }));

  it("prefills the previous official position on the sheet, ignoring drafts", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const book = await insertBook(db);
      const d = await today(db);
      await close(db, owner, addDays(d, -1), [{ book_id: book.id, next_position: 13 }]);
      await save(db, owner, d, [{ book_id: book.id, next_position: 20 }]);
      const s = await sheet(db, owner, d);
      const lines = s.lines as Json[];
      expect(lines[0]).toMatchObject({ previous_position: 13, next_position: 20, tickets_sold: 7 });
    }));

  it("all tickets sold: position count + 1 ends the book as sold out on finalize", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const book = await insertBook(db, { ticketCount: 50 });
      const d = await today(db);
      await close(db, owner, addDays(d, -1), [{ book_id: book.id, next_position: 40 }]);
      const r = await close(db, owner, d, [{ book_id: book.id, next_position: 51 }]);
      expect(r.books_sold_out).toBe(1);
      const { rows } = await db.query("select status, final_position, unused_tickets, ended_business_date::text as e from public.books where id = $1", [book.id]);
      expect(rows[0]).toMatchObject({ status: "sold_out", final_position: 51, unused_tickets: 0, e: d });
      expect((await line(db, d, book.id)).is_book_end).toBe(true);
    }));

  it("lifetime sales equal the sum of finalized daily sales (report reconciliation)", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const a = await insertBook(db, { priceCents: 1000, ticketCount: 50 });
      const b = await insertBook(db, { priceCents: 200, ticketCount: 100 });
      const d = await today(db);
      const days: [number, number, number][] = [[-4, 5, 10], [-3, 5, 30], [-2, 17, 31], [-1, 33, 64], [0, 51, 99]];
      for (const [offset, pa, pb] of days) {
        await close(db, owner, addDays(d, offset), [
          { book_id: a.id, next_position: pa },
          { book_id: b.id, next_position: pb },
        ]);
      }
      const { rows } = await db.query(
        `select (select sum(total_sales_cents) from public.closings)::bigint as closings_total,
                (select sum(sales_cents) from public.closing_lines)::bigint as lines_total`,
      );
      // $10 book: 51 - 1 = 50 tickets; $2 book: 99 - 1 = 98 tickets.
      const expected = 50 * 1000 + 98 * 200;
      expect(Number(rows[0].closings_total)).toBe(expected);
      expect(Number(rows[0].lines_total)).toBe(expected);
      const inv = await asUser(db, owner, async () =>
        (await db.query("select sum(official_sales_cents)::bigint as s from public.book_inventory()")).rows[0],
      );
      expect(Number(inv.s)).toBe(expected);
    }));
});

describe("invalid positions are refused", () => {
  it("rejects lower than previous, beyond count + 1, and non-numbers", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const book = await insertBook(db, { ticketCount: 50 });
      const d = await today(db);
      await close(db, owner, addDays(d, -1), [{ book_id: book.id, next_position: 13 }]);
      await expect(save(db, owner, d, [{ book_id: book.id, next_position: 12 }])).rejects.toThrow(/lower than the last official count 13/);
      await expect(save(db, owner, d, [{ book_id: book.id, next_position: 52 }])).rejects.toThrow(/cannot be more than 51/);
      await expect(save(db, owner, d, [{ book_id: book.id, next_position: "1.5" }])).rejects.toThrow(/whole number/);
      await expect(save(db, owner, d, [{ book_id: book.id, next_position: "-3" }])).rejects.toThrow(/whole number/);
    }));

  it("lets a draft be partial but requires every book to submit", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const a = await insertBook(db, { book: "AAA" });
      await insertBook(db, { book: "BBB" });
      const d = await today(db);
      const draft = await save(db, owner, d, [{ book_id: a.id, next_position: 5 }]);
      expect(draft.missing).toEqual(["1234-BBB"]);
      await expect(
        save(db, owner, d, [{ book_id: a.id, next_position: 5 }], { submit: true, version: draft.version as number }),
      ).rejects.toThrow(/Missing: 1234-BBB/);
    }));

  it("rejects a book that is not on the closing and a future date", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      await insertBook(db);
      const d = await today(db);
      await expect(save(db, owner, d, [{ book_id: randomUUID(), next_position: 5 }])).rejects.toThrow(/no longer on this closing/);
      await expect(save(db, owner, addDays(d, 1), [])).rejects.toThrow(/in the future/);
    }));
});

describe("duplicate and conflicting submissions", () => {
  it("the same submit sent twice is applied once", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const book = await insertBook(db);
      const d = await today(db);
      const req = randomUUID();
      const first = await save(db, owner, d, [{ book_id: book.id, next_position: 9 }], { submit: true, requestId: req });
      const again = await save(db, owner, d, [{ book_id: book.id, next_position: 9 }], { submit: true, requestId: req });
      expect(again).toMatchObject({ closing_id: first.closing_id, version: first.version, replayed: true });
      const { rows } = await db.query("select count(*)::int as n from public.closings");
      expect(rows[0].n).toBe(1);
    }));

  it("a stale screen cannot overwrite newer numbers", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const cashier = await createUser(db, { role: "cashier", canSubmit: true });
      const book = await insertBook(db);
      const d = await today(db);
      const first = await save(db, cashier, d, [{ book_id: book.id, next_position: 9 }]);
      await save(db, owner, d, [{ book_id: book.id, next_position: 10 }], { version: first.version as number });
      await expect(
        save(db, cashier, d, [{ book_id: book.id, next_position: 11 }], { version: first.version as number }),
      ).rejects.toThrow(/Someone else changed this closing/);
      // Starting "new" when one already exists is also a conflict.
      await expect(save(db, cashier, d, [{ book_id: book.id, next_position: 11 }])).rejects.toThrow(/Someone else changed/);
      expect((await line(db, d, book.id)).next_position).toBe(10);
    }));

  it("finalizing twice or with a stale version is refused", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const book = await insertBook(db);
      const d = await today(db);
      const s = await save(db, owner, d, [{ book_id: book.id, next_position: 9 }], { submit: true });
      await expect(finalize(db, owner, s.closing_id, (s.version as number) - 1)).rejects.toThrow(/Someone else changed/);
      await finalize(db, owner, s.closing_id, s.version);
      await expect(finalize(db, owner, s.closing_id, s.version)).rejects.toThrow(/Only a submitted closing/);
      await expect(save(db, owner, d, [{ book_id: book.id, next_position: 10 }], { version: 99 })).rejects.toThrow(/finalized/);
    }));
});

describe("missing closing dates", () => {
  it("never skips missed days silently", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const cashier = await createUser(db, { role: "cashier", canSubmit: true });
      const book = await insertBook(db);
      const d = await today(db);
      await close(db, owner, addDays(d, -3), [{ book_id: book.id, next_position: 5 }]);

      const s = await sheet(db, cashier, d);
      expect(s.gap).toEqual({ from: addDays(d, -2), to: addDays(d, -1) });
      await expect(save(db, cashier, d, [{ book_id: book.id, next_position: 9 }])).rejects.toThrow(
        /No closing was recorded for .* The owner must/,
      );
      await expect(
        save(db, cashier, d, [{ book_id: book.id, next_position: 9 }], { periodStart: addDays(d, -2) }),
      ).rejects.toThrow(/Only the owner/);
    }));

  it("owner can enter the missed date as a backdated closing", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const book = await insertBook(db);
      const d = await today(db);
      await close(db, owner, addDays(d, -3), [{ book_id: book.id, next_position: 5 }]);
      await close(db, owner, addDays(d, -2), [{ book_id: book.id, next_position: 8 }]);
      const { rows } = await db.query("select is_backdated from public.closings where business_date = $1", [addDays(d, -2)]);
      expect(rows[0].is_backdated).toBe(true);
      expect((await line(db, addDays(d, -2), book.id)).tickets_sold).toBe(3);
    }));

  it("owner can record one closing for the whole gap, shown as a period", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const book = await insertBook(db);
      const d = await today(db);
      await close(db, owner, addDays(d, -3), [{ book_id: book.id, next_position: 5 }]);
      await expect(
        save(db, owner, d, [{ book_id: book.id, next_position: 20 }], { submit: true, periodStart: addDays(d, -1) }),
      ).rejects.toThrow(/must start on/);
      await close(db, owner, d, [{ book_id: book.id, next_position: 20 }], addDays(d, -2));
      const { rows } = await db.query(
        "select period_start_date::text as p, is_gap_period from public.closings where business_date = $1",
        [d],
      );
      expect(rows[0]).toEqual({ p: addDays(d, -2), is_gap_period: true });
      expect((await line(db, d, book.id)).tickets_sold).toBe(15);
    }));

  it("cannot start the next closing until the previous one is finalized, or redo a covered date", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const book = await insertBook(db);
      const d = await today(db);
      await save(db, owner, addDays(d, -1), [{ book_id: book.id, next_position: 5 }], { submit: true });
      await expect(save(db, owner, d, [{ book_id: book.id, next_position: 9 }])).rejects.toThrow(/not finalized yet/);
      const s = await sheet(db, owner);
      expect(s.business_date).toBe(addDays(d, -1));
      await close(db, owner, d, [{ book_id: book.id, next_position: 9 }]).catch(() => undefined);
      await expect(save(db, owner, addDays(d, -2), [])).rejects.toThrow(/not finalized yet|already covered/);
    }));
});

describe("ended and replaced books", () => {
  it("a book ended between closings is closed out on the next closing with its final position", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const book = await insertBook(db, { ticketCount: 50 });
      const d = await today(db);
      await close(db, owner, addDays(d, -1), [{ book_id: book.id, next_position: 13 }]);
      await call(db, owner, "end_book", [randomUUID(), book.id, "closed", 31, "Damaged"]);

      const s = await sheet(db, owner, d);
      expect((s.lines as Json[])[0]).toMatchObject({ is_book_end: true, fixed_next: 31 });
      // Whatever is typed for an ended book, its final position is used.
      await close(db, owner, d, [{ book_id: book.id, next_position: 40 }]);
      const l = await line(db, d, book.id);
      expect(l).toMatchObject({ next_position: 31, tickets_sold: 18, is_book_end: true });
      expect(Number(l.sales_cents)).toBe(18000);

      const next = await sheet(db, owner, addDays(d, 1)).catch(() => null);
      expect(next === null || (next.lines as Json[]).length === 0).toBe(true);
    }));

  it("replacement: old book's last tickets count once, new book starts at 1", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const old = await insertBook(db, { ticketCount: 50 });
      const d = await today(db);
      await close(db, owner, addDays(d, -1), [{ book_id: old.id, next_position: 45 }]);
      const typeId = (await db.query("select id from public.ticket_types where price_cents = 1000")).rows[0].id;
      const r = await call(db, owner, "replace_book", [randomUUID(), old.id, 51, "Sold out", typeId, "1500", "NEW", null]);
      const s = await sheet(db, owner, d);
      const lines = s.lines as Json[];
      expect(lines).toHaveLength(2);
      await close(db, owner, d, [{ book_id: r.new_book_id as string, next_position: 4 }]);
      expect((await line(db, d, old.id)).tickets_sold).toBe(6);
      const fresh = await line(db, d, r.new_book_id as string);
      expect(fresh).toMatchObject({ previous_position: 1, tickets_sold: 3 });
      const { rows } = await db.query("select total_tickets from public.closings where business_date = $1", [d]);
      expect(rows[0].total_tickets).toBe(9);
    }));

  it("finalize refuses if books changed after the closing was submitted", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const book = await insertBook(db);
      const d = await today(db);
      const s = await save(db, owner, d, [{ book_id: book.id, next_position: 9 }], { submit: true });
      await insertBook(db, { book: "LATE" });
      await expect(finalize(db, owner, s.closing_id, s.version)).rejects.toThrow(/Books changed/);
      const re = await call(db, owner, "reopen_closing", [randomUUID(), s.closing_id, s.version]);
      expect(re.status).toBe("draft");
    }));
});

describe("permissions", () => {
  it("cashier with permission submits today's closing; only the owner finalizes", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const cashier = await createUser(db, { role: "cashier", canSubmit: true });
      const book = await insertBook(db);
      const d = await today(db);
      const s = await save(db, cashier, d, [{ book_id: book.id, next_position: 9 }], { submit: true });
      expect(s.status).toBe("submitted");
      await expect(finalize(db, cashier, s.closing_id, s.version)).rejects.toThrow(/Only the store owner/);
      await expect(
        save(db, cashier, d, [{ book_id: book.id, next_position: 10 }], { version: s.version as number }),
      ).rejects.toThrow(/already submitted/);
      await finalize(db, owner, s.closing_id, s.version);
    }));

  it("cashier cannot backdate, and sees ticket counts but no dollars", () =>
    withDb(async (db) => {
      const cashier = await createUser(db, { role: "cashier", canSubmit: true });
      const book = await insertBook(db);
      const d = await today(db);
      await expect(save(db, cashier, addDays(d, -1), [{ book_id: book.id, next_position: 9 }])).rejects.toThrow(
        /Only the owner can enter a closing for an earlier date/,
      );
      await save(db, cashier, d, [{ book_id: book.id, next_position: 9 }]);
      const s = await sheet(db, cashier, d);
      expect((s.lines as Json[])[0]).toMatchObject({ tickets_sold: 8, sales_cents: null });
      expect((s.closing as Json).total_sales_cents).toBeNull();
    }));

  it("cashier without closing permission and anonymous callers are refused", () =>
    withDb(async (db) => {
      const viewer = await createUser(db, { role: "cashier", canSubmit: false });
      await insertBook(db);
      const d = await today(db);
      await expect(sheet(db, viewer, d)).rejects.toThrow(/not allowed to enter closings/);
      await expect(save(db, viewer, d, [])).rejects.toThrow(/not allowed to enter closings/);
      await expect(call(db, null, "closing_sheet", [d])).rejects.toThrow(/permission denied/);
    }));
});
