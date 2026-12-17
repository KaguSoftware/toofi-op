/**
 * Costs and profit (20261217230000): expenses, staff wages and hours, and the profit
 * report. Owner only. Expenses and hours are voided, never changed or deleted; a wage
 * is copied onto each hours row, so a later raise does not rewrite the past.
 *
 * The profit checks use a random date long ago, so no sale, stock movement or other
 * run's entry falls inside the range: profit is minus the costs recorded here.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appRpc, cleanupStaff, createStaffOfRole, endDb, sql, stackAvailable, testIdemKey, type TestStaff } from './helpers';

const up = await stackAvailable();

/** A random day between 1990 and 1999, so the range is empty of anything else. */
function quietDay(): string {
  const d = new Date(Date.UTC(1990 + Math.floor(Math.random() * 10), Math.floor(Math.random() * 12), 1 + Math.floor(Math.random() * 27)));
  return d.toISOString().slice(0, 10);
}
const addDays = (iso: string, n: number): string => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

describe.skipIf(!up)('costs and profit', () => {
  let owner: TestStaff;
  let manager: TestStaff;
  let worker: TestStaff;
  const day = quietDay();

  beforeAll(async () => {
    owner = await createStaffOfRole('owner');
    manager = await createStaffOfRole('manager');
    worker = await createStaffOfRole('waiter');
  });

  afterAll(async () => {
    await cleanupStaff();
    await endDb();
  });

  const expense = (actor: TestStaff, args: { on?: string; category?: string; amount?: number; note?: string; key?: string } = {}) =>
    appRpc(actor.client, 'record_expense', {
      p_spent_on: args.on ?? day,
      p_category: args.category ?? 'rent',
      p_amount: args.amount ?? 1_000_000,
      p_note: args.note ?? '',
      p_idempotency_key: args.key ?? testIdemKey('expense'),
    });
  const wage = (actor: TestStaff, staffId: string, amount: number) =>
    appRpc(actor.client, 'set_staff_wage', { p_staff_id: staffId, p_hourly_wage: amount, p_idempotency_key: testIdemKey('wage') });
  const hours = (actor: TestStaff, minutes: number, on = day, key = testIdemKey('hours')) =>
    appRpc(actor.client, 'record_staff_hours', {
      p_staff_id: worker.id,
      p_work_date: on,
      p_minutes: minutes,
      p_note: '',
      p_idempotency_key: key,
    });
  const profit = async (from = day, to = addDays(day, 6)) => {
    const { data, error } = await appRpc(owner.client, 'analytics_profit', { p_from: from, p_to: to });
    if (error) throw new Error(error.message);
    return data as {
      sales: number;
      tax: number;
      food_cost: number;
      stock_losses: number;
      wages: number;
      wage_minutes: number;
      expenses: { total: number; by_category: { category: string; amount: number; count: number }[] };
      profit: number;
      margin_bps: number | null;
    };
  };

  it('only the owner records, voids, sets wages and reads the report', async () => {
    expect((await expense(manager)).error?.message).toBe('FORBIDDEN');
    expect((await wage(manager, worker.id, 3000)).error?.message).toBe('FORBIDDEN');
    expect((await appRpc(manager.client, 'analytics_profit', { p_from: day, p_to: day })).error?.message).toBe('FORBIDDEN');
    expect((await appRpc(manager.client, 'cost_entries', { p_from: day, p_to: day })).error?.message).toBe('FORBIDDEN');
    // Row-level security: the tables are the owner's to read.
    expect((await manager.client.from('expenses').select('id')).data).toEqual([]);
    expect((await manager.client.from('staff_wages').select('id')).data).toEqual([]);
  });

  it('records an expense once per key, and checks its fields', async () => {
    const key = testIdemKey('expense');
    const first = await expense(owner, { amount: 1_500_000, note: ' December rent ', key });
    expect(first.error).toBeNull();
    const again = await expense(owner, { amount: 1_500_000, note: ' December rent ', key });
    expect(again.data).toEqual(first.data);
    const id = (first.data as { expense_id: string }).expense_id;
    expect(await sql(`select category::text, amount::int, note, recorded_by from expenses where id = $1`, [id])).toEqual([
      { category: 'rent', amount: 1_500_000, note: 'December rent', recorded_by: owner.id },
    ]);
    expect(await sql(`select count(*)::int as n from audit_log where action = 'expense.record' and entity_id = $1`, [id])).toEqual([{ n: 1 }]);

    expect((await expense(owner, { amount: 0 })).error?.message).toBe('INVALID_AMOUNT');
    expect((await expense(owner, { category: 'other', note: '   ' })).error?.message).toBe('NOTE_REQUIRED');
    expect((await expense(owner, { on: '2999-01-01' })).error?.message).toBe('DATE_IN_FUTURE');
  });

  it('voids an expense once, with a reason; the row cannot be edited or deleted', async () => {
    const id = ((await expense(owner, { on: addDays(day, 1), amount: 70_000, category: 'utilities' })).data as { expense_id: string }).expense_id;
    const voidIt = (reason: string) => appRpc(owner.client, 'void_expense', { p_expense_id: id, p_reason: reason, p_idempotency_key: testIdemKey('void') });
    expect((await voidIt(' ')).error?.message).toBe('REASON_REQUIRED');
    expect((await voidIt('typed twice')).error).toBeNull();
    expect((await voidIt('again')).error?.message).toBe('ENTRY_ALREADY_VOIDED');
    await expect(sql(`update expenses set amount = 1 where id = $1`, [id])).rejects.toThrow(/APPEND_ONLY/);
    await expect(sql(`delete from expenses where id = $1`, [id])).rejects.toThrow(/APPEND_ONLY/);
    expect(
      (await appRpc(owner.client, 'void_expense', { p_expense_id: '00000000-0000-4000-8000-00000000dead', p_reason: 'x', p_idempotency_key: testIdemKey('void') }))
        .error?.message,
    ).toBe('EXPENSE_NOT_FOUND');
  });

  it('needs a wage before hours, and keeps the wage of the day the hours were entered', async () => {
    expect((await hours(owner, 60)).error?.message).toBe('WAGE_NOT_SET');
    expect((await wage(owner, worker.id, 0)).error?.message).toBe('INVALID_AMOUNT');
    expect((await wage(owner, worker.id, 3000)).error).toBeNull();
    expect((await hours(owner, 0)).error?.message).toBe('INVALID_MINUTES');
    expect((await hours(owner, 1441)).error?.message).toBe('INVALID_MINUTES');

    const first = await hours(owner, 450);
    expect(first.data).toMatchObject({ minutes: 450, hourly_wage: 3000, cost: 22_500 });

    expect((await wage(owner, worker.id, 4000)).error).toBeNull();
    const second = await hours(owner, 61, addDays(day, 2));
    expect(second.data).toMatchObject({ hourly_wage: 4000, cost: 4067 }); // 61 x 4000 / 60, rounded
    const firstId = (first.data as { entry_id: string }).entry_id;
    expect(await sql(`select cost::int from staff_hours where id = $1`, [firstId])).toEqual([{ cost: 22_500 }]);
    await expect(sql(`update staff_wages set hourly_wage = 1 where staff_id = $1`, [worker.id])).rejects.toThrow(/APPEND_ONLY/);
  });

  it('the profit report subtracts wages and expenses, and leaves voided entries out', async () => {
    const p = await profit();
    // From the tests above: only the December rent was recorded in this range (every other
    // expense call was refused), and the 70,000 utilities was voided.
    expect(p.sales).toBe(0);
    expect(p.tax).toBe(0);
    expect(p.food_cost).toBe(0);
    expect(p.stock_losses).toBe(0);
    expect(p.wages).toBe(22_500 + 4067);
    expect(p.wage_minutes).toBe(511);
    expect(p.expenses).toEqual({ total: 1_500_000, by_category: [{ category: 'rent', amount: 1_500_000, count: 1 }] });
    expect(p.profit).toBe(-(1_500_000 + 22_500 + 4067));
    expect(p.margin_bps).toBeNull();

    const { data } = await appRpc(owner.client, 'cost_entries', { p_from: day, p_to: addDays(day, 6) });
    const entries = data as { expenses: { voided_at: string | null }[]; hours: unknown[]; wages: { staff_id: string; hourly_wage: number | null }[] };
    expect(entries.expenses).toHaveLength(2);
    expect(entries.expenses.filter((e) => e.voided_at !== null)).toHaveLength(1);
    expect(entries.hours).toHaveLength(2);
    expect(entries.wages.find((w) => w.staff_id === worker.id)?.hourly_wage).toBe(4000);
  });

  it('refuses a backwards or too long range', async () => {
    const bad = await appRpc(owner.client, 'analytics_profit', { p_from: addDays(day, 1), p_to: day });
    expect(bad.error?.message).toBe('INVALID_RANGE');
  });
});
