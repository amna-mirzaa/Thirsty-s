import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { testDbUrl } from "./config";

export type Role = "owner" | "cashier";

/**
 * Runs `fn` inside a transaction that is always rolled back, so every test
 * starts from the freshly migrated database.
 */
export async function withDb<T>(fn: (db: Client) => Promise<T>): Promise<T> {
  const db = new Client({ connectionString: testDbUrl() });
  await db.connect();
  try {
    await db.query("begin");
    return await fn(db);
  } finally {
    try {
      await db.query("rollback");
    } finally {
      await db.end();
    }
  }
}

/** Creates an auth user and profile as the database superuser. */
export async function createUser(
  db: Client,
  opts: { role: Role; name?: string; canSubmit?: boolean; active?: boolean },
): Promise<string> {
  const id = randomUUID();
  await db.query("insert into auth.users (id, email) values ($1, $2)", [
    id,
    `${id}@example.test`,
  ]);
  const isOwner = opts.role === "owner";
  await db.query(
    `insert into public.profiles (id, display_name, role, is_active, can_submit_closing)
     values ($1, $2, $3, $4, $5)`,
    [
      id,
      opts.name ?? (isOwner ? "Owner" : "Cashier"),
      opts.role,
      opts.active ?? true,
      isOwner ? true : (opts.canSubmit ?? false),
    ],
  );
  return id;
}

/**
 * Runs `fn` as an API request would: as the `authenticated` role with the
 * given user id as the JWT subject (or as `anon` when userId is null). Uses a
 * savepoint so an expected error does not abort the surrounding test.
 */
export async function asUser<T>(
  db: Client,
  userId: string | null,
  fn: () => Promise<T>,
): Promise<T> {
  await db.query("savepoint as_user");
  try {
    if (userId) {
      await db.query("set local role authenticated");
      await db.query("select set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ sub: userId, role: "authenticated" }),
      ]);
    } else {
      await db.query("set local role anon");
      await db.query("select set_config('request.jwt.claims', '', true)");
    }
    const result = await fn();
    await db.query("release savepoint as_user");
    await db.query("reset role");
    return result;
  } catch (err) {
    await db.query("rollback to savepoint as_user");
    await db.query("reset role");
    throw err;
  }
}

/** Expects `sql` to fail with a message matching `pattern`; keeps the transaction usable. */
export async function expectDbError(
  db: Client,
  sql: string,
  params: unknown[],
  pattern: RegExp,
): Promise<void> {
  await db.query("savepoint expect_error");
  let error: Error | null = null;
  try {
    await db.query(sql, params);
  } catch (err) {
    error = err as Error;
  }
  await db.query("rollback to savepoint expect_error");
  if (!error) {
    throw new Error(`Expected an error matching ${pattern} but the query succeeded:\n${sql}`);
  }
  if (!pattern.test(error.message)) {
    throw new Error(`Expected an error matching ${pattern} but got: ${error.message}`);
  }
}

export async function ticketTypeId(db: Client, priceCents: number): Promise<string> {
  const { rows } = await db.query(
    "select id from public.ticket_types where price_cents = $1",
    [priceCents],
  );
  if (!rows[0]) throw new Error(`No ticket type for ${priceCents} cents`);
  return rows[0].id;
}

/** Inserts a book as the superuser, optionally activating it. */
export async function insertBook(
  db: Client,
  opts: {
    priceCents?: number;
    ticketCount?: number;
    game?: string;
    book?: string;
    activate?: boolean;
  } = {},
): Promise<{ id: string; priceCents: number; ticketCount: number }> {
  const priceCents = opts.priceCents ?? 1000;
  const ticketCount = opts.ticketCount ?? 50;
  const typeId = await ticketTypeId(db, priceCents);
  const { rows } = await db.query(
    `insert into public.books (ticket_type_id, game_number, book_number, price_cents, ticket_count)
     values ($1, $2, $3, $4, $5) returning id`,
    [
      typeId,
      opts.game ?? "1234",
      opts.book ?? randomUUID().slice(0, 8),
      priceCents,
      ticketCount,
    ],
  );
  const id = rows[0].id as string;
  if (opts.activate ?? true) {
    await db.query(
      `update public.books set status = 'active', activated_at = now(),
         activated_business_date = '2026-12-01' where id = $1`,
      [id],
    );
  }
  return { id, priceCents, ticketCount };
}

/** Inserts a draft closing as the superuser. */
export async function insertClosing(
  db: Client,
  createdBy: string,
  businessDate: string,
  periodStart?: string,
): Promise<string> {
  const { rows } = await db.query(
    `insert into public.closings (business_date, period_start_date, created_by)
     values ($1, $2, $3) returning id`,
    [businessDate, periodStart ?? businessDate, createdBy],
  );
  return rows[0].id;
}

export async function finalizeClosing(db: Client, closingId: string, ownerId: string) {
  await db.query(
    `update public.closings set status = 'submitted', submitted_at = now(), submitted_by = $2
      where id = $1`,
    [closingId, ownerId],
  );
  await db.query(
    `update public.closings set status = 'finalized', finalized_at = now(), finalized_by = $2
      where id = $1`,
    [closingId, ownerId],
  );
}
