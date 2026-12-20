-- Core schema for the lottery ticket book inventory and daily sales tracker.
--
-- Design rules (see docs/ARCHITECTURE.md):
--   * Money is integer cents (bigint/integer). No floating point anywhere.
--   * A "position" is the NEXT ticket available to sell. A fresh book is at 1;
--     a sold-out book of N tickets is at N + 1.
--   * Tickets sold on a closing line = next_position - previous_position.
--     This is a generated column, so it can never disagree with the positions.
--   * Each book copies its price and ticket count when it is added, so later
--     configuration changes never rewrite history.
--   * History tables (book_events, corrections, audit_log) are append-only.

create extension if not exists btree_gist;

-- ---------------------------------------------------------------------------
-- Enumerated types
-- ---------------------------------------------------------------------------

create type public.app_role as enum ('owner', 'cashier');

create type public.book_status as enum (
  'received',   -- in the store, not yet on display / not counted at closing
  'active',     -- on display, counted at every closing
  'sold_out',   -- every ticket sold
  'replaced',   -- removed and replaced by another book
  'closed',     -- removed for another reason (unused tickets kept)
  'discarded',  -- removed and unused tickets discarded
  'returned'    -- returned to the lottery / distributor
);

create type public.closing_status as enum ('draft', 'submitted', 'finalized');

create type public.book_event_type as enum (
  'received', 'activated', 'sold_out', 'replaced', 'closed',
  'discarded', 'returned', 'corrected'
);

-- ---------------------------------------------------------------------------
-- Store settings (exactly one row)
-- ---------------------------------------------------------------------------

create table public.store_settings (
  id boolean primary key default true check (id),
  store_name text not null default 'My Store'
    check (length(btrim(store_name)) between 1 and 120),
  -- IANA timezone name, validated by trigger (see 0200 migration).
  timezone text not null default 'America/New_York',
  -- A closing done before this local hour counts for the previous business day.
  business_day_cutoff_hour smallint not null default 4
    check (business_day_cutoff_hour between 0 and 23),
  -- Records are never deleted automatically. This is the minimum period the
  -- owner has committed to keep them; it only gates any future manual purge.
  retention_years smallint not null default 7
    check (retention_years between 3 and 50),
  -- First business date the store tracks. Gap detection starts here.
  go_live_date date,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id)
);

-- ---------------------------------------------------------------------------
-- User profiles (one per Supabase Auth user)
-- ---------------------------------------------------------------------------

create table public.profiles (
  id uuid primary key references auth.users (id) on delete restrict,
  display_name text not null
    check (length(btrim(display_name)) between 1 and 80),
  role public.app_role not null default 'cashier',
  is_active boolean not null default true,
  can_submit_closing boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- The owner can never be deactivated and can always submit closings.
  constraint owner_always_active check (role <> 'owner' or is_active),
  constraint owner_can_submit check (role <> 'owner' or can_submit_closing)
);

-- Exactly one owner (single store, single owner).
create unique index profiles_single_owner on public.profiles ((true))
  where role = 'owner';

-- ---------------------------------------------------------------------------
-- Ticket types (denomination presets)
-- ---------------------------------------------------------------------------

create table public.ticket_types (
  id uuid primary key default gen_random_uuid(),
  price_cents integer not null unique
    check (price_cents > 0 and price_cents <= 100000),
  default_ticket_count integer not null
    check (default_ticket_count between 1 and 1000),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Books (one physical book / pack)
-- ---------------------------------------------------------------------------

create table public.books (
  id uuid primary key default gen_random_uuid(),
  ticket_type_id uuid not null references public.ticket_types (id),
  game_number text not null check (game_number ~ '^[0-9A-Za-z-]{1,20}$'),
  book_number text not null check (book_number ~ '^[0-9A-Za-z-]{1,30}$'),
  -- Copied from the ticket type when the book is added; never changes after
  -- the book is activated (enforced by trigger).
  price_cents integer not null check (price_cents > 0 and price_cents <= 100000),
  ticket_count integer not null check (ticket_count between 1 and 1000),
  status public.book_status not null default 'received',
  start_position integer not null default 1 check (start_position = 1),

  received_at timestamptz not null default now(),
  received_by uuid references auth.users (id),
  activated_at timestamptz,
  activated_business_date date,
  activated_by uuid references auth.users (id),
  ended_at timestamptz,
  ended_business_date date,
  ended_by uuid references auth.users (id),
  final_position integer,
  unused_tickets integer,
  end_reason text,
  replaced_by_book_id uuid references public.books (id),

  constraint books_identity_unique unique (game_number, book_number),
  -- Lets closing_lines prove they copied the book's real price and count.
  constraint books_id_price_count_unique unique (id, price_cents, ticket_count),

  constraint books_final_position_range
    check (final_position is null or final_position between 1 and ticket_count + 1),
  constraint books_unused_matches_final
    check (unused_tickets is null
           or unused_tickets = ticket_count + 1 - final_position),
  constraint books_activation_fields
    check ((activated_at is null) = (activated_business_date is null)),
  constraint books_received_not_activated
    check (status <> 'received' or activated_at is null),
  constraint books_active_is_activated
    check (status <> 'active' or activated_at is not null),
  constraint books_open_has_no_end
    check ((status in ('received', 'active'))
           = (ended_at is null and final_position is null
              and unused_tickets is null and ended_business_date is null)),
  constraint books_sold_out_is_full
    check (status <> 'sold_out' or final_position = ticket_count + 1),
  constraint books_replaced_link
    check ((status = 'replaced') = (replaced_by_book_id is not null)),
  constraint books_not_self_replaced
    check (replaced_by_book_id is null or replaced_by_book_id <> id),
  constraint books_end_reason_required
    check (status in ('received', 'active', 'sold_out')
           or length(btrim(coalesce(end_reason, ''))) >= 3)
);

create index books_status_idx on public.books (status);

-- ---------------------------------------------------------------------------
-- Closings (one official closing per business date)
-- ---------------------------------------------------------------------------

create table public.closings (
  id uuid primary key default gen_random_uuid(),
  business_date date not null unique,
  -- Equal to business_date for a normal daily closing. Earlier when the
  -- owner records one closing that covers several days with no counts.
  period_start_date date not null,
  status public.closing_status not null default 'draft',
  is_backdated boolean not null default false,
  is_gap_period boolean generated always as (period_start_date < business_date) stored,

  created_by uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  submitted_by uuid references auth.users (id),
  submitted_at timestamptz,
  finalized_by uuid references auth.users (id),
  finalized_at timestamptz,
  updated_at timestamptz not null default now(),
  -- Optimistic concurrency: every change increments this.
  version integer not null default 1 check (version >= 1),

  total_tickets integer not null default 0 check (total_tickets >= 0),
  total_sales_cents bigint not null default 0 check (total_sales_cents >= 0),
  notes text check (notes is null or length(notes) <= 2000),

  constraint closings_period_order check (period_start_date <= business_date),
  -- No two closings may cover the same day.
  constraint closings_no_overlap exclude using gist (
    daterange(period_start_date, business_date, '[]') with &&
  ),
  constraint closings_submitted_fields
    check ((status = 'draft') = (submitted_at is null)
           and (submitted_at is null) = (submitted_by is null)),
  constraint closings_finalized_fields
    check ((status = 'finalized') = (finalized_at is not null)
           and (finalized_at is null) = (finalized_by is null))
);

create index closings_status_idx on public.closings (status, business_date);

-- ---------------------------------------------------------------------------
-- Closing lines (one per book per closing)
-- ---------------------------------------------------------------------------

create table public.closing_lines (
  id uuid primary key default gen_random_uuid(),
  closing_id uuid not null references public.closings (id) on delete cascade,
  book_id uuid not null,
  price_cents integer not null,
  ticket_count integer not null,
  -- Position from the previous finalized line, or 1 for a book never closed.
  previous_position integer not null,
  previous_line_id uuid references public.closing_lines (id),
  next_position integer not null,
  tickets_sold integer generated always as (next_position - previous_position) stored,
  sales_cents bigint generated always as
    ((next_position - previous_position)::bigint * price_cents) stored,
  -- True when this line records a book's final position as it is removed.
  is_book_end boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint closing_lines_book_fk foreign key (book_id, price_cents, ticket_count)
    references public.books (id, price_cents, ticket_count),
  constraint closing_lines_one_per_book unique (closing_id, book_id),
  constraint closing_lines_previous_range
    check (previous_position between 1 and ticket_count + 1),
  constraint closing_lines_next_not_lower
    check (next_position >= previous_position),
  constraint closing_lines_next_range
    check (next_position <= ticket_count + 1),
  constraint closing_lines_previous_link_not_self
    check (previous_line_id is null or previous_line_id <> id)
);

create index closing_lines_book_idx on public.closing_lines (book_id);
create unique index closing_lines_previous_unique
  on public.closing_lines (previous_line_id) where previous_line_id is not null;

-- ---------------------------------------------------------------------------
-- Book lifecycle events (append-only)
-- ---------------------------------------------------------------------------

create table public.book_events (
  id bigint generated always as identity primary key,
  book_id uuid not null references public.books (id),
  event_type public.book_event_type not null,
  business_date date,
  position integer,
  tickets_sold integer check (tickets_sold is null or tickets_sold >= 0),
  unused_tickets integer check (unused_tickets is null or unused_tickets >= 0),
  reason text,
  related_book_id uuid references public.books (id),
  closing_id uuid references public.closings (id),
  actor_id uuid references auth.users (id),
  occurred_at timestamptz not null default now(),
  details jsonb not null default '{}'::jsonb
);

create index book_events_book_idx on public.book_events (book_id, occurred_at);

-- ---------------------------------------------------------------------------
-- Corrections to finalized closing lines (append-only)
-- ---------------------------------------------------------------------------

create table public.corrections (
  id bigint generated always as identity primary key,
  -- One correction may change two lines (the corrected line and the next
  -- finalized line for the same book, whose previous position follows it).
  correction_group uuid not null,
  closing_line_id uuid not null references public.closing_lines (id),
  field text not null check (field in ('next_position', 'previous_position')),
  original_value integer not null,
  corrected_value integer not null,
  original_sales_cents bigint not null,
  corrected_sales_cents bigint not null,
  reason text not null check (length(btrim(reason)) >= 5),
  corrected_by uuid not null references auth.users (id),
  corrected_at timestamptz not null default now(),
  constraint corrections_changes_something check (original_value <> corrected_value)
);

create index corrections_line_idx on public.corrections (closing_line_id);

-- ---------------------------------------------------------------------------
-- Audit log (append-only, written by triggers)
-- ---------------------------------------------------------------------------

create table public.audit_log (
  id bigint generated always as identity primary key,
  table_name text not null,
  record_id text,
  action text not null check (action in ('INSERT', 'UPDATE', 'DELETE')),
  old_data jsonb,
  new_data jsonb,
  actor_id uuid,
  occurred_at timestamptz not null default now()
);

create index audit_log_table_record_idx on public.audit_log (table_name, record_id);
create index audit_log_occurred_idx on public.audit_log (occurred_at);
