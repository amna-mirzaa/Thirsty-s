# Architecture

The full Phase 1 plan (schema, workflows, permissions, risks, open questions)
was reviewed with the owner before coding. This file records what is built and
the decisions the code depends on.

## Principles

1. **The database is the source of truth for every number.** The browser sends
   ticket positions only. Tickets sold and sales are generated columns
   (`next_position - previous_position`, times `price_cents`), so they cannot
   disagree with the positions.
2. **One transaction per business action.** Closing, finalizing, book changes
   and corrections will be PostgreSQL functions (Phase 3) that check the
   caller's role and either fully succeed or change nothing.
3. **Defence in depth for permissions.** Signed-in users have no direct write
   access to books, closings or history. Row-level security filters every read.
   Server pages and actions check the role again before doing anything.
4. **History is never rewritten.** Ended books are frozen. Finalized closings
   and their lines cannot be updated or deleted except by the audited
   correction function, which opts in per transaction. `book_events`,
   `corrections` and `audit_log` are append-only (update, delete and truncate
   are blocked by triggers). Every change to core tables is written to
   `audit_log` with the acting user.
5. **Integer cents** everywhere money is stored or calculated.

## Tables

| Table | Purpose |
| --- | --- |
| `store_settings` | Single row: name, timezone, business-day cutoff hour, retention years, go-live date |
| `profiles` | One per login: name, role (`owner`/`cashier`), active, can submit closings. Exactly one owner. |
| `ticket_types` | Denominations: price in cents and default tickets per book (9 defaults from the brief) |
| `books` | Physical books: game + book number (unique), copied price and ticket count, status, lifecycle fields |
| `closings` | One per business date; `period_start_date` < `business_date` marks a multi-day gap period. Periods cannot overlap. |
| `closing_lines` | One per book per closing: previous and next position, generated tickets sold and sales |
| `book_events` | Append-only lifecycle history |
| `corrections` | Append-only record of each correction: original, corrected, reason, who, when |
| `audit_log` | Append-only row-change log written by triggers |

Book lifecycle: `received` → `active` → one of `sold_out`, `replaced`,
`closed`, `discarded`, `returned` (a received book can also be returned or
discarded). End states are final.

Closing lifecycle: `draft` → `submitted` → `finalized` (a submitted closing can
go back to draft). Each update increments `version` for stale-edit detection.

## Business date

`business_date_for(time, timezone, cutoff_hour)` = the local date in the store's
timezone, minus the cutoff hours. With a 4 AM cutoff, a closing at 1 AM on the
21st counts for the 20th. Timestamps are stored in UTC.

## Permissions

| Action | Owner | Cashier |
| --- | --- | --- |
| Manage staff, settings, denominations | Yes | No |
| Add / activate / end / replace books | Yes (Phase 3) | No |
| Read books, denominations, settings | Yes | Yes |
| Enter and submit closings | Yes | If `can_submit_closing` |
| Read open (not finalized) closings | Yes | If `can_submit_closing` |
| Read finalized history, reports, audit log | Yes | No |
| Finalize, resolve missing dates, correct | Yes | No |

## Decisions using the plan's defaults

These were proposed in Phase 1 and are in effect unless the owner changes them:

- Positions run 1 to ticket count + 1, labelled "next ticket to sell".
- Business-day cutoff 4 AM; timezone defaults to `America/New_York` and is set
  by the owner.
- Cashiers can submit closings only when the owner allows it; they do not see
  finalized history or reports.
- Game number + book number identifies a book.
- Received-but-not-displayed books are tracked (`received`).
- Ticket count can be overridden per book when it is added (Phase 3).
- Records are never deleted automatically; retention defaults to 7 years.
- Missing days: backdated closing when counts exist, otherwise one multi-day
  period (Phase 3).
