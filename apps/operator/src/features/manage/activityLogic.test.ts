import { describe as group, expect, it } from 'vitest';
import {
  approverOf,
  countByFilter,
  describe,
  fetchBounds,
  filterRows,
  inBusinessRange,
  kindOf,
  matchesFilter,
  type AuditRow,
  type DescribeContext,
} from './activityLogic';

const row = (action: string, over: Partial<AuditRow> = {}): AuditRow => ({
  id: action,
  actor_id: 'a',
  authorized_by: null,
  action,
  entity: 'x',
  entity_id: null,
  before: null,
  after: null,
  reason: null,
  created_at: '2026-12-17T18:00:00Z',
  ...over,
});

const ctx: DescribeContext = {
  name: (en) => String(en),
  money: (n) => `${n} IQD`,
  staffName: (id) => (id === 's1' ? 'Rana' : '?'),
  label: (k) => k,
};

group('kindOf', () => {
  it.each([
    ['order_item.void', 'voids'],
    ['order_item.comp', 'comps'],
    ['tab.discount', 'discounts'],
    ['payment.refund', 'refunds'],
    ['tab.cancel', 'cancels'],
    ['tab.transfer', 'moves'],
    ['tab.merge', 'moves'],
    ['menu_item.update', 'menu'],
    ['menu_item.sold_out', 'menu'],
    ['modifier_group.create', 'menu'],
    ['recipe.set', 'menu'],
    ['staff.set_role', 'staff'],
    ['cash_movement.paid_out', 'cash'],
    ['till_shift.close', 'cash'],
    ['drawer.open', 'cash'],
    ['day.close', 'cash'],
    ['expense.record', 'cash'],
    ['staff_hours.void', 'staff'],
    ['order.send', 'routine'],
    ['payment.take', 'routine'],
    ['tab.bill_printed', 'routine'],
  ])('%s is %s', (action, kind) => expect(kindOf(action)).toBe(kind));
});

group('filters', () => {
  const rows = [row('order_item.void'), row('order.send'), row('tab.discount'), row('order_item.comp')];
  it('key changes leave out routine work', () => {
    expect(matchesFilter('key', 'order.send')).toBe(false);
    expect(filterRows(rows, 'key').map((r) => r.action)).toEqual(['order_item.void', 'tab.discount', 'order_item.comp']);
  });
  it('all keeps everything', () => expect(filterRows(rows, 'all')).toHaveLength(4));
  it('one kind keeps only that kind', () => expect(filterRows(rows, 'comps').map((r) => r.action)).toEqual(['order_item.comp']));
  it('counts each filter', () => {
    const c = countByFilter(rows);
    expect(c.all).toBe(4);
    expect(c.key).toBe(3);
    expect(c.voids).toBe(1);
    expect(c.refunds).toBe(0);
  });
});

group('approverOf', () => {
  it('is empty when nobody else approved', () => expect(approverOf(row('x'))).toBeNull());
  it('is empty when the actor approved their own step', () => expect(approverOf(row('x', { authorized_by: 'a' }))).toBeNull());
  it('names a manager who approved by PIN', () => expect(approverOf(row('x', { authorized_by: 'm' }))).toBe('m'));
});

group('describe', () => {
  it('a void names the dish, count and amount', () =>
    expect(describe(row('order_item.void', { before: { name_en: 'Tea', qty: 2, line_total: 3000 } }), ctx)).toEqual({
      key: 'manage.activity.d.voidAmount',
      params: { qty: 2, dish: 'Tea', amount: '3000 IQD' },
    }));
  it('a comp names the dish and its value', () =>
    expect(describe(row('order_item.comp', { after: { name_en: 'Kunafa', qty: 1, value: 5000 } }), ctx)).toEqual({
      key: 'manage.activity.d.compAmount',
      params: { qty: 1, dish: 'Kunafa', amount: '5000 IQD' },
    }));
  it('a discount shows the amount', () =>
    expect(describe(row('tab.discount', { after: { amount: 2500 } }), ctx).params).toEqual({ amount: '2500 IQD' }));
  it('a price change shows old and new price', () =>
    expect(
      describe(row('menu_item.update', { before: { name_en: 'Tea', price: 1000 }, after: { name_en: 'Tea', price: 1500 } }), ctx),
    ).toEqual({ key: 'manage.activity.d.price', params: { dish: 'Tea', from: '1000 IQD', to: '1500 IQD' } }));
  it('an edit without a price change is a plain edit', () =>
    expect(describe(row('menu_item.update', { before: { name_en: 'Tea', price: 1000 }, after: { name_en: 'Tea', price: 1000 } }), ctx).key).toBe(
      'manage.activity.d.menuEdit',
    ));
  it('sold out and back in stock read differently', () => {
    expect(describe(row('menu_item.sold_out', { after: { sold_out: true, name_en: 'Tea' } }), ctx).key).toBe('manage.activity.d.soldOut');
    expect(describe(row('menu_item.sold_out', { after: { sold_out: false, name_en: 'Tea' } }), ctx).key).toBe('manage.activity.d.backInStock');
  });
  it('a role change names the person and both roles', () =>
    expect(describe(row('staff.set_role', { entity_id: 's1', before: { role: 'waiter' }, after: { role: 'cashier' } }), ctx)).toEqual({
      key: 'manage.activity.d.role',
      params: { name: 'Rana', from: 'auth.role.waiter', to: 'auth.role.cashier' },
    }));
  it('a cash movement names its kind', () =>
    expect(describe(row('cash_movement.paid_out', { after: { amount: 10000 } }), ctx)).toEqual({
      key: 'manage.activity.d.cash',
      params: { kind: 'till.cash.paid_out', amount: '10000 IQD' },
    }));
  it('an expense shows its amount', () =>
    expect(describe(row('expense.record', { after: { amount: 75000 } }), ctx)).toEqual({ key: 'manage.activity.d.expense', params: { amount: '75000 IQD' } }));
  it('an unknown action falls back to its name', () =>
    expect(describe(row('supplier.upsert'), ctx)).toEqual({ key: 'manage.activity.d.other', params: { action: 'supplier.upsert' } }));
});

group('date bounds', () => {
  const range = { from: '2026-12-10', to: '2026-12-11' };
  it('reads a day either side', () => expect(fetchBounds(range)).toEqual({ since: '2026-12-09T00:00:00Z', until: '2026-12-13T00:00:00Z' }));
  it('keeps rows by their Baghdad date', () => {
    expect(inBusinessRange('2026-12-09T21:30:00Z', range)).toBe(true); // 00:30 on the 10th in Baghdad
    expect(inBusinessRange('2026-12-09T20:30:00Z', range)).toBe(false); // 23:30 on the 9th
    expect(inBusinessRange('2026-12-11T20:59:00Z', range)).toBe(true);
    expect(inBusinessRange('2026-12-11T21:00:00Z', range)).toBe(false);
  });
});
