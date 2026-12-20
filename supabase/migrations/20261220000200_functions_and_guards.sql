-- Helper functions, integrity guards and audit triggers.
--
-- Guards here are defence in depth: signed-in users have no direct write
-- access to books, closings or history tables at all (see 0300 migration);
-- every business write goes through owner/cashier-checked functions. These
-- triggers make sure even a mistaken admin query cannot silently rewrite
-- finalized history.

-- ---------------------------------------------------------------------------
-- Who is calling?
-- ---------------------------------------------------------------------------

create or replace function public.current_app_role()
returns public.app_role
language sql
stable
security definer
set search_path = ''
as $$
  select p.role
  from public.profiles p
  where p.id = auth.uid() and p.is_active
$$;

create or replace function public.is_owner()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(public.current_app_role() = 'owner', false)
$$;

create or replace function public.is_active_user()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.current_app_role() is not null
$$;

create or replace function public.can_submit_closing()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select p.can_submit_closing
       from public.profiles p
      where p.id = auth.uid() and p.is_active),
    false)
$$;

-- ---------------------------------------------------------------------------
-- Business date in the store's timezone
-- ---------------------------------------------------------------------------

-- The business date for a moment in time: the local date in the store's
-- timezone, shifted back one day when before the cutoff hour (so a closing
-- done at 1 AM counts for the previous day when the cutoff is 4 AM).
create or replace function public.business_date_for(
  at_time timestamptz,
  tz text,
  cutoff_hour integer
)
returns date
language sql
immutable
strict
set search_path = ''
as $$
  select ((at_time at time zone tz) - make_interval(hours => cutoff_hour))::date
$$;

create or replace function public.store_business_date(at_time timestamptz default now())
returns date
language sql
stable
security definer
set search_path = ''
as $$
  select public.business_date_for(at_time, s.timezone, s.business_day_cutoff_hour)
  from public.store_settings s
  where s.id
$$;

-- ---------------------------------------------------------------------------
-- Generic triggers
-- ---------------------------------------------------------------------------

create or replace function public.tg_set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create or replace function public.tg_append_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception '% is append-only; % is not allowed', tg_table_name, tg_op
    using errcode = 'P0001';
end;
$$;

-- True while a trusted function is applying an audited correction.
create or replace function public.finalized_write_allowed()
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(current_setting('app.allow_finalized_write', true), '') = 'on'
$$;

-- Writes one audit row for every insert, update or delete.
create or replace function public.tg_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  rec_id text;
begin
  if tg_op = 'DELETE' then
    rec_id := to_jsonb(old) ->> 'id';
  else
    rec_id := to_jsonb(new) ->> 'id';
  end if;

  insert into public.audit_log (table_name, record_id, action, old_data, new_data, actor_id)
  values (
    tg_table_name,
    rec_id,
    tg_op,
    case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) end,
    case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) end,
    auth.uid()
  );

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- store_settings guards
-- ---------------------------------------------------------------------------

create or replace function public.tg_store_settings_validate()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if not exists (select 1 from pg_catalog.pg_timezone_names where name = new.timezone) then
    raise exception 'Unknown timezone: %', new.timezone using errcode = '22023';
  end if;
  new.updated_at := now();
  new.updated_by := coalesce(auth.uid(), new.updated_by);
  return new;
end;
$$;

create trigger store_settings_validate
  before insert or update on public.store_settings
  for each row execute function public.tg_store_settings_validate();

create trigger store_settings_no_delete
  before delete on public.store_settings
  for each row execute function public.tg_append_only();

-- ---------------------------------------------------------------------------
-- profiles guards
-- ---------------------------------------------------------------------------

create or replace function public.tg_profiles_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.id <> old.id then
    raise exception 'Profile id cannot change' using errcode = 'P0001';
  end if;
  if old.role = 'owner' and new.role <> 'owner' then
    raise exception 'The owner role cannot be removed' using errcode = 'P0001';
  end if;
  if old.role = 'cashier' and new.role = 'owner' then
    raise exception 'A cashier cannot be promoted to owner' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create trigger profiles_guard
  before update on public.profiles
  for each row execute function public.tg_profiles_guard();

create trigger profiles_updated_at
  before update on public.profiles
  for each row execute function public.tg_set_updated_at();

create trigger profiles_no_delete
  before delete on public.profiles
  for each row execute function public.tg_append_only();

create trigger ticket_types_updated_at
  before update on public.ticket_types
  for each row execute function public.tg_set_updated_at();

create trigger ticket_types_no_delete
  before delete on public.ticket_types
  for each row execute function public.tg_append_only();

-- ---------------------------------------------------------------------------
-- books guards: lifecycle transitions and frozen history
-- ---------------------------------------------------------------------------

create or replace function public.tg_books_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.status <> 'received' then
      raise exception 'A new book must start as received' using errcode = 'P0001';
    end if;
    return new;
  end if;

  -- Ended books are frozen.
  if old.status not in ('received', 'active') then
    raise exception 'Book % has ended (%) and cannot be changed', old.id, old.status
      using errcode = 'P0001';
  end if;

  -- Allowed transitions.
  if new.status <> old.status then
    if not (
      (old.status = 'received' and new.status in ('active', 'returned', 'discarded'))
      or (old.status = 'active' and new.status in
            ('sold_out', 'replaced', 'closed', 'discarded', 'returned'))
    ) then
      raise exception 'Book cannot move from % to %', old.status, new.status
        using errcode = 'P0001';
    end if;
  end if;

  -- Identity and pricing are fixed once the book has been activated.
  if old.status = 'active' and (
       new.game_number <> old.game_number
    or new.book_number <> old.book_number
    or new.ticket_type_id <> old.ticket_type_id
    or new.price_cents <> old.price_cents
    or new.ticket_count <> old.ticket_count
    or new.activated_at is distinct from old.activated_at
    or new.activated_business_date is distinct from old.activated_business_date
  ) then
    raise exception 'An active book''s identity, price and ticket count cannot change'
      using errcode = 'P0001';
  end if;

  if new.id <> old.id or new.received_at <> old.received_at then
    raise exception 'Book id and received time cannot change' using errcode = 'P0001';
  end if;

  return new;
end;
$$;

create trigger books_guard
  before insert or update on public.books
  for each row execute function public.tg_books_guard();

create trigger books_no_delete
  before delete on public.books
  for each row execute function public.tg_append_only();

-- ---------------------------------------------------------------------------
-- closings guards
-- ---------------------------------------------------------------------------

create or replace function public.tg_closings_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if old.status <> 'draft' then
      raise exception 'Only draft closings can be deleted' using errcode = 'P0001';
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    if new.status <> 'draft' and not public.finalized_write_allowed() then
      raise exception 'A new closing must start as a draft' using errcode = 'P0001';
    end if;
    new.version := 1;
    return new;
  end if;

  -- UPDATE
  if old.status = 'finalized' and not public.finalized_write_allowed() then
    raise exception 'Closing for % is finalized; use an audited correction', old.business_date
      using errcode = 'P0001';
  end if;

  if new.status <> old.status and not (
       (old.status = 'draft' and new.status = 'submitted')
    or (old.status = 'submitted' and new.status in ('draft', 'finalized'))
  ) then
    raise exception 'Closing cannot move from % to %', old.status, new.status
      using errcode = 'P0001';
  end if;

  if new.business_date <> old.business_date
     or new.period_start_date <> old.period_start_date
     or new.created_by <> old.created_by
     or new.created_at <> old.created_at then
    if old.status <> 'draft' then
      raise exception 'Dates of a submitted closing cannot change' using errcode = 'P0001';
    end if;
  end if;

  new.version := old.version + 1;
  new.updated_at := now();
  return new;
end;
$$;

create trigger closings_guard
  before insert or update or delete on public.closings
  for each row execute function public.tg_closings_guard();

-- ---------------------------------------------------------------------------
-- closing_lines guards
-- ---------------------------------------------------------------------------

create or replace function public.tg_closing_lines_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  parent_status public.closing_status;
  target_closing uuid;
begin
  target_closing := case when tg_op = 'DELETE' then old.closing_id else new.closing_id end;

  select c.status into parent_status
  from public.closings c
  where c.id = target_closing;

  -- Parent already gone (cascade from deleting a draft closing).
  if parent_status is null then
    if tg_op = 'DELETE' then
      return old;
    end if;
    raise exception 'Closing % does not exist', target_closing using errcode = 'P0001';
  end if;

  if parent_status = 'finalized' and not public.finalized_write_allowed() then
    raise exception 'Lines of a finalized closing cannot be changed directly; use an audited correction'
      using errcode = 'P0001';
  end if;

  if tg_op = 'UPDATE' then
    if new.closing_id <> old.closing_id or new.book_id <> old.book_id then
      raise exception 'A closing line cannot move to another closing or book'
        using errcode = 'P0001';
    end if;
    new.updated_at := now();
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

create trigger closing_lines_guard
  before insert or update or delete on public.closing_lines
  for each row execute function public.tg_closing_lines_guard();

-- ---------------------------------------------------------------------------
-- Append-only history
-- ---------------------------------------------------------------------------

create trigger book_events_append_only
  before update or delete on public.book_events
  for each row execute function public.tg_append_only();

create trigger corrections_append_only
  before update or delete on public.corrections
  for each row execute function public.tg_append_only();

create trigger audit_log_append_only
  before update or delete on public.audit_log
  for each row execute function public.tg_append_only();

-- TRUNCATE bypasses row triggers, so block it too.
create or replace function public.tg_no_truncate()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception '% cannot be truncated', tg_table_name using errcode = 'P0001';
end;
$$;

create trigger book_events_no_truncate before truncate on public.book_events
  for each statement execute function public.tg_no_truncate();
create trigger corrections_no_truncate before truncate on public.corrections
  for each statement execute function public.tg_no_truncate();
create trigger audit_log_no_truncate before truncate on public.audit_log
  for each statement execute function public.tg_no_truncate();
create trigger closings_no_truncate before truncate on public.closings
  for each statement execute function public.tg_no_truncate();
create trigger closing_lines_no_truncate before truncate on public.closing_lines
  for each statement execute function public.tg_no_truncate();
create trigger books_no_truncate before truncate on public.books
  for each statement execute function public.tg_no_truncate();

-- ---------------------------------------------------------------------------
-- Audit triggers (run after the guards, so only accepted changes are logged)
-- ---------------------------------------------------------------------------

create trigger store_settings_audit after insert or update on public.store_settings
  for each row execute function public.tg_audit();
create trigger profiles_audit after insert or update on public.profiles
  for each row execute function public.tg_audit();
create trigger ticket_types_audit after insert or update on public.ticket_types
  for each row execute function public.tg_audit();
create trigger books_audit after insert or update on public.books
  for each row execute function public.tg_audit();
create trigger closings_audit after insert or update or delete on public.closings
  for each row execute function public.tg_audit();
create trigger closing_lines_audit after insert or update or delete on public.closing_lines
  for each row execute function public.tg_audit();
create trigger corrections_audit after insert on public.corrections
  for each row execute function public.tg_audit();
