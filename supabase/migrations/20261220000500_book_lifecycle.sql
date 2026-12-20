-- Book lifecycle: add, activate, end and replace books, plus the inventory
-- read model. Every write is a SECURITY DEFINER function that checks the
-- caller, runs in one transaction, and is idempotent per request id, so a
-- double click or a retried network request can never create two books or
-- end a book twice.

-- ---------------------------------------------------------------------------
-- Idempotency log
-- ---------------------------------------------------------------------------

create table public.request_log (
  request_id uuid primary key,
  action text not null,
  actor_id uuid references auth.users (id),
  result jsonb not null,
  created_at timestamptz not null default now()
);

alter table public.request_log enable row level security;
alter table public.request_log force row level security;
revoke all on public.request_log from anon, authenticated;

create trigger request_log_append_only
  before update or delete on public.request_log
  for each row execute function public.tg_append_only();

-- Serialises calls that share a request id and returns the stored result if
-- that request already completed. Returns null for a new request.
create or replace function public.begin_request(p_request_id uuid, p_action text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  prior public.request_log%rowtype;
begin
  if p_request_id is null then
    raise exception 'A request id is required' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_request_id::text, 0));
  select * into prior from public.request_log where request_id = p_request_id;
  if found then
    if prior.action <> p_action then
      raise exception 'Request id already used for a different action' using errcode = '22023';
    end if;
    return prior.result || jsonb_build_object('replayed', true);
  end if;
  return null;
end;
$$;

create or replace function public.finish_request(p_request_id uuid, p_action text, p_result jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.request_log (request_id, action, actor_id, result)
  values (p_request_id, p_action, auth.uid(), p_result);
  return p_result || jsonb_build_object('replayed', false);
end;
$$;

create or replace function public.require_owner()
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_owner() then
    raise exception 'Only the store owner can do this' using errcode = '42501';
  end if;
  return auth.uid();
end;
$$;

-- ---------------------------------------------------------------------------
-- Positions
-- ---------------------------------------------------------------------------

-- The book's position on its most recent finalized closing, or its start
-- position (1) if it has never been on a finalized closing. This is the
-- reference point for the next closing and for ending a book.
create or replace function public.book_official_position(p_book_id uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select l.next_position
       from public.closing_lines l
       join public.closings c on c.id = l.closing_id
      where l.book_id = p_book_id and c.status = 'finalized'
      order by c.business_date desc
      limit 1),
    (select b.start_position from public.books b where b.id = p_book_id)
  )
$$;

-- ---------------------------------------------------------------------------
-- Internal helpers (not callable by API users)
-- ---------------------------------------------------------------------------

create or replace function public.normalize_book_code(p_value text)
returns text
language sql
immutable
set search_path = ''
as $$
  select upper(btrim(p_value))
$$;

create or replace function public.insert_book(
  p_ticket_type_id uuid,
  p_game_number text,
  p_book_number text,
  p_ticket_count integer,
  p_actor uuid
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  tt public.ticket_types%rowtype;
  new_id uuid;
  count_to_use integer;
begin
  select * into tt from public.ticket_types where id = p_ticket_type_id;
  if not found then
    raise exception 'Unknown ticket type' using errcode = '22023';
  end if;
  if not tt.is_active then
    raise exception 'This denomination is turned off in settings' using errcode = '22023';
  end if;

  count_to_use := coalesce(p_ticket_count, tt.default_ticket_count);
  if count_to_use < 1 or count_to_use > 1000 then
    raise exception 'Tickets per book must be between 1 and 1000' using errcode = '22023';
  end if;

  if exists (
    select 1 from public.books
     where game_number = public.normalize_book_code(p_game_number)
       and book_number = public.normalize_book_code(p_book_number)
  ) then
    raise exception 'Book % - % is already in the system',
      public.normalize_book_code(p_game_number), public.normalize_book_code(p_book_number)
      using errcode = '23505';
  end if;

  insert into public.books (
    ticket_type_id, game_number, book_number, price_cents, ticket_count, received_by
  ) values (
    tt.id,
    public.normalize_book_code(p_game_number),
    public.normalize_book_code(p_book_number),
    tt.price_cents,
    count_to_use,
    p_actor
  )
  returning id into new_id;

  insert into public.book_events (book_id, event_type, business_date, position, actor_id, details)
  values (new_id, 'received', public.store_business_date(), 1, p_actor,
          jsonb_build_object('ticket_count', count_to_use,
                             'default_ticket_count', tt.default_ticket_count,
                             'price_cents', tt.price_cents));
  return new_id;
end;
$$;

create or replace function public.activate_book_row(p_book_id uuid, p_actor uuid, p_related uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  b public.books%rowtype;
  bdate date := public.store_business_date();
begin
  select * into b from public.books where id = p_book_id for update;
  if not found then
    raise exception 'Book not found' using errcode = 'P0002';
  end if;
  if b.status <> 'received' then
    raise exception 'Only a received book can be put on display (this one is %)', b.status
      using errcode = 'P0001';
  end if;

  update public.books
     set status = 'active',
         activated_at = now(),
         activated_business_date = bdate,
         activated_by = p_actor
   where id = p_book_id;

  insert into public.book_events (book_id, event_type, business_date, position, related_book_id, actor_id)
  values (p_book_id, 'activated', bdate, 1, p_related, p_actor);
end;
$$;

-- Ends a book and returns the tickets sold since the last official closing
-- and the unused tickets.
create or replace function public.end_book_row(
  p_book_id uuid,
  p_outcome public.book_status,
  p_final_position integer,
  p_reason text,
  p_replacement uuid,
  p_actor uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  b public.books%rowtype;
  official integer;
  final_pos integer;
  sold integer;
  unused integer;
  bdate date := public.store_business_date();
  reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  select * into b from public.books where id = p_book_id for update;
  if not found then
    raise exception 'Book not found' using errcode = 'P0002';
  end if;

  if p_outcome not in ('sold_out', 'replaced', 'closed', 'discarded', 'returned') then
    raise exception 'Unknown way to end a book: %', p_outcome using errcode = '22023';
  end if;

  if b.status = 'received' then
    -- Never on display, so nothing was sold.
    if p_outcome not in ('returned', 'discarded') then
      raise exception 'A book that was never put on display can only be returned or discarded'
        using errcode = 'P0001';
    end if;
    if p_final_position is not null and p_final_position <> 1 then
      raise exception 'A book never put on display has sold nothing; its next ticket is 1'
        using errcode = 'P0001';
    end if;
    official := 1;
    final_pos := 1;
  elsif b.status = 'active' then
    official := public.book_official_position(b.id);
    final_pos := case when p_outcome = 'sold_out' then coalesce(p_final_position, b.ticket_count + 1)
                      else p_final_position end;
    if final_pos is null then
      raise exception 'Enter the next ticket to sell for this book' using errcode = '22023';
    end if;
    if final_pos < official then
      raise exception 'Next ticket % is lower than the last official closing position %',
        final_pos, official using errcode = 'P0001';
    end if;
    if final_pos > b.ticket_count + 1 then
      raise exception 'Next ticket cannot be more than % for a % ticket book (% means sold out)',
        b.ticket_count + 1, b.ticket_count, b.ticket_count + 1 using errcode = 'P0001';
    end if;
    if p_outcome = 'sold_out' and final_pos <> b.ticket_count + 1 then
      raise exception 'A sold out % ticket book must be at %', b.ticket_count, b.ticket_count + 1
        using errcode = 'P0001';
    end if;
    if p_outcome in ('closed', 'discarded', 'returned') and final_pos = b.ticket_count + 1 then
      raise exception 'Every ticket is sold; choose Sold out or Replace instead' using errcode = 'P0001';
    end if;
  else
    raise exception 'This book has already ended (%)', b.status using errcode = 'P0001';
  end if;

  if p_outcome not in ('sold_out') and (reason is null or length(reason) < 3) then
    raise exception 'Enter a reason (at least 3 characters)' using errcode = '22023';
  end if;

  sold := final_pos - official;
  unused := b.ticket_count + 1 - final_pos;

  update public.books
     set status = p_outcome,
         ended_at = now(),
         ended_business_date = bdate,
         ended_by = p_actor,
         final_position = final_pos,
         unused_tickets = unused,
         end_reason = reason,
         replaced_by_book_id = p_replacement
   where id = b.id;

  insert into public.book_events (
    book_id, event_type, business_date, position, tickets_sold, unused_tickets,
    reason, related_book_id, actor_id, details
  ) values (
    b.id, p_outcome::text::public.book_event_type, bdate, final_pos, sold, unused,
    reason, p_replacement, p_actor,
    jsonb_build_object('official_position_before', official,
                       'previous_status', b.status)
  );

  return jsonb_build_object(
    'book_id', b.id,
    'final_position', final_pos,
    'tickets_sold_since_last_closing', sold,
    'unused_tickets', unused
  );
end;
$$;

revoke all on function public.insert_book(uuid, text, text, integer, uuid) from public, anon, authenticated;
revoke all on function public.activate_book_row(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.end_book_row(uuid, public.book_status, integer, text, uuid, uuid) from public, anon, authenticated;
revoke all on function public.begin_request(uuid, text) from public, anon, authenticated;
revoke all on function public.finish_request(uuid, text, jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- API functions (owner only)
-- ---------------------------------------------------------------------------

create or replace function public.add_book(
  p_request_id uuid,
  p_ticket_type_id uuid,
  p_game_number text,
  p_book_number text,
  p_ticket_count integer default null,
  p_activate boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := public.require_owner();
  prior jsonb;
  new_id uuid;
begin
  prior := public.begin_request(p_request_id, 'add_book');
  if prior is not null then
    return prior;
  end if;

  new_id := public.insert_book(p_ticket_type_id, p_game_number, p_book_number, p_ticket_count, actor);
  if p_activate then
    perform public.activate_book_row(new_id, actor, null);
  end if;

  return public.finish_request(p_request_id, 'add_book',
    jsonb_build_object('book_id', new_id, 'activated', p_activate));
end;
$$;

create or replace function public.activate_book(p_request_id uuid, p_book_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := public.require_owner();
  prior jsonb;
begin
  prior := public.begin_request(p_request_id, 'activate_book');
  if prior is not null then
    return prior;
  end if;
  perform public.activate_book_row(p_book_id, actor, null);
  return public.finish_request(p_request_id, 'activate_book', jsonb_build_object('book_id', p_book_id));
end;
$$;

-- Ends a book without a replacement: sold out, closed, discarded or returned.
create or replace function public.end_book(
  p_request_id uuid,
  p_book_id uuid,
  p_outcome public.book_status,
  p_final_position integer,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := public.require_owner();
  prior jsonb;
  result jsonb;
begin
  prior := public.begin_request(p_request_id, 'end_book');
  if prior is not null then
    return prior;
  end if;
  if p_outcome = 'replaced' then
    raise exception 'Use replace_book to replace a book' using errcode = '22023';
  end if;
  result := public.end_book_row(p_book_id, p_outcome, p_final_position, p_reason, null, actor);
  return public.finish_request(p_request_id, 'end_book', result);
end;
$$;

-- Ends an active book and puts a new book on display in its place, in one
-- transaction. The new book starts at ticket 1 with zero sales.
create or replace function public.replace_book(
  p_request_id uuid,
  p_book_id uuid,
  p_final_position integer,
  p_reason text,
  p_new_ticket_type_id uuid,
  p_new_game_number text,
  p_new_book_number text,
  p_new_ticket_count integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := public.require_owner();
  prior jsonb;
  old_status public.book_status;
  new_id uuid;
  result jsonb;
begin
  prior := public.begin_request(p_request_id, 'replace_book');
  if prior is not null then
    return prior;
  end if;

  select status into old_status from public.books where id = p_book_id for update;
  if not found then
    raise exception 'Book not found' using errcode = 'P0002';
  end if;
  if old_status <> 'active' then
    raise exception 'Only a book on display can be replaced (this one is %)', old_status
      using errcode = 'P0001';
  end if;

  new_id := public.insert_book(p_new_ticket_type_id, p_new_game_number, p_new_book_number,
                               p_new_ticket_count, actor);
  perform public.activate_book_row(new_id, actor, p_book_id);
  result := public.end_book_row(p_book_id, 'replaced', p_final_position, p_reason, new_id, actor);

  return public.finish_request(p_request_id, 'replace_book',
    result || jsonb_build_object('new_book_id', new_id));
end;
$$;

-- ---------------------------------------------------------------------------
-- Inventory read model
-- ---------------------------------------------------------------------------

-- One row per book with its positions and remaining tickets. Dollar amounts
-- are returned only to the owner (null for cashiers).
create or replace function public.book_inventory()
returns table (
  book_id uuid,
  ticket_type_id uuid,
  game_number text,
  book_number text,
  price_cents integer,
  ticket_count integer,
  status public.book_status,
  official_position integer,
  current_position integer,
  tickets_remaining integer,
  official_tickets_sold integer,
  pending_tickets_sold integer,
  official_sales_cents bigint,
  value_remaining_cents bigint,
  last_closing_date date,
  received_at timestamptz,
  activated_business_date date,
  ended_business_date date,
  unused_tickets integer,
  end_reason text,
  replaced_by_book_id uuid
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  owner_view boolean := public.is_owner();
begin
  if not public.is_active_user() then
    raise exception 'Sign in to view inventory' using errcode = '42501';
  end if;

  return query
  with last_official as (
    select distinct on (l.book_id)
           l.book_id, l.next_position, c.business_date
      from public.closing_lines l
      join public.closings c on c.id = l.closing_id
     where c.status = 'finalized'
     order by l.book_id, c.business_date desc
  )
  select
    b.id,
    b.ticket_type_id,
    b.game_number,
    b.book_number,
    b.price_cents,
    b.ticket_count,
    b.status,
    coalesce(lo.next_position, b.start_position) as official_position,
    coalesce(b.final_position, lo.next_position, b.start_position) as current_position,
    b.ticket_count + 1 - coalesce(b.final_position, lo.next_position, b.start_position),
    coalesce(lo.next_position, b.start_position) - b.start_position,
    coalesce(b.final_position, lo.next_position, b.start_position)
      - coalesce(lo.next_position, b.start_position),
    case when owner_view then
      (coalesce(lo.next_position, b.start_position) - b.start_position)::bigint * b.price_cents end,
    case when owner_view and b.status in ('received', 'active') then
      (b.ticket_count + 1 - coalesce(lo.next_position, b.start_position))::bigint * b.price_cents end,
    lo.business_date,
    b.received_at,
    b.activated_business_date,
    b.ended_business_date,
    b.unused_tickets,
    b.end_reason,
    b.replaced_by_book_id
  from public.books b
  left join last_official lo on lo.book_id = b.id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

grant execute on function public.add_book(uuid, uuid, text, text, integer, boolean) to authenticated;
grant execute on function public.activate_book(uuid, uuid) to authenticated;
grant execute on function public.end_book(uuid, uuid, public.book_status, integer, text) to authenticated;
grant execute on function public.replace_book(uuid, uuid, integer, text, uuid, text, text, integer) to authenticated;
grant execute on function public.book_inventory() to authenticated;
grant execute on function public.require_owner() to authenticated;
revoke all on function public.book_official_position(uuid) from public, anon, authenticated;

-- PostgreSQL grants EXECUTE on new functions to PUBLIC unless told otherwise,
-- which schema-level defaults alone do not undo. Revoke it globally for
-- future functions, strip it from every existing function, then grant back
-- exactly what signed-in users need.
alter default privileges revoke execute on functions from public;
revoke execute on all functions in schema public from public, anon, authenticated;

grant execute on function public.current_app_role() to authenticated;
grant execute on function public.is_owner() to authenticated;
grant execute on function public.is_active_user() to authenticated;
grant execute on function public.can_submit_closing() to authenticated;
grant execute on function public.store_business_date(timestamptz) to authenticated;
grant execute on function public.business_date_for(timestamptz, text, integer) to authenticated;
grant execute on function public.require_owner() to authenticated;
grant execute on function public.add_book(uuid, uuid, text, text, integer, boolean) to authenticated;
grant execute on function public.activate_book(uuid, uuid) to authenticated;
grant execute on function public.end_book(uuid, uuid, public.book_status, integer, text) to authenticated;
grant execute on function public.replace_book(uuid, uuid, integer, text, uuid, text, text, integer) to authenticated;
grant execute on function public.book_inventory() to authenticated;
