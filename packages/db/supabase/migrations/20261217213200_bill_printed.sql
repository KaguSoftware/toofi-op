-- Bill printed: a third table state on the floor, between seated and free.
--
-- When the bill is printed for an open tab, the tab records the time. The floor shows the
-- table as "bill printed" while nothing new has been sent since: a later order puts it
-- back to seated, because the printed bill is out of date. Settling frees the table as
-- before.

alter table tabs add column bill_printed_at timestamptz;

create or replace function app.mark_bill_printed(p_tab_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $mark_bill_printed$
declare
  v_tab tabs%rowtype;
  v_at  timestamptz := now();
begin
  if app.staff_role() is null then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  v_tab := app.lock_open_tab(p_tab_id);
  update tabs set bill_printed_at = v_at where id = v_tab.id;
  perform app.write_audit('tab.bill_printed', 'tabs', v_tab.id,
                          jsonb_build_object('bill_printed_at', v_tab.bill_printed_at),
                          jsonb_build_object('bill_printed_at', v_at,
                                             'total', (app.compute_tab_totals(v_tab.id) ->> 'total')::bigint),
                          null, null);
  return jsonb_build_object('tab_id', v_tab.id, 'bill_printed_at', v_at);
end $mark_bill_printed$;

revoke all on function app.mark_bill_printed(uuid) from public, anon, authenticated;
grant execute on function app.mark_bill_printed(uuid) to authenticated;

-- The floor view, as 0025, plus bill_printed at the end (a replace may only add columns
-- at the end): true while the bill was printed after the tab's latest order.
create or replace view v_floor_status with (security_invoker = true) as
select dt.id       as table_id,
       dt.label,
       dt.area_id,
       dt.seats,
       dt.grid_x,
       dt.grid_y,
       t.id        as tab_id,
       t.covers,
       t.waiter_id,
       s.full_name as waiter_name,
       t.opened_at,
       (x.tt ->> 'total')::bigint as total,
       (x.tt ->> 'due')::bigint   as due,
       coalesce(t.bill_printed_at >= coalesce((select max(o.placed_at) from orders o where o.tab_id = t.id),
                                              t.opened_at),
                false) as bill_printed
  from dining_tables dt
  left join tabs t on t.table_id = dt.id and t.status = 'open'
  left join staff s on s.id = t.waiter_id
  left join lateral (select app.compute_tab_totals(t.id) as tt where t.id is not null) x on true
 where dt.is_active;

grant select on v_floor_status to authenticated;
