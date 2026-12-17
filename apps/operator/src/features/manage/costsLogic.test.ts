import { describe, expect, it } from 'vitest';
import { activeTotal, formatMinutes, isExpenseCategory, noteNeeded, parseHours, profitLines, shiftCost, type Profit } from './costsLogic';

describe('parseHours', () => {
  it('reads whole and decimal hours', () => {
    expect(parseHours('7')).toBe(420);
    expect(parseHours('7.5')).toBe(450);
    expect(parseHours('7,5')).toBe(450);
    expect(parseHours(' 0.25 ')).toBe(15);
  });
  it('reads hours and minutes', () => {
    expect(parseHours('7:30')).toBe(450);
    expect(parseHours('0:45')).toBe(45);
    expect(parseHours('7:60')).toBeNull();
  });
  it('reads Arabic-Indic digits', () => {
    expect(parseHours('٧:٣٠')).toBe(450);
  });
  it('refuses nothing, more than a day and text', () => {
    expect(parseHours('0')).toBeNull();
    expect(parseHours('0:00')).toBeNull();
    expect(parseHours('24')).toBe(1440);
    expect(parseHours('24:01')).toBeNull();
    expect(parseHours('25')).toBeNull();
    expect(parseHours('')).toBeNull();
    expect(parseHours('seven')).toBeNull();
    expect(parseHours('-2')).toBeNull();
  });
});

describe('costs helpers', () => {
  it('formats minutes as h:mm', () => {
    expect(formatMinutes(450)).toBe('7:30');
    expect(formatMinutes(61)).toBe('1:01');
    expect(formatMinutes(1440)).toBe('24:00');
  });
  it('works out a shift the way the server does', () => {
    expect(shiftCost(450, 3000)).toBe(22500);
    expect(shiftCost(61, 4000)).toBe(4067);
  });
  it('leaves cancelled entries out of a total', () => {
    const rows = [
      { amount: 100, voided_at: null },
      { amount: 50, voided_at: '2026-12-01T10:00:00Z' },
      { amount: 25, voided_at: null },
    ];
    expect(activeTotal(rows, (r) => r.amount)).toBe(125);
  });
  it('asks for a note only for other', () => {
    expect(noteNeeded('other', '  ')).toBe(true);
    expect(noteNeeded('other', 'Plumber')).toBe(false);
    expect(noteNeeded('rent', '')).toBe(false);
  });
  it('knows the categories', () => {
    expect(isExpenseCategory('rent')).toBe(true);
    expect(isExpenseCategory('bribes')).toBe(false);
  });
});

describe('profitLines', () => {
  it('starts from sales, takes each cost off and adds up to the profit', () => {
    const p: Profit = {
      from: '2026-12-01',
      to: '2026-12-07',
      sales: 1_000_000,
      tax: 50_000,
      food_cost: 300_000,
      uncosted_sales: 0,
      comps: 0,
      stock_losses: 10_000,
      wages: 120_000,
      wage_minutes: 2400,
      expenses: { total: 200_000, by_category: [{ category: 'rent', amount: 200_000, count: 1 }] },
      profit: 320_000,
      margin_bps: 3368,
      paid_outs: 0,
    };
    const lines = profitLines(p);
    expect(lines.map((l) => l.key)).toEqual(['sales', 'tax', 'food_cost', 'stock_losses', 'wages', 'expenses']);
    expect(lines.reduce((s, l) => s + l.amount, 0)).toBe(p.profit);
  });
  it('shows dishes given on the house after food cost when there were some', () => {
    const p = { sales: 100_000, tax: 0, food_cost: 30_000, comps: 4_000, stock_losses: 0, wages: 0, expenses: { total: 0, by_category: [] }, profit: 66_000 } as unknown as Profit;
    const lines = profitLines(p);
    expect(lines.map((l) => l.key)).toEqual(['sales', 'tax', 'food_cost', 'comps', 'stock_losses', 'wages', 'expenses']);
    expect(lines.reduce((s, l) => s + l.amount, 0)).toBe(66_000);
  });
});
