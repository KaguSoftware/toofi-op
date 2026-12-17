// Pure: kitchen and bar tickets. The ticket page the till prints, and the printer
// warning shown on every screen. The server decides which lines go to which station
// (app.make_order_tickets) and which till prints them (app.claim_kitchen_tickets).
import { countPhrase, formatTime, makeT, type Locale, type MessageKey, type TParams } from '@rop/i18n';
import { printLogoSvg } from '../../lib/printLogo';
import { RECEIPT_CSP } from '../till/receiptLogic';

export type Station = 'kitchen' | 'bar';
export const STATIONS: readonly Station[] = ['kitchen', 'bar'];

export interface TicketModifier {
  name_en: string;
  name_ar: string;
}

export interface TicketLine {
  qty: number;
  name_en: string;
  name_ar: string;
  note: string | null;
  modifiers: TicketModifier[];
}

export type OrderKind = 'dine_in' | 'takeaway' | 'delivery';

/** Where the food goes: the table, or the takeaway or delivery number. */
export function ticketWhere(
  t: { table_label: string | null; order_kind: OrderKind; ticket_no: number | null },
  tr: (key: MessageKey, params?: TParams) => string,
): string {
  if (t.order_kind !== 'dine_in') return tr(`tickets.paper.${t.order_kind}`, { no: t.ticket_no ?? '' });
  return t.table_label ? tr('tickets.paper.table', { label: t.table_label }) : tr('tickets.paper.noTable');
}

/** One ticket as app.claim_kitchen_tickets returns it. */
export interface ClaimedTicket {
  id: string;
  station: Station;
  table_label: string | null;
  order_kind: OrderKind;
  ticket_no: number | null;
  customer_name: string | null;
  placed_by: string;
  placed_at: string;
  lines: TicketLine[];
  reprints: number;
  printer: { host: string; port: number };
}

/** One station as app.ticket_print_status returns it. */
export interface StationStatus {
  station: Station;
  printer_set: boolean;
  waiting: number;
  /** Tickets waiting over a minute. */
  stuck: number;
  oldest_at: string | null;
  last_error: string | null;
}

const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const STYLE = `@page{size:80mm auto;margin:0}
body{width:72mm;margin:0 auto;padding:3mm 0 6mm;font:15px/1.3 system-ui,sans-serif;color:#000}
.logo{display:block;margin:0 auto 1mm;width:auto}
h1{font-size:26px;text-align:center;margin:0;letter-spacing:.04em}
.re{text-align:center;font-weight:bold;font-size:17px;border:2px solid #000;margin:1mm 0}
.tbl{font-size:24px;font-weight:bold;text-align:center;margin:1mm 0}
.who{font-size:18px;font-weight:bold;text-align:center;margin:0 0 1mm}
.meta{display:flex;justify-content:space-between;font-size:14px}
hr{border:0;border-top:2px dashed #000;margin:2mm 0}
ul{list-style:none;margin:0;padding:0}
li{display:flex;gap:2mm;padding:1mm 0}
.q{font-size:22px;font-weight:bold;min-width:9mm}
.n{font-size:20px;font-weight:bold}
.o{font-size:13px}
.m{font-size:16px}
.note{font-size:16px;font-weight:bold;background:#000;color:#fff;padding:0 1mm;margin-top:1mm}
.count{text-align:center;font-size:14px}`;

/** The ticket as a self-contained 80 mm page: big table and quantities, names in both languages. */
export function buildTicketHtml(t: ClaimedTicket, locale: Locale): string {
  const tr = makeT(locale);
  const other: Locale = locale === 'ar' ? 'en' : 'ar';
  const name = (x: { name_en: string; name_ar: string }, l: Locale) => (l === 'ar' ? x.name_ar : x.name_en);
  const items = t.lines.reduce((n, l) => n + l.qty, 0);

  const lines = t.lines
    .map((l) => {
      const main = name(l, locale);
      const alt = name(l, other);
      const mods = l.modifiers.map((m) => `<div class="m">+ ${esc(name(m, locale))}</div>`).join('');
      const note = l.note ? `<div class="note">${esc(tr('tickets.paper.note'))}: ${esc(l.note)}</div>` : '';
      return `<li><span class="q">${l.qty}×</span><div><div class="n">${esc(main)}</div>${
        alt && alt !== main ? `<div class="o" dir="${other === 'ar' ? 'rtl' : 'ltr'}">${esc(alt)}</div>` : ''
      }${mods}${note}</div></li>`;
    })
    .join('');

  return `<!doctype html>
<html lang="${locale}" dir="${locale === 'ar' ? 'rtl' : 'ltr'}">
<head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${RECEIPT_CSP}"><title>${esc(tr(`tickets.station.${t.station}`))}</title><style>${STYLE}</style></head>
<body>
${printLogoSvg(locale, 10)}
<h1>${esc(tr(`tickets.paper.title.${t.station}`))}</h1>
${t.reprints > 0 ? `<p class="re">${esc(tr('tickets.paper.reprint'))}</p>` : ''}
<p class="tbl">${esc(ticketWhere(t, tr))}</p>
${t.order_kind !== 'dine_in' && t.customer_name ? `<p class="who">${esc(t.customer_name)}</p>` : ''}
<p class="meta"><span>${esc(formatTime(new Date(t.placed_at), locale))}</span><span>${esc(t.placed_by)}</span></p>
<hr>
<ul>${lines}</ul>
<hr>
<p class="count">${esc(countPhrase('tickets.paper.items', items, locale))}</p>
</body>
</html>`;
}

export type PrinterWarning =
  /** A printer is set, but its tickets have waited over a minute. */
  | { kind: 'stuck'; station: Station; count: number; error: string | null }
  /** Tickets wait for a station that has no printer while the other station has one. */
  | { kind: 'noPrinter'; station: Station; count: number };

/**
 * What the warning bar shows. A restaurant that has set no printer at all gets no
 * warning: it does not print tickets yet.
 */
export function printerWarnings(statuses: readonly StationStatus[] | undefined): PrinterWarning[] {
  if (!statuses) return [];
  const anySet = statuses.some((s) => s.printer_set);
  if (!anySet) return [];
  const out: PrinterWarning[] = [];
  for (const station of STATIONS) {
    const s = statuses.find((x) => x.station === station);
    if (!s) continue;
    if (s.printer_set && s.stuck > 0) out.push({ kind: 'stuck', station, count: s.stuck, error: s.last_error });
    else if (!s.printer_set && s.waiting > 0) out.push({ kind: 'noPrinter', station, count: s.waiting });
  }
  return out;
}

/** A printer address as the server accepts it: four numbers on the restaurant network. */
export function isPrinterHost(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host.trim());
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  if (m.slice(1).some((p) => Number(p) > 255)) return false;
  return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

/** Port text to a number, or null when it is not 1 to 65535. Blank means 9100. */
export function parsePort(text: string): number | null {
  const t = text.trim();
  if (t === '') return 9100;
  if (!/^\d+$/.test(t)) return null;
  const n = Number(t);
  return n >= 1 && n <= 65535 ? n : null;
}

/** The status a recent ticket shows in the list. */
export type TicketState = 'printed' | 'waiting' | 'failed';

export function ticketState(t: { printed_at: string | null; last_error: string | null }): TicketState {
  if (t.printed_at) return 'printed';
  return t.last_error ? 'failed' : 'waiting';
}
