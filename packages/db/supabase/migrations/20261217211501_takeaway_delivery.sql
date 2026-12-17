-- Takeaway and delivery orders, part 2. A tab no longer needs a table:
--  * tabs.kind: dine_in (the default, every tab before this), takeaway or delivery.
--  * A takeaway or delivery tab has no table and a ticket number, counted from 1
--    in each business day, so staff can call "order 7" at the counter.
--  * customer_name (optional), customer_phone and delivery_address (both needed
--    for a delivery) are what the cashier and the driver need on the receipt.
--  * app.open_takeaway_tab opens one; app.open_tab still opens dine-in tabs.
--  * app.transfer_tab on a takeaway or delivery tab seats it: it becomes dine-in
--    at that table (the customer decided to eat in). Its ticket number stays.
--  * v_open_tabs gains the new columns (appended, so existing readers keep working).
--  * app.analytics_order_types: net sales and tabs per kind, for the reports.

alter table tabs
  add column kind             tab_kind not null default 'dine_in',
  add column ticket_no        int check (ticket_no is null or ticket_no >= 1),
  add column customer_name    text check (customer_name is null or char_length(customer_name) <= 80),
  add column customer_phone   text check (customer_phone is null or char_length(customer_phone) <= 30),
  add column delivery_address text check (delivery_address is null or char_length(delivery_address) <= 300),
  add constraint tabs_away_has_no_table check (kind = 'dine_in' or table_id is null),
  add constraint tabs_away_has_ticket check (kind = 'dine_in' or ticket_no is not null),
  add constraint tabs_delivery_details check (
    kind <> 'delivery'
    or (btrim(coalesce(customer_phone, '')) <> '' and btrim(coalesce(delivery_address, '')) <> ''));

-- One ticket number per business day.
create unique index tabs_ticket_per_day on tabs (day_session_id, ticket_no) where ticket_no is not null;

-- ---------------------------------------------------------------------------
-- app.open_takeaway_tab(kind, name, phone, address, key)
--   -> {tab_id, table_id (null), covers, status, opened_at, day_session_id,
--       kind, ticket_no}
-- Any active staff, like open_tab. Covers is 1.
-- ---------------------------------------------------------------------------
create or replace function app.open_takeaway_tab(
  p_kind             tab_kind,
  p_customer_name    text,
  p_customer_phone   text,
  p_delivery_address text,
  p_idempotency_key  text
) returns jsonb
language plpgsql security definer set search_path = public as $open_takeaway_tab$
declare
  v_replay  jsonb;
  v_day     uuid;
  v_ticket  int;
  v_name    text := nullif(btrim(coalesce(p_customer_name, '')), '');
  v_phone   text := nullif(btrim(coalesce(p_customer_phone, '')), '');
  v_address text := nullif(btrim(coalesce(p_delivery_address, '')), '');
  v_tab     tabs%rowtype;
begin
  if app.staff_role() is null then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  v_replay := app.claim_replay(p_idempotency_key);
  if v_replay is not null then
    return v_replay;
  end if;

  if p_kind is null or p_kind not in ('takeaway', 'delivery') then
    raise exception 'INVALID_ORDER_KIND' using errcode = 'P0001';
  end if;
  if p_kind = 'delivery' and (v_phone is null or v_address is null) then
    raise exception 'DELIVERY_DETAILS_REQUIRED' using errcode = 'P0001';
  end if;
  if char_length(v_name) > 80 or char_length(v_phone) > 30 or char_length(v_address) > 300 then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001';
  end if;

  -- FOR UPDATE (not FOR SHARE as open_tab): it also serialises ticket numbering,
  -- and close_day still cannot run until this tab is committed.
  select d.id into v_day from day_sessions d
   where d.venue_id = app.current_venue() and d.closed_at is null
   for update;
  if v_day is null then
    raise exception 'DAY_NOT_OPEN' using errcode = 'P0001';
  end if;

  select coalesce(max(t.ticket_no), 0) + 1 into v_ticket from tabs t where t.day_session_id = v_day;

  insert into tabs (day_session_id, table_id, waiter_id, covers, kind, ticket_no,
                    customer_name, customer_phone, delivery_address, idempotency_key)
  values (v_day, null, auth.uid(), 1, p_kind, v_ticket,
          v_name, v_phone, case when p_kind = 'delivery' then v_address end, p_idempotency_key)
  returning * into v_tab;

  perform app.write_audit('tab.open', 'tabs', v_tab.id, null, to_jsonb(v_tab));
  return app.finish_replay(p_idempotency_key, jsonb_build_object(
    'tab_id', v_tab.id,
    'table_id', v_tab.table_id,
    'covers', v_tab.covers,
    'status', v_tab.status,
    'opened_at', v_tab.opened_at,
    'day_session_id', v_tab.day_session_id,
    'kind', v_tab.kind,
    'ticket_no', v_tab.ticket_no));
end $open_takeaway_tab$;

-- ---------------------------------------------------------------------------
-- app.transfer_tab(tab, table) -> {tab_id, table_id}
-- As 0022, plus: a takeaway or delivery tab moved to a table becomes dine-in.
-- ---------------------------------------------------------------------------
create or replace function app.transfer_tab(p_tab_id uuid, p_table_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $transfer_tab$
declare
  v_tab        tabs%rowtype;
  v_constraint text;
begin
  if app.staff_role() is null then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  v_tab := app.lock_open_tab(p_tab_id);
  if app.staff_role() = 'waiter' and v_tab.waiter_id <> auth.uid() then
    raise exception 'NOT_YOUR_TAB' using errcode = 'P0001';
  end if;
  if p_table_id is null or not exists (
       select 1 from dining_tables dt
        where dt.id = p_table_id and dt.venue_id = app.current_venue() and dt.is_active) then
    raise exception 'TABLE_NOT_FOUND' using errcode = 'P0001';
  end if;

  if v_tab.table_id is distinct from p_table_id then
    begin
      update tabs set table_id = p_table_id, kind = 'dine_in' where id = v_tab.id;
    exception when unique_violation then
      get stacked diagnostics v_constraint = constraint_name;
      if v_constraint = 'tabs_one_open_per_table' then
        raise exception 'TABLE_OCCUPIED' using errcode = 'P0001';
      end if;
      raise;
    end;
    perform app.write_audit('tab.transfer', 'tabs', v_tab.id,
                            jsonb_build_object('table_id', v_tab.table_id, 'kind', v_tab.kind),
                            jsonb_build_object('table_id', p_table_id, 'kind', 'dine_in'));
  end if;
  return jsonb_build_object('tab_id', v_tab.id, 'table_id', p_table_id);
end $transfer_tab$;

-- ---------------------------------------------------------------------------
-- v_open_tabs: the same columns as 0025, then the order kind and customer details.
-- ---------------------------------------------------------------------------
create or replace view v_open_tabs with (security_invoker = true) as
select t.id        as tab_id,
       t.day_session_id,
       t.table_id,
       dt.label    as table_label,
       t.covers,
       t.waiter_id,
       s.full_name as waiter_name,
       t.opened_at,
       (x.tt ->> 'subtotal')::bigint as subtotal,
       (x.tt ->> 'discount')::bigint as discount,
       (x.tt ->> 'tax')::bigint      as tax,
       (x.tt ->> 'total')::bigint    as total,
       (x.tt ->> 'paid')::bigint     as paid,
       (x.tt ->> 'due')::bigint      as due,
       t.kind,
       t.ticket_no,
       t.customer_name,
       t.customer_phone,
       t.delivery_address
  from tabs t
  left join dining_tables dt on dt.id = t.table_id
  left join staff s on s.id = t.waiter_id
  cross join lateral (select app.compute_tab_totals(t.id) as tt) x
 where t.status = 'open';

revoke all on v_open_tabs from anon, authenticated;
grant select on v_open_tabs to authenticated;

-- ---------------------------------------------------------------------------
-- app.analytics_order_types(p_from, p_to)
--   {from, to, kinds: [{kind, tabs, net}] (dine_in, takeaway, delivery, always all three)}
-- Same posture and exclusions as 0044: net = payments - refunds by their own
-- created_at, tabs by opened_at; the kind is the tab's kind now (a seated
-- takeaway counts as dine-in). Sum of net = the daily net total.
-- ---------------------------------------------------------------------------
create or replace function app.analytics_order_types(p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public as $analytics_order_types$
declare
  v_tz    text;
  v_start timestamptz;
  v_end   timestamptz;
  v_out   jsonb;
begin
  perform app.analytics_guard(p_from, p_to);
  v_tz := app.venue_timezone();
  v_start := p_from::timestamp at time zone v_tz;
  v_end := (p_to + 1)::timestamp at time zone v_tz;

  with live as (select * from app.analytics_live_tabs()),
  p as (
    select t.kind, sum(x.amount) as amt
      from payments x join live t on t.id = x.tab_id
     where x.created_at >= v_start and x.created_at < v_end
     group by 1),
  r as (
    select t.kind, sum(x.amount) as amt
      from refunds x join live t on t.id = x.tab_id
     where x.created_at >= v_start and x.created_at < v_end
     group by 1),
  tb as (
    select t.kind, count(*) as n
      from live t
     where t.opened_at >= v_start and t.opened_at < v_end
     group by 1)
  select jsonb_build_object(
           'from', p_from, 'to', p_to,
           'kinds', jsonb_agg(jsonb_build_object(
                      'kind', k.kind,
                      'tabs', coalesce(tb.n, 0),
                      'net', coalesce(p.amt, 0) - coalesce(r.amt, 0))
                    order by k.kind))
    into v_out
    from unnest(enum_range(null::tab_kind)) as k(kind)
    left join p  on p.kind  = k.kind
    left join r  on r.kind  = k.kind
    left join tb on tb.kind = k.kind;
  return v_out;
end $analytics_order_types$;

revoke all on function app.open_takeaway_tab(tab_kind, text, text, text, text) from public, anon, authenticated;
revoke all on function app.transfer_tab(uuid, uuid) from public, anon, authenticated;
revoke all on function app.analytics_order_types(date, date) from public, anon, authenticated;
grant execute on function app.open_takeaway_tab(tab_kind, text, text, text, text) to authenticated;
grant execute on function app.transfer_tab(uuid, uuid) to authenticated;
grant execute on function app.analytics_order_types(date, date) to authenticated;
