// Pure logic for the owner's costs: expenses, staff hours and wages, and the profit report.
// Amounts are whole IQD; hours are kept as minutes, as the server keeps them.
import { asciiDigits } from '@rop/i18n';

export const EXPENSE_CATEGORIES = ['rent', 'utilities', 'salaries', 'supplies', 'maintenance', 'marketing', 'fees', 'other'] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];

export const isExpenseCategory = (v: string): v is ExpenseCategory => (EXPENSE_CATEGORIES as readonly string[]).includes(v);

export const COSTS_TABS = ['expenses', 'hours', 'wages'] as const;
export type CostsTab = (typeof COSTS_TABS)[number];

/** One day's hours are at most a full day, as the server checks. */
export const MAX_MINUTES = 1440;

export interface ExpenseRow {
  id: string;
  spent_on: string;
  category: ExpenseCategory;
  amount: number;
  note: string;
  recorded_by_name: string | null;
  created_at: string;
  voided_at: string | null;
  void_reason: string | null;
}

export interface HoursRow {
  id: string;
  staff_id: string;
  full_name: string;
  work_date: string;
  minutes: number;
  hourly_wage: number;
  cost: number;
  note: string;
  created_at: string;
  voided_at: string | null;
  void_reason: string | null;
}

export interface WageRow {
  staff_id: string;
  full_name: string;
  role: string;
  is_active: boolean;
  hourly_wage: number | null;
  set_at: string | null;
}

/** app.cost_entries: what was recorded in a range, and everyone's current wage. */
export interface CostEntries {
  from: string;
  to: string;
  expenses: ExpenseRow[];
  hours: HoursRow[];
  wages: WageRow[];
}

/** app.analytics_profit. */
export interface Profit {
  from: string;
  to: string;
  sales: number;
  tax: number;
  food_cost: number;
  uncosted_sales: number;
  /** Food cost of dishes given on the house: off the bill, but the stock was used. */
  comps: number;
  stock_losses: number;
  wages: number;
  wage_minutes: number;
  expenses: { total: number; by_category: { category: ExpenseCategory; amount: number; count: number }[] };
  profit: number;
  margin_bps: number | null;
  paid_outs: number;
}

/**
 * Hours typed by the owner, as minutes. Takes "7", "7.5" (or "7,5") and "7:30",
 * in Western or Arabic-Indic digits. Null when it is not a time from 1 minute to 24 hours.
 */
export function parseHours(text: string): number | null {
  const s = asciiDigits(text).trim().replace(',', '.');
  let minutes: number;
  const clock = /^(\d{1,2}):(\d{2})$/.exec(s);
  if (clock) {
    const m = Number(clock[2]);
    if (m >= 60) return null;
    minutes = Number(clock[1]) * 60 + m;
  } else if (/^\d{1,2}(\.\d{1,2})?$/.test(s)) {
    minutes = Math.round(Number(s) * 60);
  } else {
    return null;
  }
  return minutes >= 1 && minutes <= MAX_MINUTES ? minutes : null;
}

/** Minutes as "7:30". */
export function formatMinutes(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${h}:${String(m).padStart(2, '0')}`;
}

/** What a shift costs, the way app.record_staff_hours works it out. */
export const shiftCost = (minutes: number, hourlyWage: number): number => Math.round((minutes * hourlyWage) / 60);

/** The total of entries that were not cancelled. */
export function activeTotal<T extends { voided_at: string | null }>(rows: readonly T[], amount: (r: T) => number): number {
  return rows.reduce((sum, r) => (r.voided_at === null ? sum + amount(r) : sum), 0);
}

/** A note is needed when the category alone does not say what the money was for. */
export const noteNeeded = (category: string, note: string): boolean => category === 'other' && note.trim() === '';

export type ProfitLineKey = 'sales' | 'tax' | 'food_cost' | 'comps' | 'stock_losses' | 'wages' | 'expenses';

/** The profit report's lines, top to bottom: sales first, then each cost taken off it. On-the-house shows only when there was some. */
export function profitLines(p: Profit): { key: ProfitLineKey; amount: number }[] {
  const lines: { key: ProfitLineKey; amount: number }[] = [
    { key: 'sales', amount: p.sales },
    { key: 'tax', amount: -p.tax },
    { key: 'food_cost', amount: -p.food_cost },
    { key: 'comps', amount: -p.comps },
    { key: 'stock_losses', amount: -p.stock_losses },
    { key: 'wages', amount: -p.wages },
    { key: 'expenses', amount: -p.expenses.total },
  ];
  return lines.filter((l) => l.key !== 'comps' || l.amount !== 0);
}
