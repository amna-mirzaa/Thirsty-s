import { describe, expect, it } from "vitest";
import {
  createUser,
  expectDbError,
  finalizeClosing,
  insertBook,
  insertClosing,
  ticketTypeId,
  withDb,
} from "./helpers";

describe("defaults", () => {
  it("seeds the nine denominations from the brief", () =>
    withDb(async (db) => {
      const { rows } = await db.query(
        "select price_cents, default_ticket_count from public.ticket_types order by price_cents desc",
      );
      expect(rows.map((r) => [r.price_cents, r.default_ticket_count])).toEqual([
        [5000, 20],
        [3000, 30],
        [2500, 30],
        [2000, 30],
        [1000, 50],
        [500, 60],
        [300, 100],
        [200, 100],
        [100, 200],
      ]);
    }));

  it("has exactly one store settings row and refuses a second", () =>
    withDb(async (db) => {
      const { rows } = await db.query("select count(*)::int as n from public.store_settings");
      expect(rows[0].n).toBe(1);
      await expectDbError(db, "insert into public.store_settings (id) values (true)", [], /duplicate key/);
      await expectDbError(db, "insert into public.store_settings (id) values (false)", [], /check constraint/);
    }));

  it("rejects an unknown timezone", () =>
    withDb(async (db) => {
      await expectDbError(
        db,
        "update public.store_settings set timezone = 'Mars/Olympus'",
        [],
        /Unknown timezone/,
      );
      await db.query("update public.store_settings set timezone = 'America/Chicago'");
    }));
});

describe("profiles", () => {
  it("allows only one owner", () =>
    withDb(async (db) => {
      await createUser(db, { role: "owner" });
      await expect(createUser(db, { role: "owner" })).rejects.toThrow(/profiles_single_owner/);
    }));

  it("never lets the owner be deactivated or demoted", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      await expectDbError(
        db,
        "update public.profiles set is_active = false where id = $1",
        [owner],
        /owner_always_active/,
      );
      await expectDbError(
        db,
        "update public.profiles set role = 'cashier' where id = $1",
        [owner],
        /owner role cannot be removed/,
      );
    }));
});

describe("books", () => {
  it("requires game number + book number to be unique", () =>
    withDb(async (db) => {
      await insertBook(db, { game: "1500", book: "0012345" });
      await expect(insertBook(db, { game: "1500", book: "0012345" })).rejects.toThrow(
        /books_identity_unique/,
      );
    }));

  it("must start as received", () =>
    withDb(async (db) => {
      const typeId = await ticketTypeId(db, 1000);
      await expectDbError(
        db,
        `insert into public.books (ticket_type_id, game_number, book_number, price_cents, ticket_count, status,
           activated_at, activated_business_date)
         values ($1, '1', '1', 1000, 50, 'active', now(), '2026-12-01')`,
        [typeId],
        /must start as received/,
      );
    }));

  it("only allows lifecycle transitions from the plan", () =>
    withDb(async (db) => {
      const received = await insertBook(db, { activate: false });
      await expectDbError(
        db,
        `update public.books set status = 'sold_out', ended_at = now(), ended_business_date = '2026-12-02',
           final_position = 51, unused_tickets = 0 where id = $1`,
        [received.id],
        /cannot move from received to sold_out/,
      );
    }));

  it("freezes price and ticket count once active", () =>
    withDb(async (db) => {
      const book = await insertBook(db);
      await expectDbError(
        db,
        "update public.books set ticket_count = 40 where id = $1",
        [book.id],
        /cannot change/,
      );
    }));

  it("records final position and unused tickets consistently when a book ends", () =>
    withDb(async (db) => {
      const book = await insertBook(db, { ticketCount: 50 });
      // 30 tickets sold (next position 31), 20 unused.
      await expectDbError(
        db,
        `update public.books set status = 'closed', ended_at = now(), ended_business_date = '2026-12-05',
           final_position = 31, unused_tickets = 19, end_reason = 'Damaged' where id = $1`,
        [book.id],
        /books_unused_matches_final/,
      );
      await db.query(
        `update public.books set status = 'closed', ended_at = now(), ended_business_date = '2026-12-05',
           final_position = 31, unused_tickets = 20, end_reason = 'Damaged' where id = $1`,
        [book.id],
      );
    }));

  it("requires a sold-out book to be at ticket count + 1", () =>
    withDb(async (db) => {
      const book = await insertBook(db, { ticketCount: 50 });
      await expectDbError(
        db,
        `update public.books set status = 'sold_out', ended_at = now(), ended_business_date = '2026-12-05',
           final_position = 50, unused_tickets = 1 where id = $1`,
        [book.id],
        /books_sold_out_is_full/,
      );
    }));

  it("freezes a book after it ends", () =>
    withDb(async (db) => {
      const book = await insertBook(db, { ticketCount: 50 });
      await db.query(
        `update public.books set status = 'sold_out', ended_at = now(), ended_business_date = '2026-12-05',
           final_position = 51, unused_tickets = 0 where id = $1`,
        [book.id],
      );
      await expectDbError(
        db,
        "update public.books set end_reason = 'oops' where id = $1",
        [book.id],
        /has ended/,
      );
      await expectDbError(db, "delete from public.books where id = $1", [book.id], /append-only/);
    }));
});

describe("closing lines", () => {
  it("computes tickets sold and sales from consecutive positions (brief example: 13 -> 18 on a $10 book = 5 tickets, $50)", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const book = await insertBook(db, { priceCents: 1000, ticketCount: 50 });
      const closing = await insertClosing(db, owner, "2026-12-10");
      const { rows } = await db.query(
        `insert into public.closing_lines (closing_id, book_id, price_cents, ticket_count, previous_position, next_position)
         values ($1, $2, 1000, 50, 13, 18) returning tickets_sold, sales_cents`,
        [closing, book.id],
      );
      expect(rows[0].tickets_sold).toBe(5);
      expect(Number(rows[0].sales_cents)).toBe(5000);
    }));

  it("records zero sales when the position did not move", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const book = await insertBook(db);
      const closing = await insertClosing(db, owner, "2026-12-10");
      const { rows } = await db.query(
        `insert into public.closing_lines (closing_id, book_id, price_cents, ticket_count, previous_position, next_position)
         values ($1, $2, 1000, 50, 18, 18) returning tickets_sold, sales_cents`,
        [closing, book.id],
      );
      expect(rows[0].tickets_sold).toBe(0);
      expect(Number(rows[0].sales_cents)).toBe(0);
    }));

  it("accepts a sold-out position of count + 1 and rejects anything beyond it", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const book = await insertBook(db, { ticketCount: 50 });
      const closing = await insertClosing(db, owner, "2026-12-10");
      const insert = `insert into public.closing_lines (closing_id, book_id, price_cents, ticket_count, previous_position, next_position)
                      values ($1, $2, 1000, 50, $3, $4)`;
      await expectDbError(db, insert, [closing, book.id, 13, 52], /closing_lines_next_range/);
      await db.query(insert, [closing, book.id, 13, 51]);
    }));

  it("rejects a position lower than the previous one", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const book = await insertBook(db);
      const closing = await insertClosing(db, owner, "2026-12-10");
      await expectDbError(
        db,
        `insert into public.closing_lines (closing_id, book_id, price_cents, ticket_count, previous_position, next_position)
         values ($1, $2, 1000, 50, 13, 12)`,
        [closing, book.id],
        /closing_lines_next_not_lower/,
      );
    }));

  it("rejects a line whose price or ticket count differs from the book", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const book = await insertBook(db, { priceCents: 1000, ticketCount: 50 });
      const closing = await insertClosing(db, owner, "2026-12-10");
      await expectDbError(
        db,
        `insert into public.closing_lines (closing_id, book_id, price_cents, ticket_count, previous_position, next_position)
         values ($1, $2, 2000, 50, 1, 5)`,
        [closing, book.id],
        /closing_lines_book_fk/,
      );
    }));

  it("allows one line per book per closing", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const book = await insertBook(db);
      const closing = await insertClosing(db, owner, "2026-12-10");
      const insert = `insert into public.closing_lines (closing_id, book_id, price_cents, ticket_count, previous_position, next_position)
                      values ($1, $2, 1000, 50, 1, 5)`;
      await db.query(insert, [closing, book.id]);
      await expectDbError(db, insert, [closing, book.id], /closing_lines_one_per_book/);
    }));
});

describe("closings", () => {
  it("allows one closing per business date", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      await insertClosing(db, owner, "2026-12-10");
      await expect(insertClosing(db, owner, "2026-12-10")).rejects.toThrow(/business_date_key|closings_no_overlap/);
    }));

  it("refuses a multi-day period that overlaps an existing closing", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      await insertClosing(db, owner, "2026-12-10");
      await expectDbError(
        db,
        "insert into public.closings (business_date, period_start_date, created_by) values ('2026-12-12', '2026-12-10', $1)",
        [owner],
        /closings_no_overlap/,
      );
      await insertClosing(db, owner, "2026-12-13", "2026-12-11");
    }));

  it("blocks direct edits and deletes of a finalized closing and its lines", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const book = await insertBook(db);
      const closing = await insertClosing(db, owner, "2026-12-10");
      await db.query(
        `insert into public.closing_lines (closing_id, book_id, price_cents, ticket_count, previous_position, next_position)
         values ($1, $2, 1000, 50, 1, 5)`,
        [closing, book.id],
      );
      await finalizeClosing(db, closing, owner);

      await expectDbError(
        db,
        "update public.closings set notes = 'edited' where id = $1",
        [closing],
        /finalized; use an audited correction/,
      );
      await expectDbError(
        db,
        "update public.closing_lines set next_position = 6 where closing_id = $1",
        [closing],
        /finalized closing cannot be changed directly/,
      );
      await expectDbError(
        db,
        "delete from public.closing_lines where closing_id = $1",
        [closing],
        /finalized closing cannot be changed directly/,
      );
      await expectDbError(db, "delete from public.closings where id = $1", [closing], /Only draft/);
      await expectDbError(db, "truncate public.closing_lines", [], /cannot be truncated|cannot truncate/);
    }));

  it("lets a trusted correction function change a finalized line only when it opts in", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const book = await insertBook(db);
      const closing = await insertClosing(db, owner, "2026-12-10");
      await db.query(
        `insert into public.closing_lines (closing_id, book_id, price_cents, ticket_count, previous_position, next_position)
         values ($1, $2, 1000, 50, 1, 5)`,
        [closing, book.id],
      );
      await finalizeClosing(db, closing, owner);
      await db.query("select set_config('app.allow_finalized_write', 'on', true)");
      const { rows } = await db.query(
        "update public.closing_lines set next_position = 6 where closing_id = $1 returning sales_cents",
        [closing],
      );
      expect(Number(rows[0].sales_cents)).toBe(5000);
      await db.query("select set_config('app.allow_finalized_write', '', true)");
    }));

  it("only moves draft -> submitted -> finalized (or back to draft)", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const closing = await insertClosing(db, owner, "2026-12-10");
      await expectDbError(
        db,
        "update public.closings set status = 'finalized', finalized_at = now(), finalized_by = $2 where id = $1",
        [closing, owner],
        /cannot move from draft to finalized/,
      );
    }));

  it("increments the version on every change (for stale-edit detection)", () =>
    withDb(async (db) => {
      const owner = await createUser(db, { role: "owner" });
      const closing = await insertClosing(db, owner, "2026-12-10");
      await db.query("update public.closings set notes = 'a' where id = $1", [closing]);
      const { rows } = await db.query(
        "update public.closings set notes = 'b' where id = $1 returning version",
        [closing],
      );
      expect(rows[0].version).toBe(3);
    }));
});

describe("history", () => {
  it("writes an audit row for each change", () =>
    withDb(async (db) => {
      const book = await insertBook(db);
      const { rows } = await db.query(
        "select action from public.audit_log where table_name = 'books' and record_id = $1 order by id",
        [book.id],
      );
      expect(rows.map((r) => r.action)).toEqual(["INSERT", "UPDATE"]);
    }));

  it("keeps the audit log, book events and corrections append-only", () =>
    withDb(async (db) => {
      const book = await insertBook(db);
      await db.query(
        "insert into public.book_events (book_id, event_type) values ($1, 'received')",
        [book.id],
      );
      await expectDbError(db, "update public.audit_log set action = 'DELETE'", [], /append-only/);
      await expectDbError(db, "delete from public.audit_log", [], /append-only/);
      await expectDbError(db, "update public.book_events set reason = 'x'", [], /append-only/);
      await expectDbError(db, "truncate public.audit_log", [], /cannot be truncated/);
    }));
});
