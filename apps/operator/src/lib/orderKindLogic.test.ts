import { describe, expect, it } from 'vitest';
import { makeT } from '@rop/i18n';
import {
  awayArgs,
  emptyAwayForm,
  matchesSearch,
  namingOf,
  parseKind,
  tabTitle,
  validateAwayForm,
} from './orderKindLogic';

const en = makeT('en');

describe('parseKind', () => {
  it('reads takeaway and delivery, and anything else as dine-in', () => {
    expect(parseKind('takeaway')).toBe('takeaway');
    expect(parseKind('delivery')).toBe('delivery');
    expect(parseKind('dine_in')).toBe('dine_in');
    expect(parseKind(undefined)).toBe('dine_in');
  });
});

describe('tabTitle', () => {
  it('names a dine-in tab by its table', () => {
    expect(tabTitle({ kind: 'dine_in', tableLabel: 'T4', ticketNo: null, customerName: null }, en)).toBe('Table T4');
    expect(tabTitle({ kind: 'dine_in', tableLabel: null, ticketNo: null, customerName: null }, en)).toBe('No table');
  });
  it('names takeaway and delivery by ticket number and customer', () => {
    expect(tabTitle({ kind: 'takeaway', tableLabel: null, ticketNo: 7, customerName: 'Ali' }, en)).toBe(
      'Takeaway 7 · Ali',
    );
    expect(tabTitle({ kind: 'delivery', tableLabel: null, ticketNo: 8, customerName: null }, en)).toBe('Delivery 8');
  });
  it('has Arabic names', () => {
    expect(tabTitle({ kind: 'delivery', tableLabel: null, ticketNo: 8, customerName: null }, makeT('ar'))).toContain('8');
  });
});

describe('namingOf', () => {
  it('reads the snake_case row and drops a blank name', () => {
    expect(namingOf({ kind: 'takeaway', ticket_no: 3, customer_name: ' ' }, null)).toEqual({
      kind: 'takeaway',
      tableLabel: null,
      ticketNo: 3,
      customerName: null,
    });
  });
});

describe('matchesSearch', () => {
  it('matches the table label, the ticket number or the customer name', () => {
    expect(matchesSearch({ tableLabel: 'Patio 12' }, 'patio')).toBe(true);
    expect(matchesSearch({ ticketNo: 17, customerName: 'Sara' }, '١٧')).toBe(true);
    expect(matchesSearch({ ticketNo: 17, customerName: 'Sara' }, 'sar')).toBe(true);
    expect(matchesSearch({ ticketNo: 17, customerName: 'Sara' }, 'ali')).toBe(false);
    expect(matchesSearch({}, ' ')).toBe(true);
  });
});

describe('validateAwayForm', () => {
  it('lets a takeaway go with nothing filled in', () => {
    expect(validateAwayForm('takeaway', emptyAwayForm())).toEqual({});
  });
  it('needs a phone and an address for a delivery', () => {
    expect(validateAwayForm('delivery', emptyAwayForm())).toEqual({ phone: 'required', address: 'required' });
    expect(validateAwayForm('delivery', { name: '', phone: '0770', address: 'Karrada' })).toEqual({});
  });
  it('flags text over the server limits', () => {
    expect(validateAwayForm('takeaway', { name: 'x'.repeat(81), phone: '', address: '' })).toEqual({ name: 'tooLong' });
  });
});

describe('awayArgs', () => {
  it('trims, sends blanks as null and no address for a takeaway', () => {
    expect(awayArgs('takeaway', { name: ' Ali ', phone: '', address: 'x' })).toEqual({
      p_kind: 'takeaway',
      p_customer_name: 'Ali',
      p_customer_phone: null,
      p_delivery_address: null,
    });
    expect(awayArgs('delivery', { name: '', phone: '0770', address: ' Karrada ' })).toMatchObject({
      p_customer_phone: '0770',
      p_delivery_address: 'Karrada',
    });
  });
});
