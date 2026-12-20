# Lottery Inventory

Lottery ticket book inventory and daily sales tracking for a single store.
It tracks physical books, their ticket positions, daily closings, sales,
remaining inventory, book changes and an auditable history.

It does **not** validate tickets, pay prizes, connect to a state lottery or a
POS system, or manage more than one store.

> Status: **Phase 3 (business logic)**. Sign-in, permissions, staff
> management, books and the daily closing (enter, submit, owner finalize,
> missed dates) are in place. Owner corrections to finalized closings and
> reports come next. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and
> [docs/DEPLOY.md](docs/DEPLOY.md).

## Stack

Next.js 16 (App Router) · React 19 · TypeScript · Tailwind CSS 4 ·
Supabase Auth + PostgreSQL · Vitest · hosted free on Netlify + Supabase ([docs/DEPLOY.md](docs/DEPLOY.md)).

## Key rules

- A **position** is the next ticket available to sell. A new book is at 1;
  a sold-out 50-ticket book is at 51.
- Sales for a closing = (this position − previous official position) × price.
  The database computes this; the browser only sends positions.
- Money is stored as integer cents. No floating-point money anywhere.
- Finalized closings cannot be edited directly; corrections are audited.
- Permissions are enforced by PostgreSQL row-level security, not just the UI.

## Local setup

Requirements: Node.js 22+, Docker (for the local Supabase stack).

```bash
npm install
npx supabase start            # starts local Postgres + Auth, applies migrations
cp .env.example .env.local    # then paste the URL and keys `supabase start` printed
npm run create-owner -- "Owner Name" owner@example.com   # prompts for a password
npm run dev                   # http://localhost:3000
```

Public sign-up is disabled (`supabase/config.jsonc`). The owner creates
cashier accounts from the **Staff** screen.

To reset the local database (drops all local data): `npx supabase db reset`.

## Environment variables

| Name | Where | Purpose |
| --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | browser + server | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | browser + server | Publishable (anon) key; all access goes through row-level security |
| `SUPABASE_SECRET_KEY` | **server only** | Secret (service role) key, used only to create and disable logins after the owner is verified |
| `TEST_DATABASE_ADMIN_URL` | tests only | A local, disposable Postgres; the `lottery_test` database is dropped and recreated each run |

Never commit `.env.local` or paste the secret key anywhere public.

## Checks

```bash
npm run lint        # ESLint
npm run typecheck   # route types + TypeScript
npm test            # unit + database tests
npm run build       # production build
```

### Database tests

`npm run test:db` applies every migration in `supabase/migrations` to a fresh
`lottery_test` database on a plain PostgreSQL server, using a small stand-in
for Supabase's `auth` schema and API roles (`tests/db/supabase-stub.sql`).
Each test runs in a transaction that is rolled back. This tests constraints,
triggers and row-level security without Docker. Point
`TEST_DATABASE_ADMIN_URL` at a local server only.

### Browser smoke test

With the local Supabase stack and `npm run build && npm start` running:

```bash
OWNER_EMAIL=... OWNER_PASSWORD=... npm run test:e2e
```

It drives Chrome (`CHROME_PATH`, default `/usr/bin/google-chrome`) through
sign-in, cashier creation, the owner-only Staff page and disabling a cashier.
It creates a test cashier, so run it only against a local database.

`tests/e2e/closing.mjs` (same setup, plus `CASHIER_EMAIL`/`CASHIER_PASSWORD`
of a cashier who may enter closings, and no closing yet for today) drives a
cashier entering and submitting tonight's closing on a phone-sized screen and
the owner finalizing it. Set `SHOTS_DIR` to save screenshots.

CI (`.github/workflows/ci.yml`) runs lint, type check, all tests and the
build on every pull request.

## Project layout

```
supabase/migrations/   schema, guards, row-level security, defaults
src/lib/               auth (server-side checks), permissions, money helpers, Supabase clients
src/app/               pages: /login, / (home), /closing, /books, /closings and /staff (owner)
src/proxy.ts           refreshes the session cookie; redirects signed-out visitors
tests/db/              database integration tests
scripts/               one-off admin scripts (create the owner)
docs/                  architecture and decisions
```
