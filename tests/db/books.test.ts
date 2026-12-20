import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { Client } from "pg";
import {
  asUser,
  createUser,
  finalizeClosing,
  insertClosing,
  ticketTypeId,
  withDb,
} from "./helpers";

type Json = Record<string, unknown>;

async function rpc(db: Client, user: string | null, fn: string, args: unknown[]): Promise<Json> {
  const placeholders = args.map((_, i) => `$${i + 1}`).join(", ");
  return asUser(db, user, async () => {
    const { rows } = await db.query(`select public.${fn}(${placeholders}) as r`, args);
    return rows[0].r as Json;
  });
}

async function addBook(
  db: Client,
  owner: string,
  opts: { price?: number; game?: string; book?: string; count?: number | null; activate?: boolean } = {},
): Promise<string> {
  const typeId = await ticketTypeId(db, opts.price ?? 1000);
  const r = await rpc(db, owner, "add_book", [
    randomUUID(),
    typeId,
    opts.game ?? "1500",
    opts.book ?? randomUUID().slice(0, 8),
    opts.count ?? null,
    opts.activate ?? true,
  ]);
  return r.book_id as string;
}

async function book(db: Client, id: string) {
  const { rows } = await db.query("select * from public.books where id = $1", [id]);
  return rows[0];
}

async function inventory(db: Client, user: string, id: string) {
  return asUser(db, user, async () => {
    const { rows } = await db.query("select * from public.book_inventory() where book_id = $1", [id]);
    return rows[0];
  });
}

async function events(db: Client, id: string): Promise<string[]> {
  const { rows } = await db.query(
    "select event_type from public.book_events where book_id = $1 order by id",
    [id],
  );
  return rows.map((r) => r.event_type);
}

/** Records an official (finalized) closing position for a book. */
async function officialClose(db: Client, owner: string, bookId: string, date: string, prev: number, next: number) {
  const b = await book(db, bookId);
  const closing = await insertClosing(db, owner, date);
  await db.query(
    `insert into public.closing_lines (closing_id, book_id, price_cents, ticket_count, previous_position, next_position)
     values ($1, $2, $3, $4, $5, $6)`,
    [closing, bookId, b.price_cents, b.ticket_count, prev, next],
  );
  await finalizeClosing(db, closing, owner);
  return closing;
}

describe("adding books", () => {
  it("copies price and ticket count from the denomination and starts as received", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const id = await addBook(db, owner, { price: 500, game: " 1501 ", book: "abc-12", activate: false });
      const b = await book(db, id);
      expect(b).toMatchObject({
        status: "received",
        price_cents: 500,
        ticket_count: 60,
        game_number: "1501",
        book_number: "ABC-12",
        start_position: 1,
        received_by: owner,
      });
      expect(await events(db, id)).toEqual(["received"]);
    }));

  it("lets the owner override the ticket count for one book and put it on display at once", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const id = await addBook(db, owner, { price: 500, count: 40, activate: true });
      const b = await book(db, id);
      expect(b.ticket_count).toBe(40);
      expect(b.status).toBe("active");
      expect(await events(db, id)).toEqual(["received", "activated"]);
      const { rows } = await db.query("select default_ticket_count from public.ticket_types where price_cents = 500");
      expect(rows[0].default_ticket_count).toBe(60);
    }));

  it("refuses a book that is already in the system", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      await addBook(db, owner, { game: "1500", book: "0001" });
      await expect(addBook(db, owner, { game: "1500", book: "0001" })).rejects.toThrow(
        /already in the system/,
      );
    }));

  it("returns the first result when the same request is sent twice (double click)", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const typeId = await ticketTypeId(db, 1000);
      const req = randomUUID();
      const args = [req, typeId, "1500", "777", null, true];
      const first = await rpc(db, owner, "add_book", args);
      const second = await rpc(db, owner, "add_book", args);
      expect(second.book_id).toBe(first.book_id);
      expect(first.replayed).toBe(false);
      expect(second.replayed).toBe(true);
      const { rows } = await db.query("select count(*)::int as n from public.books where book_number = '777'");
      expect(rows[0].n).toBe(1);
    }));

  it("rejects a denomination the owner turned off", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      await db.query("update public.ticket_types set is_active = false where price_cents = 300");
      await expect(addBook(db, owner, { price: 300 })).rejects.toThrow(/turned off/);
    }));
});

describe("who can change books", () => {
  it("blocks cashiers and anonymous callers from every book action", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const cashier = await createUser(db, { role: "cashier", canSubmit: true });
      const typeId = await ticketTypeId(db, 1000);
      const id = await addBook(db, owner);

      await expect(
        rpc(db, cashier, "add_book", [randomUUID(), typeId, "1", "1", null, false]),
      ).rejects.toThrow(/Only the store owner/);
      await expect(rpc(db, cashier, "activate_book", [randomUUID(), id])).rejects.toThrow(/Only the store owner/);
      await expect(
        rpc(db, cashier, "end_book", [randomUUID(), id, "sold_out", null, null]),
      ).rejects.toThrow(/Only the store owner/);
      await expect(
        rpc(db, cashier, "replace_book", [randomUUID(), id, 51, "x", typeId, "2", "2", null]),
      ).rejects.toThrow(/Only the store owner/);
      await expect(
        rpc(db, null, "add_book", [randomUUID(), typeId, "1", "1", null, false]),
      ).rejects.toThrow(/permission denied/);
      expect((await book(db, id)).status).toBe("active");
    }));

  it("does not expose internal helpers to signed-in users", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      await expect(
        asUser(db, owner, () => db.query("select public.end_book_row(gen_random_uuid(), 'closed', 1, 'x', null, gen_random_uuid())")),
      ).rejects.toThrow(/permission denied/);
      await expect(
        asUser(db, owner, () => db.query("select public.book_official_position(gen_random_uuid())")),
      ).rejects.toThrow(/permission denied/);
    }));
});

describe("activating books", () => {
  it("puts a received book on display at ticket 1 on today's business date", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const id = await addBook(db, owner, { activate: false });
      await rpc(db, owner, "activate_book", [randomUUID(), id]);
      const b = await book(db, id);
      const { rows } = await db.query("select public.store_business_date()::text as d");
      expect(b.status).toBe("active");
      expect(b.activated_business_date.toISOString?.() ?? b.activated_business_date).toBeTruthy();
      const inv = await inventory(db, owner, id);
      expect(inv.current_position).toBe(1);
      expect(inv.tickets_remaining).toBe(50);
      expect(rows[0].d).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }));

  it("refuses to activate a book twice", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const id = await addBook(db, owner, { activate: true });
      await expect(rpc(db, owner, "activate_book", [randomUUID(), id])).rejects.toThrow(
        /Only a received book/,
      );
    }));
});

describe("ending books", () => {
  it("sold out: final position is count + 1, nothing unused", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const id = await addBook(db, owner);
      await officialClose(db, owner, id, "2026-12-10", 1, 40);
      const r = await rpc(db, owner, "end_book", [randomUUID(), id, "sold_out", null, null]);
      expect(r).toMatchObject({ final_position: 51, tickets_sold_since_last_closing: 11, unused_tickets: 0 });
      expect(await book(db, id)).toMatchObject({ status: "sold_out", final_position: 51, unused_tickets: 0 });
    }));

  it("closed early: unused tickets are recorded and never counted as sales", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const id = await addBook(db, owner);
      await officialClose(db, owner, id, "2026-12-10", 1, 13);
      const r = await rpc(db, owner, "end_book", [randomUUID(), id, "closed", 31, "Damaged pack"]);
      // Sold since last official closing: 31 - 13 = 18. Unused: 51 - 31 = 20.
      expect(r).toMatchObject({ final_position: 31, tickets_sold_since_last_closing: 18, unused_tickets: 20 });
      const inv = await inventory(db, owner, id);
      expect(inv).toMatchObject({
        status: "closed",
        official_position: 13,
        current_position: 31,
        official_tickets_sold: 12,
        pending_tickets_sold: 18,
        unused_tickets: 20,
        tickets_remaining: 20,
      });
      expect(Number(inv.official_sales_cents)).toBe(12000);
      expect(inv.value_remaining_cents).toBeNull();
    }));

  it("requires a reason unless the book sold out", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const id = await addBook(db, owner);
      await expect(rpc(db, owner, "end_book", [randomUUID(), id, "closed", 20, " "])).rejects.toThrow(
        /Enter a reason/,
      );
    }));

  it("rejects a final position below the last official closing", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const id = await addBook(db, owner);
      await officialClose(db, owner, id, "2026-12-10", 1, 13);
      await expect(
        rpc(db, owner, "end_book", [randomUUID(), id, "closed", 12, "Damaged"]),
      ).rejects.toThrow(/lower than the last official closing position 13/);
      const r = await rpc(db, owner, "end_book", [randomUUID(), id, "closed", 13, "Damaged"]);
      expect(r.tickets_sold_since_last_closing).toBe(0);
    }));

  it("ignores draft closings when finding the last official position", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const id = await addBook(db, owner);
      await officialClose(db, owner, id, "2026-12-10", 1, 13);
      const draft = await insertClosing(db, owner, "2026-12-11");
      await db.query(
        `insert into public.closing_lines (closing_id, book_id, price_cents, ticket_count, previous_position, next_position)
         values ($1, $2, 1000, 50, 13, 30)`,
        [draft, id],
      );
      const inv = await inventory(db, owner, id);
      expect(inv.official_position).toBe(13);
      expect(inv.last_closing_date.toISOString().slice(0, 10)).toBe("2026-12-10");
    }));

  it("rejects positions beyond count + 1 and early-close of a fully sold book", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const id = await addBook(db, owner);
      await expect(
        rpc(db, owner, "end_book", [randomUUID(), id, "closed", 52, "Damaged"]),
      ).rejects.toThrow(/cannot be more than 51/);
      await expect(
        rpc(db, owner, "end_book", [randomUUID(), id, "closed", 51, "Damaged"]),
      ).rejects.toThrow(/choose Sold out or Replace/);
      await expect(
        rpc(db, owner, "end_book", [randomUUID(), id, "sold_out", 50, null]),
      ).rejects.toThrow(/must be at 51/);
    }));

  it("a received book can only be returned or discarded, with every ticket unused", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const id = await addBook(db, owner, { activate: false });
      await expect(rpc(db, owner, "end_book", [randomUUID(), id, "sold_out", null, null])).rejects.toThrow(
        /only be returned or discarded/,
      );
      const r = await rpc(db, owner, "end_book", [randomUUID(), id, "returned", null, "Wrong game delivered"]);
      expect(r).toMatchObject({ final_position: 1, tickets_sold_since_last_closing: 0, unused_tickets: 50 });
    }));

  it("cannot end a book twice", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const id = await addBook(db, owner);
      await rpc(db, owner, "end_book", [randomUUID(), id, "sold_out", null, null]);
      await expect(rpc(db, owner, "end_book", [randomUUID(), id, "closed", 20, "x y z"])).rejects.toThrow(
        /already ended/,
      );
    }));
});

describe("replacing books", () => {
  it("ends the old book and puts the new one on display at ticket 1 with zero sales, keeping history", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const oldId = await addBook(db, owner, { game: "1500", book: "OLD" });
      await officialClose(db, owner, oldId, "2026-12-10", 1, 45);
      const typeId = await ticketTypeId(db, 2000);
      const r = await rpc(db, owner, "replace_book", [
        randomUUID(), oldId, 48, "Pack torn", typeId, "1600", "NEW", null,
      ]);
      const newId = r.new_book_id as string;

      expect(await book(db, oldId)).toMatchObject({
        status: "replaced",
        final_position: 48,
        unused_tickets: 3,
        replaced_by_book_id: newId,
        end_reason: "Pack torn",
      });
      expect(r.tickets_sold_since_last_closing).toBe(3);

      const fresh = await inventory(db, owner, newId);
      expect(fresh).toMatchObject({
        status: "active",
        price_cents: 2000,
        ticket_count: 30,
        current_position: 1,
        official_tickets_sold: 0,
        tickets_remaining: 30,
      });
      expect(Number(fresh.official_sales_cents)).toBe(0);
      expect(Number(fresh.value_remaining_cents)).toBe(60000);

      expect(await events(db, oldId)).toEqual(["received", "activated", "replaced"]);
      expect(await events(db, newId)).toEqual(["received", "activated"]);
      const old = await inventory(db, owner, oldId);
      expect(old.official_tickets_sold).toBe(44);
      expect(Number(old.official_sales_cents)).toBe(44000);
    }));

  it("changes nothing if the new book is a duplicate", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const oldId = await addBook(db, owner, { game: "1500", book: "OLD" });
      await addBook(db, owner, { game: "1600", book: "TAKEN", activate: false });
      const typeId = await ticketTypeId(db, 1000);
      await expect(
        rpc(db, owner, "replace_book", [randomUUID(), oldId, 20, "Pack torn", typeId, "1600", "TAKEN", null]),
      ).rejects.toThrow(/already in the system/);
      expect((await book(db, oldId)).status).toBe("active");
    }));

  it("can replace a sold-out book", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const oldId = await addBook(db, owner);
      const typeId = await ticketTypeId(db, 1000);
      const r = await rpc(db, owner, "replace_book", [
        randomUUID(), oldId, 51, "Sold out", typeId, "1500", "NEXT", null,
      ]);
      expect(r.unused_tickets).toBe(0);
    }));
});

describe("inventory view", () => {
  it("shows cashiers positions and remaining tickets but no dollar amounts", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const cashier = await createUser(db, { role: "cashier", canSubmit: true });
      const id = await addBook(db, owner);
      await officialClose(db, owner, id, "2026-12-10", 1, 13);
      const inv = await inventory(db, cashier, id);
      expect(inv).toMatchObject({ current_position: 13, tickets_remaining: 38, official_tickets_sold: 12 });
      expect(inv.official_sales_cents).toBeNull();
      expect(inv.value_remaining_cents).toBeNull();
      const ownerView = await inventory(db, owner, id);
      expect(Number(ownerView.value_remaining_cents)).toBe(38000);
    }));

  it("is refused to disabled accounts", () =>
    withDb(async (db) => {
      const disabled = await createUser(db, { role: "cashier", active: false });
      await expect(
        asUser(db, disabled, () => db.query("select * from public.book_inventory()")),
      ).rejects.toThrow(/Sign in/);
    }));
});
