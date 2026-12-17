-- Kitchen tickets: every Send prints one ticket per station (kitchen, bar).
--
-- How it works:
--  * Each menu category names its print station (default kitchen; drinks go to
--    the bar). set_menu_category_station changes it.
--  * The kitchen and bar printers are 80 mm network printers on the venue LAN
--    (TCP 9100), set by a manager in ticket_printers (set_ticket_printer).
--  * When an order commits, a deferred trigger writes one kitchen_tickets row per
--    station that has lines in it, with a snapshot of the lines. Deferred, so it
--    sees every line add_items or accept_guest_order inserted after the order row,
--    and neither of those functions had to change.
--  * A till PC in the desktop app claims waiting tickets (claim_kitchen_tickets),
--    prints each to its station's printer and reports back
--    (finish_kitchen_ticket). A claim is a short lease, so two tills never print
--    the same ticket, and a till that dies mid-print gives it back.
--  * ticket_print_status tells every screen when a station has had a ticket
--    waiting for over a minute (printer off, paper out, no printer set).
--  * A manager reprints a ticket with reprint_kitchen_ticket (audited).
--
-- Takeaway and delivery tickets carry the order number and the customer name
-- in place of a table.
--
-- Tickets older than three hours are left alone: food that late is not cooked
-- from a ticket. Tickets hold no money, so they are not an append-only ledger.

alter table menu_categories add column print_station print_station not null default 'kitchen';
-- Drinks categories start at the bar; a manager can move any category.
update menu_categories set print_station = 'bar' where icon in ('hot_drink', 'cold_drink');

-- ---------------------------------------------------------------------------
-- Printers: one per station per venue. Private LAN IPv4 only.
-- ---------------------------------------------------------------------------
create table ticket_printers (
  venue_id   uuid not null default app.current_venue() references venues (id),
  station    print_station not null,
  host       text not null,
  port       int  not null default 9100 check (port between 1 and 65535),
  updated_by uuid not null references staff (id),
  updated_at timestamptz not null default now(),
  primary key (venue_id, station),
  constraint ticket_printers_host_private check (
    host ~ '^(\d{1,3}\.){3}\d{1,3}$'
    and (host::inet << '10.0.0.0/8'::inet or host::inet << '172.16.0.0/12'::inet
         or host::inet << '192.168.0.0/16'::inet))
);

create table kitchen_tickets (
  id           uuid primary key default gen_random_uuid(),
  venue_id     uuid not null references venues (id),
  order_id     uuid not null references orders (id),
  tab_id       uuid not null references tabs (id),
  station      print_station not null,
  table_label  text,                       -- NULL: no table
  order_kind   tab_kind not null default 'dine_in',
  ticket_no    int,                        -- takeaway and delivery number
  customer_name text,
  placed_by    text not null,              -- staff full name at Send
  placed_at    timestamptz not null,
  lines        jsonb not null check (jsonb_typeof(lines) = 'array' and jsonb_array_length(lines) > 0),
  claimed_by   text,                       -- station id of the till printing it
  claimed_at   timestamptz,
  printed_at   timestamptz,
  printed_by   text,
  attempts     int not null default 0,
  last_error   text,
  reprints     int not null default 0,
  created_at   timestamptz not null default now(),
  unique (order_id, station)
);
create index kitchen_tickets_waiting on kitchen_tickets (venue_id, created_at) where printed_at is null;
create index kitchen_tickets_recent on kitchen_tickets (venue_id, created_at desc);

do $rls_tickets$
declare
  t text;
begin
  foreach t in array array['ticket_printers', 'kitchen_tickets']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format(
      'create policy %I on public.%I for select to authenticated '
      'using (venue_id = (select app.current_venue()) and (select app.staff_role()) is not null)',
      t || '_staff_read', t);
  end loop;
end $rls_tickets$;

-- Screens refetch on the tabs topic (the floor and the till already listen to it).
-- A new ticket or a reprint wakes the tills that print. Claims and prints do not
-- signal: every 'tabs' signal refetches the floor, tabs and till on every device,
-- and the printer warning polls instead.
create trigger kitchen_tickets_rt after insert on kitchen_tickets
  for each row execute function app.rt_signal('tabs');
create trigger kitchen_tickets_reprint_rt after update of printed_at on kitchen_tickets
  for each row when (old.printed_at is not null and new.printed_at is null)
  execute function app.rt_signal('tabs');

-- ---------------------------------------------------------------------------
-- app.make_order_tickets(): deferred trigger on orders. One ticket per station
-- with lines, lines in menu order (category sort, then item sort).
-- ---------------------------------------------------------------------------
create or replace function app.make_order_tickets() returns trigger
language plpgsql security definer set search_path = public as $make_order_tickets$
begin
  insert into kitchen_tickets (venue_id, order_id, tab_id, station, table_label, order_kind, ticket_no,
                               customer_name, placed_by, placed_at, lines)
  select new.venue_id, new.id, new.tab_id, s.station,
         (select dt.label from dining_tables dt where dt.id = tb.table_id),
         tb.kind, tb.ticket_no, tb.customer_name,
         coalesce((select st.full_name from staff st where st.id = new.placed_by), ''),
         new.placed_at, s.lines
    from (
      select mc.print_station as station,
             jsonb_agg(jsonb_build_object(
               'qty', oi.qty, 'name_en', oi.name_en, 'name_ar', oi.name_ar, 'note', oi.note,
               'modifiers', coalesce((
                 select jsonb_agg(jsonb_build_object('name_en', m.name_en, 'name_ar', m.name_ar)
                                  order by m.name_en)
                   from order_item_modifiers m where m.order_item_id = oi.id), '[]'::jsonb))
               order by mc.sort, mi.sort, oi.name_en) as lines
        from order_items oi
        join menu_items mi on mi.id = oi.menu_item_id
        join menu_categories mc on mc.id = mi.category_id
       where oi.order_id = new.id
       group by mc.print_station
    ) s
    join tabs tb on tb.id = new.tab_id
  on conflict (order_id, station) do nothing;
  return null;
end $make_order_tickets$;

revoke all on function app.make_order_tickets() from public, anon, authenticated;

create constraint trigger orders_kitchen_tickets after insert on orders
  deferrable initially deferred
  for each row execute function app.make_order_tickets();

-- ---------------------------------------------------------------------------
-- app.claim_kitchen_tickets(device) -> [{ticket..., printer:{host,port}}]
-- Any staff signed in on a till. Claims up to 10 waiting tickets whose station
-- has a printer: not printed, not under another live claim (15 s lease), less
-- than three hours old. Oldest first.
-- ---------------------------------------------------------------------------
create or replace function app.claim_kitchen_tickets(p_device text) returns jsonb
language plpgsql security definer set search_path = public as $claim_kitchen_tickets$
declare
  v_out jsonb;
begin
  if app.staff_role() is null then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  if p_device is null or length(p_device) > 32 or p_device !~ '^[A-Z][A-Z0-9]*(-[A-Z0-9]+)*$'
     or p_device = 'UNCONFIGURED' then
    raise exception 'INVALID_DEVICE' using errcode = 'P0001';
  end if;

  with picked as (
    select k.id
      from kitchen_tickets k
      join ticket_printers p on p.venue_id = k.venue_id and p.station = k.station
     where k.venue_id = app.current_venue()
       and k.printed_at is null
       and k.created_at > now() - interval '3 hours'
       and (k.claimed_at is null or k.claimed_at < now() - interval '15 seconds')
     order by k.created_at
     limit 10
     for update of k skip locked
  ), claimed as (
    update kitchen_tickets k
       set claimed_by = p_device, claimed_at = now(), attempts = k.attempts + 1
      from picked
     where k.id = picked.id
    returning k.*
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', c.id, 'station', c.station, 'table_label', c.table_label,
           'order_kind', c.order_kind, 'ticket_no', c.ticket_no, 'customer_name', c.customer_name,
           'placed_by', c.placed_by, 'placed_at', c.placed_at, 'lines', c.lines,
           'reprints', c.reprints,
           'printer', jsonb_build_object('host', p.host, 'port', p.port))
           order by c.created_at), '[]'::jsonb)
    into v_out
    from claimed c
    join ticket_printers p on p.venue_id = c.venue_id and p.station = c.station;
  return v_out;
end $claim_kitchen_tickets$;

-- ---------------------------------------------------------------------------
-- app.finish_kitchen_ticket(ticket, device, error) -> {ok}
-- The till that holds the claim reports the result. Null error: printed. An
-- error keeps the claim time, so the ticket is tried again once the lease runs
-- out. A ticket claimed by another till since is left alone ({ok:false}).
-- ---------------------------------------------------------------------------
create or replace function app.finish_kitchen_ticket(p_ticket_id uuid, p_device text, p_error text)
returns jsonb
language plpgsql security definer set search_path = public as $finish_kitchen_ticket$
declare
  v_id uuid;
begin
  if app.staff_role() is null then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  if p_error is null then
    update kitchen_tickets
       set printed_at = now(), printed_by = p_device, claimed_by = null, claimed_at = null, last_error = null
     where id = p_ticket_id and venue_id = app.current_venue()
       and claimed_by = p_device and printed_at is null
    returning id into v_id;
  else
    update kitchen_tickets
       set last_error = left(btrim(p_error), 200)
     where id = p_ticket_id and venue_id = app.current_venue()
       and claimed_by = p_device and printed_at is null
    returning id into v_id;
  end if;
  return jsonb_build_object('ok', v_id is not null);
end $finish_kitchen_ticket$;

-- ---------------------------------------------------------------------------
-- app.reprint_kitchen_ticket(ticket) -> {ticket_id, reprints}
-- Manager or owner. Puts the ticket back in the queue, marked as a reprint.
-- ---------------------------------------------------------------------------
create or replace function app.reprint_kitchen_ticket(p_ticket_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $reprint_kitchen_ticket$
declare
  v_t kitchen_tickets%rowtype;
begin
  if not app.is_staff('manager', 'owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  update kitchen_tickets
     set printed_at = null, printed_by = null, claimed_by = null, claimed_at = null,
         last_error = null, reprints = reprints + 1, created_at = now()
   where id = p_ticket_id and venue_id = app.current_venue()
  returning * into v_t;
  if not found then
    raise exception 'TICKET_NOT_FOUND' using errcode = 'P0001';
  end if;
  perform app.write_audit('kitchen_ticket.reprint', 'kitchen_tickets', v_t.id, null,
    jsonb_build_object('station', v_t.station, 'order_id', v_t.order_id, 'reprints', v_t.reprints));
  return jsonb_build_object('ticket_id', v_t.id, 'reprints', v_t.reprints);
end $reprint_kitchen_ticket$;

-- ---------------------------------------------------------------------------
-- app.set_ticket_printer(station, host, port) -> {station, host, port}
-- Manager or owner. A null or blank host removes the station's printer.
-- ---------------------------------------------------------------------------
create or replace function app.set_ticket_printer(p_station text, p_host text, p_port int) returns jsonb
language plpgsql security definer set search_path = public as $set_ticket_printer$
declare
  v_station print_station;
  v_before  jsonb;
  v_host    text := nullif(btrim(p_host), '');
  v_port    int := coalesce(p_port, 9100);
begin
  if not app.is_staff('manager', 'owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  if p_station is null or p_station not in ('kitchen', 'bar') then
    raise exception 'INVALID_STATION' using errcode = 'P0001';
  end if;
  v_station := p_station::print_station;
  select jsonb_build_object('host', p.host, 'port', p.port) into v_before
    from ticket_printers p where p.venue_id = app.current_venue() and p.station = v_station for update;

  if v_host is null then
    delete from ticket_printers where venue_id = app.current_venue() and station = v_station;
  else
    if v_host !~ '^(\d{1,3}\.){3}\d{1,3}$' or v_port not between 1 and 65535 then
      raise exception 'INVALID_PRINTER' using errcode = 'P0001';
    end if;
    begin
      insert into ticket_printers (station, host, port, updated_by)
      values (v_station, v_host, v_port, auth.uid())
      on conflict (venue_id, station)
        do update set host = excluded.host, port = excluded.port,
                      updated_by = excluded.updated_by, updated_at = now();
    exception when check_violation or invalid_text_representation then
      raise exception 'INVALID_PRINTER' using errcode = 'P0001';
    end;
  end if;
  perform app.write_audit('ticket_printer.set', 'ticket_printers', null, v_before,
    case when v_host is null then null
         else jsonb_build_object('station', p_station, 'host', v_host, 'port', v_port) end);
  return jsonb_build_object('station', p_station, 'host', v_host,
                            'port', case when v_host is null then null else v_port end);
end $set_ticket_printer$;

-- ---------------------------------------------------------------------------
-- app.set_menu_category_station(category, station) -> {category_id, station}
-- ---------------------------------------------------------------------------
create or replace function app.set_menu_category_station(p_category_id uuid, p_station text) returns jsonb
language plpgsql security definer set search_path = public as $set_menu_category_station$
declare
  v_before print_station;
begin
  if not app.is_staff('manager', 'owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  select c.print_station into v_before from menu_categories c
   where c.id = p_category_id and c.venue_id = app.current_venue() for update;
  if not found then
    raise exception 'CATEGORY_NOT_FOUND' using errcode = 'P0001';
  end if;
  if p_station is null or p_station not in ('kitchen', 'bar') then
    raise exception 'INVALID_STATION' using errcode = 'P0001';
  end if;
  update menu_categories set print_station = p_station::print_station where id = p_category_id;
  perform app.write_audit('menu_category.set_station', 'menu_categories', p_category_id,
    jsonb_build_object('print_station', v_before), jsonb_build_object('print_station', p_station));
  return jsonb_build_object('category_id', p_category_id, 'station', p_station);
end $set_menu_category_station$;

-- ---------------------------------------------------------------------------
-- app.ticket_print_status() -> [{station, printer_set, waiting, stuck, oldest_at, last_error}]
-- Any staff. One row per station; `stuck` counts tickets waiting over a minute.
-- Server time, so a till with a wrong clock still warns at the right moment.
-- ---------------------------------------------------------------------------
create or replace function app.ticket_print_status() returns jsonb
language plpgsql stable security definer set search_path = public as $ticket_print_status$
begin
  if app.staff_role() is null then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  return (
    select coalesce(jsonb_agg(to_jsonb(r) order by r.station), '[]'::jsonb)
      from (
        select s.station,
               exists (select 1 from ticket_printers p
                        where p.venue_id = app.current_venue() and p.station = s.station) as printer_set,
               count(k.id) as waiting,
               count(k.id) filter (where k.created_at < now() - interval '1 minute') as stuck,
               min(k.created_at) as oldest_at,
               (array_agg(k.last_error order by k.claimed_at desc nulls last)
                  filter (where k.last_error is not null))[1] as last_error
          from unnest(enum_range(null::print_station)) as s(station)
          left join kitchen_tickets k
            on k.station = s.station and k.venue_id = app.current_venue()
           and k.printed_at is null and k.created_at > now() - interval '3 hours'
         group by s.station
      ) r
  );
end $ticket_print_status$;

revoke all on function app.claim_kitchen_tickets(text) from public, anon, authenticated;
revoke all on function app.finish_kitchen_ticket(uuid, text, text) from public, anon, authenticated;
revoke all on function app.reprint_kitchen_ticket(uuid) from public, anon, authenticated;
revoke all on function app.set_ticket_printer(text, text, int) from public, anon, authenticated;
revoke all on function app.set_menu_category_station(uuid, text) from public, anon, authenticated;
revoke all on function app.ticket_print_status() from public, anon, authenticated;
grant execute on function app.claim_kitchen_tickets(text) to authenticated;
grant execute on function app.finish_kitchen_ticket(uuid, text, text) to authenticated;
grant execute on function app.reprint_kitchen_ticket(uuid) to authenticated;
grant execute on function app.set_ticket_printer(text, text, int) to authenticated;
grant execute on function app.set_menu_category_station(uuid, text) to authenticated;
grant execute on function app.ticket_print_status() to authenticated;
