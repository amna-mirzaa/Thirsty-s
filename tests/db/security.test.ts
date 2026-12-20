import { describe, expect, it } from "vitest";
import type { Client } from "pg";
import {
  asUser,
  createUser,
  finalizeClosing,
  insertBook,
  insertClosing,
  ticketTypeId,
  withDb,
} from "./helpers";

async function count(db: Client, table: string): Promise<number> {
  const { rows } = await db.query(`select count(*)::int as n from public.${table}`);
  return rows[0].n;
}

/** Sets up an owner, two cashiers, two books and one finalized + one draft closing. */
async function seed(db: Client) {
  const owner = await createUser(db, { role: "owner" });
  const cashier = await createUser(db, { role: "cashier", canSubmit: true });
  const viewer = await createUser(db, { role: "cashier", canSubmit: false });
  const inactive = await createUser(db, { role: "cashier", canSubmit: true, active: false });
  const book = await insertBook(db);
  await insertBook(db, { priceCents: 500, ticketCount: 60 });
  await db.query("insert into public.book_events (book_id, event_type) values ($1, 'received')", [book.id]);

  const finalized = await insertClosing(db, owner, "2026-12-10");
  await db.query(
    `insert into public.closing_lines (closing_id, book_id, price_cents, ticket_count, previous_position, next_position)
     values ($1, $2, 1000, 50, 1, 13)`,
    [finalized, book.id],
  );
  await finalizeClosing(db, finalized, owner);

  const draft = await insertClosing(db, owner, "2026-12-11");
  await db.query(
    `insert into public.closing_lines (closing_id, book_id, price_cents, ticket_count, previous_position, next_position)
     values ($1, $2, 1000, 50, 13, 18)`,
    [draft, book.id],
  );
  return { owner, cashier, viewer, inactive, book, finalized, draft };
}

const ALL_TABLES = [
  "store_settings",
  "profiles",
  "ticket_types",
  "books",
  "closings",
  "closing_lines",
  "book_events",
  "corrections",
  "audit_log",
];

describe("anonymous visitors", () => {
  it("cannot read any table", () =>
    withDb(async (db) => {
      await seed(db);
      for (const table of ALL_TABLES) {
        await expect(asUser(db, null, () => count(db, table))).rejects.toThrow(/permission denied/);
      }
    }));
});

describe("cashier", () => {
  it("reads settings, denominations and books needed for counting", () =>
    withDb(async (db) => {
      const { cashier } = await seed(db);
      await asUser(db, cashier, async () => {
        expect(await count(db, "store_settings")).toBe(1);
        expect(await count(db, "ticket_types")).toBe(9);
        expect(await count(db, "books")).toBe(2);
      });
    }));

  it("sees only open closings, never finalized history", () =>
    withDb(async (db) => {
      const { cashier, draft } = await seed(db);
      await asUser(db, cashier, async () => {
        const { rows } = await db.query("select id from public.closings");
        expect(rows.map((r) => r.id)).toEqual([draft]);
        const lines = await db.query("select closing_id from public.closing_lines");
        expect(lines.rows.map((r) => r.closing_id)).toEqual([draft]);
      });
    }));

  it("without closing permission sees no closings at all", () =>
    withDb(async (db) => {
      const { viewer } = await seed(db);
      await asUser(db, viewer, async () => {
        expect(await count(db, "closings")).toBe(0);
        expect(await count(db, "closing_lines")).toBe(0);
      });
    }));

  it("cannot read the audit log, book events, corrections or other staff", () =>
    withDb(async (db) => {
      const { cashier } = await seed(db);
      await asUser(db, cashier, async () => {
        expect(await count(db, "audit_log")).toBe(0);
        expect(await count(db, "book_events")).toBe(0);
        expect(await count(db, "corrections")).toBe(0);
        const { rows } = await db.query("select id from public.profiles");
        expect(rows.map((r) => r.id)).toEqual([cashier]);
      });
    }));

  it("cannot change settings, denominations or staff", () =>
    withDb(async (db) => {
      const { cashier, owner } = await seed(db);
      await asUser(db, cashier, async () => {
        const settings = await db.query("update public.store_settings set store_name = 'Hacked'");
        expect(settings.rowCount).toBe(0);
        const types = await db.query("update public.ticket_types set default_ticket_count = 1");
        expect(types.rowCount).toBe(0);
        const self = await db.query(
          "update public.profiles set can_submit_closing = true where id = $1",
          [cashier],
        );
        expect(self.rowCount).toBe(0);
      });
      await expect(
        asUser(db, cashier, () =>
          db.query("insert into public.ticket_types (price_cents, default_ticket_count) values (700, 10)"),
        ),
      ).rejects.toThrow(/row-level security/);
      await expect(
        asUser(db, cashier, () => db.query("update public.profiles set role = 'owner' where id = $1", [cashier])),
      ).rejects.toThrow(/permission denied/);
      const { rows } = await db.query("select store_name from public.store_settings");
      expect(rows[0].store_name).toBe("My Store");
      expect(owner).toBeTruthy();
    }));

  it("cannot write books, closings, lines or history directly", () =>
    withDb(async (db) => {
      const { cashier, draft, book } = await seed(db);
      const typeId = await ticketTypeId(db, 1000);
      const attempts: [string, unknown[]][] = [
        [
          `insert into public.books (ticket_type_id, game_number, book_number, price_cents, ticket_count)
           values ($1, '9', '9', 1000, 50)`,
          [typeId],
        ],
        ["update public.books set status = 'active'", []],
        [
          "insert into public.closings (business_date, period_start_date, created_by) values ('2026-12-12', '2026-12-12', $1)",
          [cashier],
        ],
        ["update public.closings set notes = 'x' where id = $1", [draft]],
        ["update public.closing_lines set next_position = 20 where closing_id = $1", [draft]],
        ["delete from public.closing_lines where closing_id = $1", [draft]],
        ["insert into public.book_events (book_id, event_type) values ($1, 'received')", [book.id]],
        ["insert into public.audit_log (table_name, action) values ('x', 'INSERT')", []],
      ];
      for (const [sql, params] of attempts) {
        await expect(asUser(db, cashier, () => db.query(sql, params))).rejects.toThrow(
          /permission denied/,
        );
      }
    }));

  it("loses all access when deactivated", () =>
    withDb(async (db) => {
      const { inactive } = await seed(db);
      await asUser(db, inactive, async () => {
        for (const table of ALL_TABLES.filter((t) => t !== "profiles")) {
          expect(await count(db, table)).toBe(0);
        }
      });
    }));
});

describe("owner", () => {
  it("reads everything, including finalized history and the audit log", () =>
    withDb(async (db) => {
      const { owner } = await seed(db);
      await asUser(db, owner, async () => {
        expect(await count(db, "closings")).toBe(2);
        expect(await count(db, "closing_lines")).toBe(2);
        expect(await count(db, "profiles")).toBe(4);
        expect(await count(db, "book_events")).toBe(1);
        expect(await count(db, "audit_log")).toBeGreaterThan(0);
      });
    }));

  it("updates settings, denominations and cashier flags", () =>
    withDb(async (db) => {
      const { owner, viewer } = await seed(db);
      await asUser(db, owner, async () => {
        const s = await db.query(
          "update public.store_settings set store_name = 'Thirsty''s', timezone = 'America/Chicago'",
        );
        expect(s.rowCount).toBe(1);
        const t = await db.query(
          "update public.ticket_types set default_ticket_count = 40 where price_cents = 1000",
        );
        expect(t.rowCount).toBe(1);
        const p = await db.query("update public.profiles set can_submit_closing = true where id = $1", [
          viewer,
        ]);
        expect(p.rowCount).toBe(1);
      });
      const { rows } = await db.query("select actor_id from public.audit_log where table_name = 'store_settings' order by id desc limit 1");
      expect(rows[0].actor_id).toBe(owner);
    }));

  it("cannot change a ticket type's price or anyone's role directly", () =>
    withDb(async (db) => {
      const { owner, cashier } = await seed(db);
      await expect(
        asUser(db, owner, () => db.query("update public.ticket_types set price_cents = 999")),
      ).rejects.toThrow(/permission denied/);
      await expect(
        asUser(db, owner, () => db.query("update public.profiles set role = 'owner' where id = $1", [cashier])),
      ).rejects.toThrow(/permission denied/);
    }));

  it("also writes books and closings only through checked functions", () =>
    withDb(async (db) => {
      const { owner, finalized } = await seed(db);
      await expect(
        asUser(db, owner, () => db.query("update public.closings set notes = 'x' where id = $1", [finalized])),
      ).rejects.toThrow(/permission denied/);
      await expect(
        asUser(db, owner, () => db.query("delete from public.audit_log")),
      ).rejects.toThrow(/permission denied/);
    }));
});

describe("function privileges", () => {
  it("anonymous callers cannot execute any app function", () =>
    withDb(async (db) => {
      const { rows } = await db.query(
        `select p.oid::regprocedure::text as fn
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname = 'public' and p.prokind = 'f'
            and has_function_privilege('anon', p.oid, 'execute')
            and p.proname not like 'gtrgm%' and p.proname not like 'gbt%'
            and p.proname not like '%_btree%' and p.proname not like 'gist%'
            and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')`,
      );
      expect(rows.map((r) => r.fn)).toEqual([]);
    }));
});
