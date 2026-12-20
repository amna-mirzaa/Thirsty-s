-- Daily closing workflow.
--
-- Closings form one strict sequence of business dates. Only the newest
-- closing may be open (draft or submitted); the next one cannot start until
-- it is finalized. This keeps one unambiguous "previous official position"
-- for every book:
--
--   previous position = the book's position on its last FINALIZED closing,
--                       or 1 if it has never been closed
--   tickets sold      = next position - previous position   (generated column)
--
-- Missing dates are never skipped silently. If the last closing is older than
-- the day before the date being closed, the owner must either enter the
-- missed date first (a backdated closing) or record one closing that covers
-- the whole gap as a multi-day period.

-- ---------------------------------------------------------------------------
-- Which books belong on the closing for a date
-- ---------------------------------------------------------------------------

create or replace function public.closing_books_for(p_date date, p_closing_id uuid)
returns table (
  book_id uuid,
  game_number text,
  book_number text,
  price_cents integer,
  ticket_count integer,
  previous_position integer,
  previous_line_id uuid,
  is_book_end boolean,
  fixed_next integer,
  max_next integer,
  status public.book_status
)
language sql
stable
security definer
set search_path = ''
as $$
  with last_line as (
    select distinct on (l.book_id) l.book_id, l.id, l.next_position
      from public.closing_lines l
      join public.closings c on c.id = l.closing_id
     where c.status = 'finalized'
     order by l.book_id, c.business_date desc
  )
  select
    b.id,
    b.game_number,
    b.book_number,
    b.price_cents,
    b.ticket_count,
    coalesce(ll.next_position, b.start_position),
    ll.id,
    -- A book that ended on or before this date closes out on this closing.
    (b.status not in ('received', 'active') and b.ended_business_date <= p_date),
    case when b.status not in ('received', 'active') and b.ended_business_date <= p_date
         then b.final_position end,
    -- A book that ended later than this date cannot be past its final position.
    coalesce(b.final_position, b.ticket_count + 1),
    b.status
  from public.books b
  left join last_line ll on ll.book_id = b.id
  where b.activated_business_date is not null
    and b.activated_business_date <= p_date
    and (
      b.status = 'active'
      or not exists (
        select 1
          from public.closing_lines e
         where e.book_id = b.id
           and e.is_book_end
           and e.closing_id is distinct from p_closing_id
      )
    )
$$;

revoke all on function public.closing_books_for(date, uuid) from public, anon, authenticated;

create or replace function public.latest_closing()
returns public.closings
language sql
stable
security definer
set search_path = ''
as $$
  select * from public.closings order by business_date desc limit 1
$$;

revoke all on function public.latest_closing() from public, anon, authenticated;

create or replace function public.require_closing_permission()
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.can_submit_closing() then
    raise exception 'Your account is not allowed to enter closings' using errcode = '42501';
  end if;
  return auth.uid();
end;
$$;

revoke all on function public.require_closing_permission() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Closing sheet: everything the closing screen needs for one date
-- ---------------------------------------------------------------------------

create or replace function public.closing_sheet(p_business_date date default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  today date := public.store_business_date();
  latest public.closings;
  target date;
  existing public.closings;
  owner_view boolean := public.is_owner();
  blocked text;
  gap_from date;
  gap_to date;
  lines jsonb;
begin
  perform public.require_closing_permission();
  latest := public.latest_closing();

  -- Default date: the day after the last closing (if that day has passed),
  -- otherwise today.
  target := coalesce(
    p_business_date,
    case
      when latest.id is null then today
      when latest.status <> 'finalized' then latest.business_date
      when latest.business_date + 1 < today then latest.business_date + 1
      else today
    end
  );

  if target > today then
    blocked := format('%s is in the future. Today''s business date is %s.', target, today);
  end if;

  select * into existing from public.closings where business_date = target;

  if existing.id is null and blocked is null then
    if latest.id is not null and latest.status <> 'finalized' then
      blocked := format('The closing for %s is not finalized yet. The owner must finalize it first.',
                        latest.business_date);
    elsif latest.id is not null and target <= latest.business_date then
      blocked := format('%s is already covered by the closing for %s.', target, latest.business_date);
    elsif latest.id is not null and target > latest.business_date + 1 then
      gap_from := latest.business_date + 1;
      gap_to := target - 1;
    end if;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'book_id', s.book_id,
           'game_number', s.game_number,
           'book_number', s.book_number,
           'price_cents', s.price_cents,
           'ticket_count', s.ticket_count,
           'previous_position', s.previous_position,
           'is_book_end', s.is_book_end,
           'fixed_next', s.fixed_next,
           'max_next', s.max_next,
           'status', s.status,
           'next_position', l.next_position,
           'tickets_sold', l.tickets_sold,
           'sales_cents', case when owner_view then l.sales_cents end
         ) order by s.price_cents desc, s.game_number, s.book_number), '[]'::jsonb)
    into lines
    from public.closing_books_for(target, existing.id) s
    left join public.closing_lines l on l.closing_id = existing.id and l.book_id = s.book_id;

  return jsonb_build_object(
    'business_date', target,
    'today', today,
    'is_owner', owner_view,
    'blocked', blocked,
    'gap', case when gap_from is null then null
                else jsonb_build_object('from', gap_from, 'to', gap_to) end,
    'last_closing', case when latest.id is null then null
                         else jsonb_build_object('business_date', latest.business_date,
                                                 'status', latest.status) end,
    'closing', case when existing.id is null then null else jsonb_build_object(
      'id', existing.id,
      'status', existing.status,
      'version', existing.version,
      'period_start_date', existing.period_start_date,
      'is_backdated', existing.is_backdated,
      'total_tickets', existing.total_tickets,
      'total_sales_cents', case when owner_view then existing.total_sales_cents end,
      'submitted_at', existing.submitted_at,
      'finalized_at', existing.finalized_at) end,
    'lines', lines
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Save a draft or submit it for the owner's review
-- ---------------------------------------------------------------------------

create or replace function public.save_closing(
  p_request_id uuid,
  p_business_date date,
  p_expected_version integer,
  p_lines jsonb,
  p_submit boolean default false,
  p_period_start date default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := public.require_closing_permission();
  is_owner boolean := public.is_owner();
  prior jsonb;
  today date := public.store_business_date();
  latest public.closings;
  c public.closings;
  book record;
  entry jsonb;
  next_pos integer;
  missing text[] := '{}';
  unknown_count integer;
  period_start date;
begin
  prior := public.begin_request(p_request_id, 'save_closing');
  if prior is not null then
    return prior;
  end if;

  -- One closing write at a time for the whole store.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('closings', 0));

  if p_business_date is null then
    raise exception 'Choose the business date' using errcode = '22023';
  end if;
  if p_business_date > today then
    raise exception '% is in the future. Today''s business date is %.', p_business_date, today
      using errcode = 'P0001';
  end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' then
    raise exception 'Positions must be a list' using errcode = '22023';
  end if;

  select * into c from public.closings where business_date = p_business_date for update;

  if c.id is null then
    latest := public.latest_closing();
    if p_expected_version is not null then
      raise exception 'This closing no longer exists. Reload the page.' using errcode = 'P0001';
    end if;
    if latest.id is not null and latest.status <> 'finalized' then
      raise exception 'The closing for % is not finalized yet. The owner must finalize it first.',
        latest.business_date using errcode = 'P0001';
    end if;
    if latest.id is not null and p_business_date <= latest.business_date then
      raise exception '% is already covered by the closing for %.', p_business_date, latest.business_date
        using errcode = 'P0001';
    end if;

    period_start := p_business_date;
    if latest.id is not null and p_business_date > latest.business_date + 1 then
      -- Missed dates. Only the owner decides how to record them.
      if p_period_start is null then
        raise exception 'No closing was recorded for % to %. The owner must enter the missed date first or record one closing for the whole period.',
          latest.business_date + 1, p_business_date - 1 using errcode = 'P0001';
      end if;
      if not is_owner then
        raise exception 'Only the owner can record a closing that covers missed dates' using errcode = '42501';
      end if;
      if p_period_start <> latest.business_date + 1 then
        raise exception 'A multi-day closing must start on %, the day after the last closing',
          latest.business_date + 1 using errcode = 'P0001';
      end if;
      period_start := p_period_start;
    elsif p_period_start is not null and p_period_start <> p_business_date then
      raise exception 'There are no missed dates before %', p_business_date using errcode = 'P0001';
    end if;

    if p_business_date < today and not is_owner then
      raise exception 'Only the owner can enter a closing for an earlier date' using errcode = '42501';
    end if;

    insert into public.closings (business_date, period_start_date, created_by, is_backdated)
    values (p_business_date, period_start, actor, p_business_date < today)
    returning * into c;
  else
    if c.status = 'finalized' then
      raise exception 'The closing for % is finalized. Changes need an owner correction.', c.business_date
        using errcode = 'P0001';
    end if;
    if p_expected_version is distinct from c.version then
      raise exception 'Someone else changed this closing while you were working. Reload the page and check the numbers.'
        using errcode = 'P0001';
    end if;
    if c.status = 'submitted' and not is_owner then
      raise exception 'This closing was already submitted. Ask the owner to make changes.'
        using errcode = '42501';
    end if;
  end if;

  -- Every position sent must be for a book on this closing.
  select count(*) into unknown_count
    from jsonb_array_elements(p_lines) as e(value)
   where not exists (
     select 1 from public.closing_books_for(c.business_date, c.id) s
      where s.book_id::text = e.value ->> 'book_id');
  if unknown_count > 0 then
    raise exception 'Some books are no longer on this closing. Reload the page.' using errcode = 'P0001';
  end if;

  delete from public.closing_lines where closing_id = c.id;

  for book in select * from public.closing_books_for(c.business_date, c.id) loop
    if book.is_book_end then
      next_pos := book.fixed_next;
    else
      entry := null;
      select e.value into entry
        from jsonb_array_elements(p_lines) as e(value)
       where e.value ->> 'book_id' = book.book_id::text
       limit 1;
      next_pos := null;
      if entry is not null and coalesce(entry ->> 'next_position', '') <> '' then
        if (entry ->> 'next_position') !~ '^\d{1,4}$' then
          raise exception 'Book %-%: next ticket must be a whole number', book.game_number, book.book_number
            using errcode = '22023';
        end if;
        next_pos := (entry ->> 'next_position')::integer;
      end if;
    end if;

    if next_pos is null then
      missing := missing || (book.game_number || '-' || book.book_number);
      continue;
    end if;

    if next_pos < book.previous_position then
      raise exception 'Book %-%: next ticket % is lower than the last official count %',
        book.game_number, book.book_number, next_pos, book.previous_position using errcode = 'P0001';
    end if;
    if next_pos > book.max_next then
      raise exception 'Book %-%: next ticket cannot be more than % (% means all % tickets sold)',
        book.game_number, book.book_number, book.max_next, book.ticket_count + 1, book.ticket_count
        using errcode = 'P0001';
    end if;

    insert into public.closing_lines (
      closing_id, book_id, price_cents, ticket_count, previous_position, previous_line_id,
      next_position, is_book_end
    ) values (
      c.id, book.book_id, book.price_cents, book.ticket_count, book.previous_position,
      book.previous_line_id, next_pos, book.is_book_end
    );
  end loop;

  if p_submit and cardinality(missing) > 0 then
    raise exception 'Enter the next ticket for every book before submitting. Missing: %',
      array_to_string(missing, ', ') using errcode = 'P0001';
  end if;

  update public.closings
     set total_tickets = coalesce((select sum(tickets_sold) from public.closing_lines where closing_id = c.id), 0),
         total_sales_cents = coalesce((select sum(sales_cents) from public.closing_lines where closing_id = c.id), 0),
         status = case when p_submit then 'submitted'::public.closing_status else status end,
         submitted_at = case when p_submit and status = 'draft' then now() else submitted_at end,
         submitted_by = case when p_submit and status = 'draft' then actor else submitted_by end
   where id = c.id
  returning * into c;

  return public.finish_request(p_request_id, 'save_closing', jsonb_build_object(
    'closing_id', c.id,
    'business_date', c.business_date,
    'status', c.status,
    'version', c.version,
    'missing', to_jsonb(missing)
  ));
end;
$$;

-- ---------------------------------------------------------------------------
-- Owner: send a submitted closing back to draft
-- ---------------------------------------------------------------------------

create or replace function public.reopen_closing(p_request_id uuid, p_closing_id uuid, p_expected_version integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := public.require_owner();
  prior jsonb;
  c public.closings;
begin
  prior := public.begin_request(p_request_id, 'reopen_closing');
  if prior is not null then
    return prior;
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('closings', 0));

  select * into c from public.closings where id = p_closing_id for update;
  if c.id is null then
    raise exception 'Closing not found' using errcode = 'P0002';
  end if;
  if c.status <> 'submitted' then
    raise exception 'Only a submitted closing can be sent back to draft' using errcode = 'P0001';
  end if;
  if p_expected_version is distinct from c.version then
    raise exception 'Someone else changed this closing. Reload the page.' using errcode = 'P0001';
  end if;

  update public.closings
     set status = 'draft', submitted_at = null, submitted_by = null
   where id = c.id
  returning * into c;

  return public.finish_request(p_request_id, 'reopen_closing',
    jsonb_build_object('closing_id', c.id, 'status', c.status, 'version', c.version, 'by', actor));
end;
$$;

-- ---------------------------------------------------------------------------
-- Owner: finalize. Positions become the official reference for next time.
-- ---------------------------------------------------------------------------

create or replace function public.finalize_closing(p_request_id uuid, p_closing_id uuid, p_expected_version integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := public.require_owner();
  prior jsonb;
  c public.closings;
  mismatches integer;
  sold_out record;
  sold_out_count integer := 0;
begin
  prior := public.begin_request(p_request_id, 'finalize_closing');
  if prior is not null then
    return prior;
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('closings', 0));

  select * into c from public.closings where id = p_closing_id for update;
  if c.id is null then
    raise exception 'Closing not found' using errcode = 'P0002';
  end if;
  if c.status <> 'submitted' then
    raise exception 'Only a submitted closing can be finalized (this one is %)', c.status
      using errcode = 'P0001';
  end if;
  if p_expected_version is distinct from c.version then
    raise exception 'Someone else changed this closing. Reload the page and check the numbers.'
      using errcode = 'P0001';
  end if;

  -- The lines must still match the books and official positions right now.
  select count(*) into mismatches
    from public.closing_books_for(c.business_date, c.id) s
    full join (select * from public.closing_lines where closing_id = c.id) l on l.book_id = s.book_id
   where s.book_id is null
      or l.book_id is null
      or l.previous_position <> s.previous_position
      or l.is_book_end <> s.is_book_end
      or (s.is_book_end and l.next_position <> s.fixed_next)
      or l.next_position > s.max_next;
  if mismatches > 0 then
    raise exception 'Books changed since this closing was entered. Send it back to draft, check it and submit again.'
      using errcode = 'P0001';
  end if;

  -- Books that sold out on this closing end now, dated to this closing.
  for sold_out in
    select l.id as line_id, b.id as book_id, b.ticket_count, l.tickets_sold
      from public.closing_lines l
      join public.books b on b.id = l.book_id
     where l.closing_id = c.id and b.status = 'active' and l.next_position = b.ticket_count + 1
  loop
    update public.closing_lines set is_book_end = true where id = sold_out.line_id;
    update public.books
       set status = 'sold_out', ended_at = now(), ended_business_date = c.business_date,
           ended_by = actor, final_position = sold_out.ticket_count + 1, unused_tickets = 0
     where id = sold_out.book_id;
    insert into public.book_events (book_id, event_type, business_date, position, tickets_sold,
                                    unused_tickets, closing_id, actor_id)
    values (sold_out.book_id, 'sold_out', c.business_date, sold_out.ticket_count + 1,
            sold_out.tickets_sold, 0, c.id, actor);
    sold_out_count := sold_out_count + 1;
  end loop;

  update public.closings
     set status = 'finalized', finalized_at = now(), finalized_by = actor,
         total_tickets = coalesce((select sum(tickets_sold) from public.closing_lines where closing_id = c.id), 0),
         total_sales_cents = coalesce((select sum(sales_cents) from public.closing_lines where closing_id = c.id), 0)
   where id = c.id
  returning * into c;

  update public.store_settings set go_live_date = c.period_start_date
   where id and go_live_date is null;

  return public.finish_request(p_request_id, 'finalize_closing', jsonb_build_object(
    'closing_id', c.id,
    'business_date', c.business_date,
    'status', c.status,
    'version', c.version,
    'total_tickets', c.total_tickets,
    'total_sales_cents', c.total_sales_cents,
    'books_sold_out', sold_out_count
  ));
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke execute on all functions in schema public from public, anon;
grant execute on function public.closing_sheet(date) to authenticated;
grant execute on function public.save_closing(uuid, date, integer, jsonb, boolean, date) to authenticated;
grant execute on function public.reopen_closing(uuid, uuid, integer) to authenticated;
grant execute on function public.finalize_closing(uuid, uuid, integer) to authenticated;
