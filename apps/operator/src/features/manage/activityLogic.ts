// Pure logic for the activity log: which audit rows count as which kind, and a plain
// sentence for each one. The screen reads audit_log (managers and owners only).
import type { MessageKey } from '@rop/i18n';
import { addDays, businessDate, type DateRange } from './manageLogic';

export interface AuditRow {
  id: string;
  actor_id: string | null;
  authorized_by: string | null;
  action: string;
  entity: string;
  entity_id: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  reason: string | null;
  created_at: string;
}

export type ActivityKind =
  | 'voids'
  | 'comps'
  | 'discounts'
  | 'refunds'
  | 'cancels'
  | 'moves'
  | 'menu'
  | 'staff'
  | 'cash'
  | 'routine';

export type ActivityFilter = 'key' | Exclude<ActivityKind, 'routine'> | 'all';

/** The filter chips, in screen order. 'key' leaves out routine work like sending orders. */
export const ACTIVITY_FILTERS: readonly ActivityFilter[] = [
  'key',
  'voids',
  'comps',
  'discounts',
  'refunds',
  'cancels',
  'moves',
  'menu',
  'staff',
  'cash',
  'all',
];

const MENU_PREFIXES = ['menu_item.', 'menu_category.', 'menu.', 'modifier', 'tax_group.', 'recipe.'];
const CASH_PREFIXES = ['cash_movement.', 'till_shift.', 'drawer.', 'day.', 'expense.'];

export function kindOf(action: string): ActivityKind {
  switch (action) {
    case 'order_item.void':
      return 'voids';
    case 'order_item.comp':
      return 'comps';
    case 'tab.discount':
      return 'discounts';
    case 'payment.refund':
      return 'refunds';
    case 'tab.cancel':
      return 'cancels';
    case 'tab.transfer':
    case 'tab.merge':
      return 'moves';
  }
  if (MENU_PREFIXES.some((p) => action.startsWith(p))) return 'menu';
  if (action.startsWith('staff.') || action.startsWith('staff_hours.')) return 'staff';
  if (CASH_PREFIXES.some((p) => action.startsWith(p))) return 'cash';
  return 'routine';
}

export function matchesFilter(filter: ActivityFilter, action: string): boolean {
  if (filter === 'all') return true;
  const kind = kindOf(action);
  if (filter === 'key') return kind !== 'routine';
  return kind === filter;
}

export function filterRows(rows: readonly AuditRow[], filter: ActivityFilter): AuditRow[] {
  return rows.filter((r) => matchesFilter(filter, r.action));
}

/** How many rows fall under each filter, for the chip counts. */
export function countByFilter(rows: readonly AuditRow[]): Record<ActivityFilter, number> {
  const out = Object.fromEntries(ACTIVITY_FILTERS.map((f) => [f, 0])) as Record<ActivityFilter, number>;
  for (const r of rows) for (const f of ACTIVITY_FILTERS) if (matchesFilter(f, r.action)) out[f] += 1;
  return out;
}

/** Who gave the OK, when it was someone other than the person who did it. */
export function approverOf(row: AuditRow): string | null {
  return row.authorized_by && row.authorized_by !== row.actor_id ? row.authorized_by : null;
}

export interface DescribeContext {
  /** The dish name in the reader's language, from a snapshot that holds name_en and name_ar. */
  name: (en: unknown, ar: unknown) => string;
  money: (amount: number) => string;
  staffName: (id: string | null) => string;
  /** A role or cash kind label, already translated; falls back to the raw value. */
  label: (key: MessageKey) => string;
}

export interface Description {
  key: MessageKey;
  params: Record<string, string | number>;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

function dish(snap: Record<string, unknown> | null, ctx: DescribeContext): string {
  return snap ? ctx.name(snap.name_en, snap.name_ar) : '';
}

/** A sentence for one audit row. Unknown actions fall back to the raw action name. */
export function describe(row: AuditRow, ctx: DescribeContext): Description {
  const b = row.before;
  const a = row.after;
  switch (row.action) {
    case 'order_item.void': {
      const qty = num(b?.qty) ?? 1;
      const total = num(b?.line_total);
      return total === null
        ? { key: 'manage.activity.d.void', params: { qty, dish: dish(b, ctx) } }
        : { key: 'manage.activity.d.voidAmount', params: { qty, dish: dish(b, ctx), amount: ctx.money(total) } };
    }
    case 'order_item.comp': {
      const qty = num(a?.qty) ?? 1;
      const value = num(a?.value);
      return value === null
        ? { key: 'manage.activity.d.comp', params: { qty, dish: dish(a, ctx) } }
        : { key: 'manage.activity.d.compAmount', params: { qty, dish: dish(a, ctx), amount: ctx.money(value) } };
    }
    case 'tab.discount':
      return { key: 'manage.activity.d.discount', params: { amount: ctx.money(num(a?.amount) ?? 0) } };
    case 'payment.refund':
      return { key: 'manage.activity.d.refund', params: { amount: ctx.money(num(a?.amount) ?? 0) } };
    case 'tab.cancel':
      return { key: 'manage.activity.d.cancel', params: {} };
    case 'tab.transfer':
      return { key: 'manage.activity.d.transfer', params: {} };
    case 'tab.merge':
      return { key: 'manage.activity.d.merge', params: {} };
    case 'menu_item.update': {
      const from = num(b?.price);
      const to = num(a?.price);
      if (from !== null && to !== null && from !== to) {
        return { key: 'manage.activity.d.price', params: { dish: dish(a ?? b, ctx), from: ctx.money(from), to: ctx.money(to) } };
      }
      return { key: 'manage.activity.d.menuEdit', params: { dish: dish(a ?? b, ctx) } };
    }
    case 'menu_item.create':
      return { key: 'manage.activity.d.menuNew', params: { dish: dish(a, ctx) } };
    case 'menu_item.set_active':
      return {
        key: a?.is_active === false ? 'manage.activity.d.menuOff' : 'manage.activity.d.menuOn',
        params: { dish: dish(b, ctx) },
      };
    case 'menu_item.sold_out':
      return {
        key: a?.sold_out === true ? 'manage.activity.d.soldOut' : 'manage.activity.d.backInStock',
        params: { dish: dish(a, ctx) },
      };
    case 'staff.set_role':
      return {
        key: 'manage.activity.d.role',
        params: {
          name: ctx.staffName(row.entity_id),
          from: ctx.label(`auth.role.${str(b?.role)}` as MessageKey),
          to: ctx.label(`auth.role.${str(a?.role)}` as MessageKey),
        },
      };
    case 'staff.set_active':
      return {
        key: a?.is_active === false ? 'manage.activity.d.staffOff' : 'manage.activity.d.staffOn',
        params: { name: ctx.staffName(row.entity_id) },
      };
    case 'drawer.open':
      return { key: 'manage.activity.d.drawer', params: {} };
    case 'day.open':
      return { key: 'manage.activity.d.dayOpen', params: {} };
    case 'day.close':
      return { key: 'manage.activity.d.dayClose', params: {} };
    case 'till_shift.open':
      return { key: 'manage.activity.d.shiftOpen', params: {} };
    case 'till_shift.close':
      return { key: 'manage.activity.d.shiftClose', params: {} };
    case 'expense.record':
      return { key: 'manage.activity.d.expense', params: { amount: ctx.money(num(a?.amount) ?? 0) } };
    case 'expense.void':
      return { key: 'manage.activity.d.expenseVoid', params: { amount: ctx.money(num(b?.amount) ?? 0) } };
    case 'tab.bill_printed':
      return { key: 'manage.activity.d.billPrinted', params: { amount: ctx.money(num(a?.total) ?? 0) } };
  }
  if (row.action.startsWith('cash_movement.')) {
    const kind = row.action.slice('cash_movement.'.length);
    return {
      key: 'manage.activity.d.cash',
      params: { kind: ctx.label(`till.cash.${kind}` as MessageKey), amount: ctx.money(num(a?.amount) ?? 0) },
    };
  }
  return { key: 'manage.activity.d.other', params: { action: row.action } };
}

/** How many audit rows the screen reads at most for one range. */
export const ACTIVITY_LIMIT = 500;

/**
 * UTC bounds that surely cover a business-date range (venue zone), with a day of slack
 * on each side; rows are then kept by their business date with `inBusinessRange`.
 */
export function fetchBounds(range: DateRange): { since: string; until: string } {
  return { since: `${addDays(range.from, -1)}T00:00:00Z`, until: `${addDays(range.to, 2)}T00:00:00Z` };
}

export function inBusinessRange(createdAt: string, range: DateRange): boolean {
  const d = businessDate(new Date(createdAt));
  return d >= range.from && d <= range.to;
}
