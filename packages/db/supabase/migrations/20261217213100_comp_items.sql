-- On the house (comps): a sent line given to the guest for free, with a reason, so the
-- owner sees who gives what away.
--
-- A comp is a void that keeps its cost: the line leaves the bill exactly like a void
-- (voided_at set, so every total already skips it), but it is marked is_comp and the
-- stock it used is NOT returned, because the food was made and served. The audit row
-- is 'order_item.comp' with the dish and its value, apart from 'order_item.void'.
--
-- Who: a manager or owner directly; a waiter or cashier with a manager PIN, bound to
-- the line (action 'comp_item'), the same rule as a void.

alter table order_items
  add column is_comp boolean not null default false,
  add constraint order_items_comp_is_voided check (not is_comp or voided_at is not null);

-- The stock ledger: a void returns the line's ingredients; a comp does not.
create or replace function app.stock_on_void() returns trigger
language plpgsql security definer set search_path = public as $stock_on_void$
begin
  if new.is_comp then
    return null;
  end if;
  insert into stock_movements (venue_id, ingredient_id, kind, qty, unit_cost, ref_table, ref_id, actor_id)
  select m.venue_id, m.ingredient_id, 'void_return', -m.qty, m.unit_cost,
         'order_items', new.id, auth.uid()
    from stock_movements m
   where m.ref_table = 'order_items' and m.ref_id = new.id and m.kind = 'sale';
  return null;
end $stock_on_void$;

revoke all on function app.stock_on_void() from public, anon, authenticated;

create or replace function app.comp_item(p_order_item_id uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = public as $comp_item$
declare
  v_tab_id uuid;
  v_tab    tabs%rowtype;
  v_line   order_items%rowtype;
  v_auth   uuid;
  v_totals jsonb;
begin
  if app.staff_role() is null then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  if p_reason is null or btrim(p_reason) = '' then
    raise exception 'REASON_REQUIRED' using errcode = 'P0001';
  end if;
  select oi.tab_id into v_tab_id from order_items oi
   where oi.id = p_order_item_id and oi.venue_id = app.current_venue();
  if v_tab_id is null then
    raise exception 'LINE_NOT_FOUND' using errcode = 'P0001';
  end if;

  -- Lock order: the tab, then its line.
  v_tab := app.lock_open_tab(v_tab_id);
  select * into v_line from order_items where id = p_order_item_id for update;
  if v_line.voided_at is not null then
    raise exception 'LINE_ALREADY_VOIDED' using errcode = 'P0001';
  end if;

  v_auth := case when app.is_staff('manager', 'owner') then auth.uid()
                 else app.consume_pin_grant('comp_item', v_line.id) end;
  update order_items
     set voided_at = now(), voided_by = auth.uid(), void_reason = btrim(p_reason),
         void_authorized_by = v_auth, is_comp = true
   where id = v_line.id;

  v_totals := app.tab_after_change(v_tab.id);
  perform app.write_audit('order_item.comp', 'order_items', v_line.id, to_jsonb(v_line),
                          jsonb_build_object('comped_by', auth.uid(), 'name_en', v_line.name_en,
                                             'name_ar', v_line.name_ar, 'qty', v_line.qty,
                                             'value', v_line.line_total),
                          btrim(p_reason), v_auth);
  return jsonb_build_object('order_item_id', v_line.id, 'tab_id', v_tab.id, 'totals', v_totals);
end $comp_item$;

revoke all on function app.comp_item(uuid, text) from public, anon, authenticated;
grant execute on function app.comp_item(uuid, text) to authenticated;
