import { describe, expect, it } from 'vitest';
import {
  buildTicketHtml,
  isPrinterHost,
  parsePort,
  printerWarnings,
  ticketState,
  type ClaimedTicket,
  type StationStatus,
} from './ticketLogic';
import { BRAND_MARK, BRAND_WORDMARK } from '../../lib/brandShapes';

const ticket: ClaimedTicket = {
  id: 't1',
  station: 'kitchen',
  table_label: 'T5',
  order_kind: 'dine_in',
  ticket_no: null,
  customer_name: null,
  placed_by: 'Sara <Ali>',
  placed_at: '2026-12-17T17:30:00Z',
  reprints: 0,
  printer: { host: '192.168.1.30', port: 9100 },
  lines: [
    { qty: 2, name_en: 'Hummus', name_ar: 'حمص', note: 'no garlic', modifiers: [] },
    {
      qty: 1,
      name_en: 'Lamb Kebab',
      name_ar: 'كباب لحم',
      note: null,
      modifiers: [{ name_en: 'Well done', name_ar: 'مستوي جيدًا' }],
    },
  ],
};

const st = (s: Partial<StationStatus> & { station: StationStatus['station'] }): StationStatus => ({
  printer_set: true,
  waiting: 0,
  stuck: 0,
  oldest_at: null,
  last_error: null,
  ...s,
});

describe('buildTicketHtml', () => {
  it('prints the station, table, time, waiter, lines, modifiers and notes', () => {
    const html = buildTicketHtml(ticket, 'en');
    expect(html).toContain('KITCHEN');
    expect(html).toContain('Table T5');
    expect(html).toContain('8:30'); // Asia/Baghdad
    expect(html).toContain('Sara &lt;Ali&gt;'); // escaped
    expect(html).toContain('2×');
    expect(html).toContain('Hummus');
    expect(html).toContain('حمص'); // the other language, small
    expect(html).toContain('+ Well done');
    expect(html).toContain('no garlic');
    expect(html).toMatch(/3\u2069? items/);
    expect(html).not.toContain('REPRINT');
    expect(html).toContain(`viewBox="${BRAND_WORDMARK.viewBox}"`);
    expect(html).toContain("default-src 'none'");
  });

  it('is right to left in Arabic with the Arabic logo and marks a reprint', () => {
    const html = buildTicketHtml({ ...ticket, station: 'bar', reprints: 1, table_label: null }, 'ar');
    expect(html).toContain('dir="rtl"');
    expect(html).toContain('البار');
    expect(html).toContain('إعادة طباعة');
    expect(html).toContain('بدون طاولة');
    expect(html).toContain('+ مستوي جيدًا');
    expect(html).toContain(`viewBox="${BRAND_MARK.viewBox}"`);
  });
});

describe('printerWarnings', () => {
  it('says nothing when no printer is set at all', () => {
    expect(printerWarnings([st({ station: 'kitchen', printer_set: false, waiting: 4 }), st({ station: 'bar', printer_set: false, waiting: 2 })])).toEqual([]);
    expect(printerWarnings(undefined)).toEqual([]);
  });

  it('warns about a printer whose tickets waited over a minute, with its last error', () => {
    expect(printerWarnings([st({ station: 'kitchen', waiting: 3, stuck: 2, last_error: 'timed out' }), st({ station: 'bar' })])).toEqual([
      { kind: 'stuck', station: 'kitchen', count: 2, error: 'timed out' },
    ]);
  });

  it('does not warn while tickets are only seconds old', () => {
    expect(printerWarnings([st({ station: 'kitchen', waiting: 3 }), st({ station: 'bar' })])).toEqual([]);
  });

  it('warns when a station has tickets but no printer while the other has one', () => {
    expect(printerWarnings([st({ station: 'kitchen' }), st({ station: 'bar', printer_set: false, waiting: 1 })])).toEqual([
      { kind: 'noPrinter', station: 'bar', count: 1 },
    ]);
  });
});

describe('printer address', () => {
  it('accepts restaurant-network addresses only', () => {
    for (const ok of ['192.168.1.30', '10.0.0.5', '172.16.4.9', '172.31.255.1', ' 192.168.0.2 ']) expect(isPrinterHost(ok)).toBe(true);
    for (const bad of ['8.8.8.8', '172.32.0.1', '192.168.1.300', 'printer.local', '', '192.168.1']) expect(isPrinterHost(bad)).toBe(false);
  });

  it('reads the port, with 9100 for blank', () => {
    expect(parsePort('')).toBe(9100);
    expect(parsePort('9100')).toBe(9100);
    expect(parsePort('0')).toBeNull();
    expect(parsePort('70000')).toBeNull();
    expect(parsePort('91a')).toBeNull();
  });
});

describe('ticketState', () => {
  it('is printed, failed or waiting', () => {
    expect(ticketState({ printed_at: 'x', last_error: 'e' })).toBe('printed');
    expect(ticketState({ printed_at: null, last_error: 'e' })).toBe('failed');
    expect(ticketState({ printed_at: null, last_error: null })).toBe('waiting');
  });
});

describe('takeaway and delivery tickets', () => {
  it('prints the order number and the customer name in place of a table', () => {
    const html = buildTicketHtml(
      { ...ticket, table_label: null, order_kind: 'delivery', ticket_no: 7, customer_name: 'Omar & Co' },
      'en',
    );
    expect(html).toContain('Delivery 7');
    expect(html).toContain('Omar &amp; Co');
    expect(html).not.toContain('No table');
  });

  it('says takeaway in Arabic', () => {
    const html = buildTicketHtml({ ...ticket, table_label: null, order_kind: 'takeaway', ticket_no: 3 }, 'ar');
    expect(html).toContain('سفري 3');
  });
});
