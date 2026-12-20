-- Row-level security and table privileges.
--
-- Supabase grants every table in `public` to `anon` and `authenticated` by
-- default. We revoke that and grant back only what each role needs:
--
--   anon           nothing at all
--   authenticated  read access filtered by row-level security; owner-only
--                  direct updates to settings, denominations and staff flags.
--                  Books, closings and history are written ONLY through
--                  checked functions (added in the business-logic migration).
--   service_role   server-side admin (creating and disabling logins); bypasses
--                  RLS by design and is never exposed to the browser.

revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke all on all functions in schema public from anon, authenticated, public;

alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke all on functions from anon, authenticated, public;

-- Helper functions used inside policies must be callable by signed-in users.
grant execute on function public.current_app_role() to authenticated;
grant execute on function public.is_owner() to authenticated;
grant execute on function public.is_active_user() to authenticated;
grant execute on function public.can_submit_closing() to authenticated;
grant execute on function public.store_business_date(timestamptz) to authenticated;
grant execute on function public.business_date_for(timestamptz, text, integer) to authenticated;

alter table public.store_settings enable row level security;
alter table public.profiles enable row level security;
alter table public.ticket_types enable row level security;
alter table public.books enable row level security;
alter table public.closings enable row level security;
alter table public.closing_lines enable row level security;
alter table public.book_events enable row level security;
alter table public.corrections enable row level security;
alter table public.audit_log enable row level security;

alter table public.store_settings force row level security;
alter table public.profiles force row level security;
alter table public.ticket_types force row level security;
alter table public.books force row level security;
alter table public.closings force row level security;
alter table public.closing_lines force row level security;
alter table public.book_events force row level security;
alter table public.corrections force row level security;
alter table public.audit_log force row level security;

-- ---------------------------------------------------------------------------
-- store_settings: everyone signed in reads; owner updates.
-- ---------------------------------------------------------------------------

grant select on public.store_settings to authenticated;
grant update (store_name, timezone, business_day_cutoff_hour, retention_years, go_live_date)
  on public.store_settings to authenticated;

create policy store_settings_read on public.store_settings
  for select to authenticated using (public.is_active_user());

create policy store_settings_owner_update on public.store_settings
  for update to authenticated
  using (public.is_owner()) with check (public.is_owner());

-- ---------------------------------------------------------------------------
-- profiles: users read their own row; owner reads all and manages cashiers.
-- New profiles are created server-side with the service role.
-- ---------------------------------------------------------------------------

grant select on public.profiles to authenticated;
grant update (display_name, is_active, can_submit_closing) on public.profiles to authenticated;

create policy profiles_read_self on public.profiles
  for select to authenticated using (id = auth.uid());

create policy profiles_owner_read on public.profiles
  for select to authenticated using (public.is_owner());

create policy profiles_owner_update on public.profiles
  for update to authenticated
  using (public.is_owner()) with check (public.is_owner());

-- ---------------------------------------------------------------------------
-- ticket_types: everyone signed in reads; owner adds and edits.
-- ---------------------------------------------------------------------------

grant select on public.ticket_types to authenticated;
grant insert (price_cents, default_ticket_count, is_active) on public.ticket_types to authenticated;
grant update (default_ticket_count, is_active) on public.ticket_types to authenticated;

create policy ticket_types_read on public.ticket_types
  for select to authenticated using (public.is_active_user());

create policy ticket_types_owner_insert on public.ticket_types
  for insert to authenticated with check (public.is_owner());

create policy ticket_types_owner_update on public.ticket_types
  for update to authenticated
  using (public.is_owner()) with check (public.is_owner());

-- ---------------------------------------------------------------------------
-- books: everyone signed in reads (they count them at closing). No direct writes.
-- ---------------------------------------------------------------------------

grant select on public.books to authenticated;

create policy books_read on public.books
  for select to authenticated using (public.is_active_user());

-- ---------------------------------------------------------------------------
-- closings and lines: owner reads everything; a cashier allowed to submit
-- closings reads only closings that are not finalized yet. Finalized history
-- and reports are owner-only. No direct writes.
-- ---------------------------------------------------------------------------

grant select on public.closings to authenticated;
grant select on public.closing_lines to authenticated;

create policy closings_owner_read on public.closings
  for select to authenticated using (public.is_owner());

create policy closings_cashier_read_open on public.closings
  for select to authenticated
  using (public.can_submit_closing() and status <> 'finalized');

create policy closing_lines_owner_read on public.closing_lines
  for select to authenticated using (public.is_owner());

create policy closing_lines_cashier_read_open on public.closing_lines
  for select to authenticated
  using (
    public.can_submit_closing()
    and exists (
      select 1 from public.closings c
      where c.id = closing_lines.closing_id and c.status <> 'finalized'
    )
  );

-- ---------------------------------------------------------------------------
-- History: owner-only reads; nobody writes directly.
-- ---------------------------------------------------------------------------

grant select on public.book_events to authenticated;
grant select on public.corrections to authenticated;
grant select on public.audit_log to authenticated;

create policy book_events_owner_read on public.book_events
  for select to authenticated using (public.is_owner());

create policy corrections_owner_read on public.corrections
  for select to authenticated using (public.is_owner());

create policy audit_log_owner_read on public.audit_log
  for select to authenticated using (public.is_owner());
