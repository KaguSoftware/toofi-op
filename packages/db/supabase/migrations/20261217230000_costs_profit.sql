-- 20261217230000 costs and profit: what the restaurant spends, so the owner sees
-- profit and not only sales. Owner only, end to end.
--
--   expenses: money spent outside stock (rent, a generator bill, a repair). One row
--     per expense, dated by the business date it belongs to. Never deleted: a
--     wrong entry is voided with a reason and stays on record.
--   staff_wages: each person's hourly wage, append-only. The newest row is the
--     wage now; older rows are the history.
--   staff_hours: hours a person worked on a date. The wage at the moment of entry
--     is copied onto the row with the cost (round(minutes x wage / 60)), so a later
--     raise does not rewrite past months. Voided, never deleted, like expenses.
--
--   app.record_expense(spent_on, category, amount, note, key)
--   app.void_expense(expense_id, reason, key)
--   app.set_staff_wage(staff_id, hourly_wage, key)
--   app.record_staff_hours(staff_id, work_date, minutes, note, key)
--   app.void_staff_hours(entry_id, reason, key)
--   app.cost_entries(from, to)
--     {from, to,
--      expenses: [{id, spent_on, category, amount, note, recorded_by_name, created_at,
--                  voided_at, void_reason}],
--      hours: [{id, staff_id, full_name, work_date, minutes, hourly_wage, cost, note,
--               created_at, voided_at, void_reason}],
--      wages: [{staff_id, full_name, role, is_active, hourly_wage, set_at}]}
--     Expenses by spent_on and hours by work_date inside the range, voided ones
--     included (the screen shows them struck through). wages: every staff member of
--     the venue, hourly_wage null until one is set.
--   app.analytics_profit(from, to)
--     {from, to, sales, tax, food_cost, uncosted_sales, comps, stock_losses, wages,
--      wage_minutes, expenses: {total, by_category: [{category, amount, count}]},
--      profit, margin_bps, paid_outs}
--     sales      = net sales as in analytics_overview (payments - refunds).
--     tax        = the tax inside the prices of the lines sent in the range, after
--                  each line's share of the tab discount (rd(net x r, 10000 + r) per line).
--     food_cost  = cost of the stock the sold lines moved (analytics_cogs).
--     uncosted_sales = sales of lines that moved no stock (no recipe), so their
--                  ingredient cost is missing from food_cost.
--     comps      = cost of the stock used by dishes given on the house (is_comp lines,
--                  sent in the range): they leave the bill like a void but the food
--                  was made, so analytics_cogs (which skips voided lines) misses it.
--     stock_losses = waste + what stock counts wrote off (as analytics_stock_losses).
--     wages      = staff_hours cost by work_date; expenses by spent_on; voided excluded.
--     profit     = sales - tax - food_cost - comps - stock_losses - wages - expenses.total
--     margin_bps = profit over (sales - tax); null when that is not above 0.
--     paid_outs  = cash paid out of the till in the range. NOT subtracted: some of it
--                  pays for stock that food_cost already counts. Shown so the owner
--                  can record the rest as expenses.
--
-- Stock bought as a delivery is not an expense here: it reaches profit through
-- food_cost and stock_losses when it is used or lost.

create type expense_category as enum
  ('rent', 'utilities', 'salaries', 'supplies', 'maintenance', 'marketing', 'fees', 'other');

-- ---------------------------------------------------------------------------
-- A void is the only change: it fills voided_at, voided_by and void_reason once.
-- Anything else, a second void, a delete or a truncate is refused.
-- ---------------------------------------------------------------------------
create or replace function app.void_only_update() returns trigger
language plpgsql set search_path = public as $void_only_update$
begin
  if tg_op <> 'UPDATE' then
    raise exception 'APPEND_ONLY' using errcode = 'P0001';
  end if;
  if old.voided_at is not null or new.voided_at is null
     or (to_jsonb(new) - array['voided_at', 'voided_by', 'void_reason'])
        is distinct from (to_jsonb(old) - array['voided_at', 'voided_by', 'void_reason']) then
    raise exception 'APPEND_ONLY' using errcode = 'P0001';
  end if;
  return new;
end $void_only_update$;

revoke all on function app.void_only_update() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- expenses
-- ---------------------------------------------------------------------------
create table expenses (
  id              uuid primary key default gen_random_uuid(),
  venue_id        uuid not null default app.current_venue() references venues (id),
  spent_on        date not null,
  category        expense_category not null,
  amount          iqd  not null check (amount > 0),
  note            text not null default '',
  recorded_by     uuid not null references staff (id),
  idempotency_key text not null unique,
  created_at      timestamptz not null default now(),
  voided_at       timestamptz,
  voided_by       uuid references staff (id),
  void_reason     text,
  check ((voided_at is null) = (voided_by is null) and (voided_at is null) = (void_reason is null))
);
create index expenses_venue_spent_on on expenses (venue_id, spent_on);

revoke delete, truncate on expenses from service_role;
create trigger expenses_void_only
  before update or delete on expenses
  for each row execute function app.void_only_update();
create trigger expenses_no_truncate
  before truncate on expenses
  for each statement execute function app.forbid_mutation();

-- ---------------------------------------------------------------------------
-- staff_wages: append-only.
-- ---------------------------------------------------------------------------
create table staff_wages (
  id              uuid primary key default gen_random_uuid(),
  venue_id        uuid not null default app.current_venue() references venues (id),
  staff_id        uuid not null references staff (id),
  hourly_wage     iqd  not null check (hourly_wage > 0),
  set_by          uuid not null references staff (id),
  idempotency_key text not null unique,
  created_at      timestamptz not null default now()
);
create index staff_wages_staff_created on staff_wages (staff_id, created_at desc);

revoke update, delete, truncate on staff_wages from service_role;
create trigger staff_wages_append_only
  before update or delete or truncate on staff_wages
  for each statement execute function app.forbid_mutation();

-- ---------------------------------------------------------------------------
-- staff_hours
-- ---------------------------------------------------------------------------
create table staff_hours (
  id              uuid primary key default gen_random_uuid(),
  venue_id        uuid not null default app.current_venue() references venues (id),
  staff_id        uuid not null references staff (id),
  work_date       date not null,
  minutes         int  not null check (minutes between 1 and 1440),
  hourly_wage     iqd  not null check (hourly_wage > 0),
  cost            iqd  not null,
  note            text not null default '',
  recorded_by     uuid not null references staff (id),
  idempotency_key text not null unique,
  created_at      timestamptz not null default now(),
  voided_at       timestamptz,
  voided_by       uuid references staff (id),
  void_reason     text,
  check ((voided_at is null) = (voided_by is null) and (voided_at is null) = (void_reason is null))
);
create index staff_hours_venue_work_date on staff_hours (venue_id, work_date);
create index staff_hours_staff on staff_hours (staff_id);

revoke delete, truncate on staff_hours from service_role;
create trigger staff_hours_void_only
  before update or delete on staff_hours
  for each row execute function app.void_only_update();
create trigger staff_hours_no_truncate
  before truncate on staff_hours
  for each statement execute function app.forbid_mutation();

-- ---------------------------------------------------------------------------
-- RLS: select-only, the venue's owner. Pay and spending are the owner's to see.
-- ---------------------------------------------------------------------------
alter table expenses enable row level security;
alter table staff_wages enable row level security;
alter table staff_hours enable row level security;
revoke all on expenses, staff_wages, staff_hours from anon, authenticated;
grant select on expenses, staff_wages, staff_hours to authenticated;
create policy expenses_owner_read on expenses for select to authenticated
  using (venue_id = (select app.current_venue()) and (select app.is_staff('owner')));
create policy staff_wages_owner_read on staff_wages for select to authenticated
  using (venue_id = (select app.current_venue()) and (select app.is_staff('owner')));
create policy staff_hours_owner_read on staff_hours for select to authenticated
  using (venue_id = (select app.current_venue()) and (select app.is_staff('owner')));

-- ---------------------------------------------------------------------------
-- app.record_expense(spent_on, category, amount, note, key)
--   -> {expense_id, spent_on, category, amount, created_at}
-- ---------------------------------------------------------------------------
create or replace function app.record_expense(
  p_spent_on        date,
  p_category        expense_category,
  p_amount          bigint,
  p_note            text,
  p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = public as $record_expense$
declare
  v_replay jsonb;
  v_row    expenses%rowtype;
begin
  if not app.is_staff('owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  v_replay := app.claim_replay(p_idempotency_key);
  if v_replay is not null then
    return v_replay;
  end if;
  if p_spent_on is null or p_category is null then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001';
  end if;
  if p_spent_on > app.business_date(now()) then
    raise exception 'DATE_IN_FUTURE' using errcode = 'P0001';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'INVALID_AMOUNT' using errcode = 'P0001';
  end if;
  if p_category = 'other' and btrim(coalesce(p_note, '')) = '' then
    raise exception 'NOTE_REQUIRED' using errcode = 'P0001';
  end if;

  insert into expenses (spent_on, category, amount, note, recorded_by, idempotency_key)
  values (p_spent_on, p_category, p_amount, btrim(coalesce(p_note, '')), auth.uid(), p_idempotency_key)
  returning * into v_row;

  perform app.write_audit('expense.record', 'expenses', v_row.id, null, to_jsonb(v_row), nullif(v_row.note, ''));
  return app.finish_replay(p_idempotency_key, jsonb_build_object(
    'expense_id', v_row.id, 'spent_on', v_row.spent_on, 'category', v_row.category,
    'amount', v_row.amount, 'created_at', v_row.created_at));
end $record_expense$;

revoke all on function app.record_expense(date, expense_category, bigint, text, text) from public, anon, authenticated;
grant execute on function app.record_expense(date, expense_category, bigint, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- app.void_expense(expense_id, reason, key) -> {expense_id, voided_at}
-- ---------------------------------------------------------------------------
create or replace function app.void_expense(p_expense_id uuid, p_reason text, p_idempotency_key text)
returns jsonb
language plpgsql security definer set search_path = public as $void_expense$
declare
  v_replay jsonb;
  v_old    expenses%rowtype;
  v_row    expenses%rowtype;
begin
  if not app.is_staff('owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  v_replay := app.claim_replay(p_idempotency_key);
  if v_replay is not null then
    return v_replay;
  end if;
  if p_reason is null or btrim(p_reason) = '' then
    raise exception 'REASON_REQUIRED' using errcode = 'P0001';
  end if;

  select * into v_old from expenses e
   where e.id = p_expense_id and e.venue_id = app.current_venue()
   for update;
  if not found then
    raise exception 'EXPENSE_NOT_FOUND' using errcode = 'P0001';
  end if;
  if v_old.voided_at is not null then
    raise exception 'ENTRY_ALREADY_VOIDED' using errcode = 'P0001';
  end if;

  update expenses
     set voided_at = now(), voided_by = auth.uid(), void_reason = btrim(p_reason)
   where id = v_old.id
   returning * into v_row;

  perform app.write_audit('expense.void', 'expenses', v_row.id, to_jsonb(v_old), to_jsonb(v_row), v_row.void_reason);
  return app.finish_replay(p_idempotency_key, jsonb_build_object('expense_id', v_row.id, 'voided_at', v_row.voided_at));
end $void_expense$;

revoke all on function app.void_expense(uuid, text, text) from public, anon, authenticated;
grant execute on function app.void_expense(uuid, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- app.set_staff_wage(staff_id, hourly_wage, key) -> {staff_id, hourly_wage, set_at}
-- ---------------------------------------------------------------------------
create or replace function app.set_staff_wage(p_staff_id uuid, p_hourly_wage bigint, p_idempotency_key text)
returns jsonb
language plpgsql security definer set search_path = public as $set_staff_wage$
declare
  v_replay jsonb;
  v_old    staff_wages%rowtype;
  v_row    staff_wages%rowtype;
begin
  if not app.is_staff('owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  v_replay := app.claim_replay(p_idempotency_key);
  if v_replay is not null then
    return v_replay;
  end if;
  if not exists (select 1 from staff s where s.id = p_staff_id and s.venue_id = app.current_venue()) then
    raise exception 'STAFF_NOT_FOUND' using errcode = 'P0001';
  end if;
  if p_hourly_wage is null or p_hourly_wage <= 0 then
    raise exception 'INVALID_AMOUNT' using errcode = 'P0001';
  end if;

  select * into v_old from staff_wages w
   where w.staff_id = p_staff_id
   order by w.created_at desc, w.id desc
   limit 1;

  insert into staff_wages (staff_id, hourly_wage, set_by, idempotency_key)
  values (p_staff_id, p_hourly_wage, auth.uid(), p_idempotency_key)
  returning * into v_row;

  perform app.write_audit('staff.wage', 'staff_wages', v_row.id,
                          case when v_old.id is null then null else to_jsonb(v_old) end, to_jsonb(v_row));
  return app.finish_replay(p_idempotency_key, jsonb_build_object(
    'staff_id', v_row.staff_id, 'hourly_wage', v_row.hourly_wage, 'set_at', v_row.created_at));
end $set_staff_wage$;

revoke all on function app.set_staff_wage(uuid, bigint, text) from public, anon, authenticated;
grant execute on function app.set_staff_wage(uuid, bigint, text) to authenticated;

-- ---------------------------------------------------------------------------
-- app.record_staff_hours(staff_id, work_date, minutes, note, key)
--   -> {entry_id, staff_id, work_date, minutes, hourly_wage, cost}
-- ---------------------------------------------------------------------------
create or replace function app.record_staff_hours(
  p_staff_id        uuid,
  p_work_date       date,
  p_minutes         int,
  p_note            text,
  p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = public as $record_staff_hours$
declare
  v_replay jsonb;
  v_wage   bigint;
  v_row    staff_hours%rowtype;
begin
  if not app.is_staff('owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  v_replay := app.claim_replay(p_idempotency_key);
  if v_replay is not null then
    return v_replay;
  end if;
  if not exists (select 1 from staff s where s.id = p_staff_id and s.venue_id = app.current_venue()) then
    raise exception 'STAFF_NOT_FOUND' using errcode = 'P0001';
  end if;
  if p_work_date is null then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001';
  end if;
  if p_work_date > app.business_date(now()) then
    raise exception 'DATE_IN_FUTURE' using errcode = 'P0001';
  end if;
  if p_minutes is null or p_minutes < 1 or p_minutes > 1440 then
    raise exception 'INVALID_MINUTES' using errcode = 'P0001';
  end if;

  select w.hourly_wage into v_wage from staff_wages w
   where w.staff_id = p_staff_id
   order by w.created_at desc, w.id desc
   limit 1;
  if v_wage is null then
    raise exception 'WAGE_NOT_SET' using errcode = 'P0001';
  end if;

  insert into staff_hours (staff_id, work_date, minutes, hourly_wage, cost, note, recorded_by, idempotency_key)
  values (p_staff_id, p_work_date, p_minutes, v_wage, round(p_minutes * v_wage / 60.0)::bigint,
          btrim(coalesce(p_note, '')), auth.uid(), p_idempotency_key)
  returning * into v_row;

  perform app.write_audit('staff_hours.record', 'staff_hours', v_row.id, null, to_jsonb(v_row), nullif(v_row.note, ''));
  return app.finish_replay(p_idempotency_key, jsonb_build_object(
    'entry_id', v_row.id, 'staff_id', v_row.staff_id, 'work_date', v_row.work_date,
    'minutes', v_row.minutes, 'hourly_wage', v_row.hourly_wage, 'cost', v_row.cost));
end $record_staff_hours$;

revoke all on function app.record_staff_hours(uuid, date, int, text, text) from public, anon, authenticated;
grant execute on function app.record_staff_hours(uuid, date, int, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- app.void_staff_hours(entry_id, reason, key) -> {entry_id, voided_at}
-- ---------------------------------------------------------------------------
create or replace function app.void_staff_hours(p_entry_id uuid, p_reason text, p_idempotency_key text)
returns jsonb
language plpgsql security definer set search_path = public as $void_staff_hours$
declare
  v_replay jsonb;
  v_old    staff_hours%rowtype;
  v_row    staff_hours%rowtype;
begin
  if not app.is_staff('owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  v_replay := app.claim_replay(p_idempotency_key);
  if v_replay is not null then
    return v_replay;
  end if;
  if p_reason is null or btrim(p_reason) = '' then
    raise exception 'REASON_REQUIRED' using errcode = 'P0001';
  end if;

  select * into v_old from staff_hours h
   where h.id = p_entry_id and h.venue_id = app.current_venue()
   for update;
  if not found then
    raise exception 'HOURS_NOT_FOUND' using errcode = 'P0001';
  end if;
  if v_old.voided_at is not null then
    raise exception 'ENTRY_ALREADY_VOIDED' using errcode = 'P0001';
  end if;

  update staff_hours
     set voided_at = now(), voided_by = auth.uid(), void_reason = btrim(p_reason)
   where id = v_old.id
   returning * into v_row;

  perform app.write_audit('staff_hours.void', 'staff_hours', v_row.id, to_jsonb(v_old), to_jsonb(v_row), v_row.void_reason);
  return app.finish_replay(p_idempotency_key, jsonb_build_object('entry_id', v_row.id, 'voided_at', v_row.voided_at));
end $void_staff_hours$;

revoke all on function app.void_staff_hours(uuid, text, text) from public, anon, authenticated;
grant execute on function app.void_staff_hours(uuid, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Internal: the owner-only twin of analytics_guard.
-- ---------------------------------------------------------------------------
create or replace function app.owner_range_guard(p_from date, p_to date) returns void
language plpgsql stable security definer set search_path = public as $owner_range_guard$
begin
  if not app.is_staff('owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 366 then
    raise exception 'INVALID_RANGE' using errcode = 'P0001';
  end if;
end $owner_range_guard$;

revoke all on function app.owner_range_guard(date, date) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- app.cost_entries(from, to)
-- ---------------------------------------------------------------------------
create or replace function app.cost_entries(p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public as $cost_entries$
declare
  v_venue uuid := app.current_venue();
begin
  perform app.owner_range_guard(p_from, p_to);
  return jsonb_build_object(
    'from', p_from, 'to', p_to,
    'expenses', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', e.id, 'spent_on', e.spent_on, 'category', e.category, 'amount', e.amount,
               'note', e.note, 'recorded_by_name', s.full_name, 'created_at', e.created_at,
               'voided_at', e.voided_at, 'void_reason', e.void_reason)
             order by e.spent_on desc, e.created_at desc, e.id)
        from expenses e join staff s on s.id = e.recorded_by
       where e.venue_id = v_venue and e.spent_on between p_from and p_to), '[]'::jsonb),
    'hours', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', h.id, 'staff_id', h.staff_id, 'full_name', s.full_name, 'work_date', h.work_date,
               'minutes', h.minutes, 'hourly_wage', h.hourly_wage, 'cost', h.cost, 'note', h.note,
               'created_at', h.created_at, 'voided_at', h.voided_at, 'void_reason', h.void_reason)
             order by h.work_date desc, h.created_at desc, h.id)
        from staff_hours h join staff s on s.id = h.staff_id
       where h.venue_id = v_venue and h.work_date between p_from and p_to), '[]'::jsonb),
    'wages', coalesce((
      select jsonb_agg(jsonb_build_object(
               'staff_id', s.id, 'full_name', s.full_name, 'role', s.role, 'is_active', s.is_active,
               'hourly_wage', w.hourly_wage, 'set_at', w.created_at)
             order by s.is_active desc, s.full_name, s.id)
        from staff s
        left join lateral (
          select x.hourly_wage, x.created_at from staff_wages x
           where x.staff_id = s.id
           order by x.created_at desc, x.id desc
           limit 1) w on true
       where s.venue_id = v_venue), '[]'::jsonb));
end $cost_entries$;

revoke all on function app.cost_entries(date, date) from public, anon, authenticated;
grant execute on function app.cost_entries(date, date) to authenticated;

-- ---------------------------------------------------------------------------
-- app.analytics_profit(from, to)
-- ---------------------------------------------------------------------------
create or replace function app.analytics_profit(p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public as $analytics_profit$
declare
  v_venue     uuid := app.current_venue();
  v_tz        text;
  v_start     timestamptz;
  v_end       timestamptz;
  v_sales     bigint;
  v_tax       bigint;
  c           record;
  v_comps     bigint;
  v_losses    bigint;
  v_wages     bigint;
  v_minutes   bigint;
  v_exp_total bigint;
  v_by_cat    jsonb;
  v_paid_outs bigint;
  v_profit    bigint;
begin
  perform app.owner_range_guard(p_from, p_to);
  v_tz    := app.venue_timezone();
  v_start := p_from::timestamp at time zone v_tz;
  v_end   := (p_to + 1)::timestamp at time zone v_tz;

  select coalesce(sum(d.net), 0) into v_sales from app.sales_by_day(p_from, p_to) d;

  -- Tax inside the prices of the lines sent in the range, after their share of the discount.
  select coalesce(sum(app.round_div((x.line_total - x.discount)::numeric * x.tax_rate_bps,
                                    10000 + x.tax_rate_bps)), 0)
    into v_tax
    from app.analytics_live_tabs() t
    cross join lateral app.tab_line_discounts(t.id) x
    join order_items oi on oi.id = x.order_item_id
   where oi.created_at >= v_start and oi.created_at < v_end
     and x.tax_rate_bps > 0;

  select * into c from app.analytics_cogs(v_start, v_end);

  -- Dishes given on the house: off the bill, but their stock was used.
  select round(coalesce(sum(-m.qty * coalesce(m.unit_cost, 0)), 0))::bigint
    into v_comps
    from app.analytics_live_tabs() t
    join order_items oi on oi.tab_id = t.id
    join stock_movements m on m.ref_table = 'order_items' and m.ref_id = oi.id and m.kind = 'sale'
   where oi.is_comp and oi.created_at >= v_start and oi.created_at < v_end;

  -- Rounded per ingredient and kind, as analytics_stock_losses, so the two reports agree.
  select coalesce(sum(a.waste_value + a.missing_value), 0)
    into v_losses
    from (select round(coalesce(-sum(sm.qty * coalesce(sm.unit_cost, i.cost_per_unit))
                                  filter (where sm.kind = 'waste'), 0))::bigint as waste_value,
                 round(coalesce(-sum(sm.qty * coalesce(sm.unit_cost, i.cost_per_unit))
                                  filter (where sm.kind = 'count_adjust'), 0))::bigint as missing_value
            from stock_movements sm join ingredients i on i.id = sm.ingredient_id
           where sm.venue_id = v_venue and sm.created_at >= v_start and sm.created_at < v_end
           group by sm.ingredient_id) a;

  select coalesce(sum(h.cost), 0), coalesce(sum(h.minutes), 0)
    into v_wages, v_minutes
    from staff_hours h
   where h.venue_id = v_venue and h.voided_at is null and h.work_date between p_from and p_to;

  select coalesce(sum(x.amount), 0),
         coalesce(jsonb_agg(jsonb_build_object('category', x.category, 'amount', x.amount, 'count', x.n)
                            order by x.amount desc, x.category), '[]'::jsonb)
    into v_exp_total, v_by_cat
    from (select e.category, sum(e.amount)::bigint as amount, count(*) as n
            from expenses e
           where e.venue_id = v_venue and e.voided_at is null and e.spent_on between p_from and p_to
           group by e.category) x;

  select coalesce(sum(m.amount), 0) into v_paid_outs
    from cash_movements m
   where m.venue_id = v_venue and m.kind = 'paid_out' and m.created_at >= v_start and m.created_at < v_end;

  v_profit := v_sales - v_tax - c.cogs - v_comps - v_losses - v_wages - v_exp_total;

  return jsonb_build_object(
    'from', p_from, 'to', p_to,
    'sales', v_sales,
    'tax', v_tax,
    'food_cost', c.cogs,
    'uncosted_sales', c.item_sales - c.costed_sales,
    'comps', v_comps,
    'stock_losses', v_losses,
    'wages', v_wages,
    'wage_minutes', v_minutes,
    'expenses', jsonb_build_object('total', v_exp_total, 'by_category', v_by_cat),
    'profit', v_profit,
    'margin_bps', case when v_sales - v_tax > 0 then round(v_profit * 10000.0 / (v_sales - v_tax))::int end,
    'paid_outs', v_paid_outs);
end $analytics_profit$;

revoke all on function app.analytics_profit(date, date) from public, anon, authenticated;
grant execute on function app.analytics_profit(date, date) to authenticated;
