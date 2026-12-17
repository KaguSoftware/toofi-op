-- Sold out: a manager marks a dish sold out, and nobody can order it until
-- it is marked back.
--
--  * menu_items gains sold_out_at (null = can be ordered) and sold_out_by.
--    The dish stays on the menu, so staff and guests see it marked, unlike
--    is_active, which takes it off the menu.
--  * app.set_menu_item_sold_out(item, sold_out) -> {menu_item_id, sold_out,
--    sold_out_at}. Manager and owner, audited ('menu_item.sold_out'). Setting
--    the state it already has changes nothing and writes no audit row.
--  * The wall is two BEFORE INSERT triggers, not edits to add_items or
--    send_guest_order, so a later rewrite of those functions cannot lose it:
--      order_items: a line for a sold-out dish raises ITEM_SOLD_OUT (this covers
--        add_items and accept_guest_order, which adds lines through add_items);
--      guest_orders: a guest basket with a sold-out dish raises ITEM_SOLD_OUT.
--    Lines already sent stay as they are; merge_tabs moves lines with UPDATE.
--  * app.guest_menu() is recreated (same signature, same grant to anon) so each
--    item carries `sold_out` (boolean). Nothing else in it changes.
--  * A change of sold_out_at signals the 'tabs' topic, so every tablet refetches
--    its menu at once.

alter table menu_items
  add column sold_out_at timestamptz,
  add column sold_out_by uuid references staff (id),
  add constraint menu_items_sold_out_by check ((sold_out_at is null) = (sold_out_by is null));

-- ---------------------------------------------------------------------------
-- app.set_menu_item_sold_out(item, sold_out) -> {menu_item_id, sold_out, sold_out_at}
-- ---------------------------------------------------------------------------
create or replace function app.set_menu_item_sold_out(p_item_id uuid, p_sold_out boolean) returns jsonb
language plpgsql security definer set search_path = public as $set_menu_item_sold_out$
declare
  v_item menu_items%rowtype;
  v_at   timestamptz;
begin
  if not app.is_staff('manager', 'owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  if p_sold_out is null then
    raise exception 'ACTIVE_FLAG_REQUIRED' using errcode = 'P0001';
  end if;
  select * into v_item from menu_items i
   where i.id = p_item_id and i.venue_id = app.current_venue() for update;
  if not found then
    raise exception 'ITEM_NOT_FOUND' using errcode = 'P0001';
  end if;

  if (v_item.sold_out_at is not null) = p_sold_out then
    return jsonb_build_object('menu_item_id', v_item.id, 'sold_out', p_sold_out, 'sold_out_at', v_item.sold_out_at);
  end if;

  v_at := case when p_sold_out then now() end;
  update menu_items
     set sold_out_at = v_at, sold_out_by = case when p_sold_out then auth.uid() end
   where id = v_item.id;
  perform app.write_audit('menu_item.sold_out', 'menu_items', v_item.id,
    jsonb_build_object('sold_out', v_item.sold_out_at is not null, 'name_en', v_item.name_en, 'name_ar', v_item.name_ar),
    jsonb_build_object('sold_out', p_sold_out, 'name_en', v_item.name_en, 'name_ar', v_item.name_ar));
  return jsonb_build_object('menu_item_id', v_item.id, 'sold_out', p_sold_out, 'sold_out_at', v_at);
end $set_menu_item_sold_out$;

revoke all on function app.set_menu_item_sold_out(uuid, boolean) from public, anon, authenticated;
grant execute on function app.set_menu_item_sold_out(uuid, boolean) to authenticated;

-- ---------------------------------------------------------------------------
-- The wall: no new line and no guest basket for a sold-out dish.
-- ---------------------------------------------------------------------------
create or replace function app.refuse_sold_out_line() returns trigger
language plpgsql security definer set search_path = public as $refuse_sold_out_line$
begin
  if exists (select 1 from menu_items mi where mi.id = new.menu_item_id and mi.sold_out_at is not null) then
    raise exception 'ITEM_SOLD_OUT' using errcode = 'P0001';
  end if;
  return new;
end $refuse_sold_out_line$;

create or replace function app.refuse_sold_out_guest_order() returns trigger
language plpgsql security definer set search_path = public as $refuse_sold_out_guest_order$
begin
  if jsonb_typeof(new.items) = 'array' and exists (
       select 1
         from jsonb_array_elements(new.items) e
         join menu_items mi on mi.id::text = lower(e ->> 'menu_item_id')
        where mi.sold_out_at is not null) then
    raise exception 'ITEM_SOLD_OUT' using errcode = 'P0001';
  end if;
  return new;
end $refuse_sold_out_guest_order$;

revoke all on function app.refuse_sold_out_line() from public, anon, authenticated;
revoke all on function app.refuse_sold_out_guest_order() from public, anon, authenticated;

create trigger order_items_refuse_sold_out
  before insert on order_items
  for each row execute function app.refuse_sold_out_line();

create trigger guest_orders_refuse_sold_out
  before insert on guest_orders
  for each row execute function app.refuse_sold_out_guest_order();

-- Tablets refetch their menu when a dish is marked or unmarked.
create trigger menu_items_sold_out_rt
  after update of sold_out_at on menu_items
  for each row
  when (old.sold_out_at is distinct from new.sold_out_at)
  execute function app.rt_signal('tabs');

-- ---------------------------------------------------------------------------
-- app.guest_menu(): 0152's body, each item with `sold_out`.
-- ---------------------------------------------------------------------------
create or replace function app.guest_menu() returns jsonb
language sql stable security definer set search_path = public as $guest_menu$
  with v as (select v.id, v.name from venues v where v.id = app.current_venue())
  select jsonb_build_object(
    'venue', (select jsonb_build_object('name', v.name) from v),
    'categories', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', c.id, 'name_en', c.name_en, 'name_ar', c.name_ar, 'sort', c.sort, 'icon', c.icon,
               'items', (
                 select jsonb_agg(jsonb_build_object(
                          'id', i.id, 'name_en', i.name_en, 'name_ar', i.name_ar,
                          'price', i.price, 'sort', i.sort, 'photo_path', i.photo_path,
                          'sold_out', i.sold_out_at is not null,
                          'modifier_groups', coalesce((
                            select jsonb_agg(jsonb_build_object(
                                     'id', g.id, 'name_en', g.name_en, 'name_ar', g.name_ar,
                                     'min_select', g.min_select, 'max_select', g.max_select,
                                     'modifiers', coalesce((
                                       select jsonb_agg(jsonb_build_object(
                                                'id', m.id, 'name_en', m.name_en, 'name_ar', m.name_ar,
                                                'price_delta', m.price_delta)
                                              order by m.created_at, m.id)
                                         from modifiers m
                                        where m.group_id = g.id and m.is_active), '[]'::jsonb))
                                   order by g.created_at, g.id)
                              from menu_item_modifier_groups l
                              join modifier_groups g on g.id = l.group_id
                             where l.menu_item_id = i.id), '[]'::jsonb))
                        order by i.sort, i.name_en, i.id)
                   from menu_items i
                  where i.category_id = c.id and i.is_active))
             order by c.sort, c.name_en, c.id)
        from menu_categories c
       where c.venue_id = (select id from v) and c.is_active
         and exists (select 1 from menu_items i where i.category_id = c.id and i.is_active)), '[]'::jsonb))
$guest_menu$;

revoke all on function app.guest_menu() from public, anon, authenticated;
grant execute on function app.guest_menu() to anon;
