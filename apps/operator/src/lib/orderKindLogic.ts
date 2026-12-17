// Takeaway and delivery orders: how a tab is named on every screen, and the form that opens one.
// A dine-in tab is named by its table; a takeaway or delivery tab by its ticket number and,
// when given, the customer's name.
import { asciiDigits, type MessageKey, type TParams } from '@rop/i18n';

export type OrderKind = 'dine_in' | 'takeaway' | 'delivery';
export type AwayKind = Exclude<OrderKind, 'dine_in'>;

type Tr = (key: MessageKey, params?: TParams) => string;

/** What a tab is called by: its table, or its ticket number and customer. */
export interface TabNaming {
  kind: OrderKind;
  tableLabel: string | null;
  ticketNo: number | null;
  customerName: string | null;
}

/** A kind read from the server; anything unknown is treated as dine-in, the old default. */
export const parseKind = (v: unknown): OrderKind => (v === 'takeaway' || v === 'delivery' ? v : 'dine_in');

export const isAway = (kind: OrderKind): kind is AwayKind => kind !== 'dine_in';

/** A row of v_open_tabs or tabs (snake_case) to its naming. */
export function namingOf(r: Record<string, unknown>, tableLabel: string | null): TabNaming {
  const ticket = typeof r.ticket_no === 'number' ? r.ticket_no : null;
  const name = typeof r.customer_name === 'string' && r.customer_name.trim() !== '' ? r.customer_name : null;
  return { kind: parseKind(r.kind), tableLabel, ticketNo: ticket, customerName: name };
}

/** "Table 4", "Takeaway 7 · Ali", "Delivery 8", or "No table" for an old dine-in tab without one. */
export function tabTitle(t: TabNaming, tr: Tr): string {
  if (isAway(t.kind)) {
    const base = tr(t.kind === 'takeaway' ? 'orderKind.takeawayNo' : 'orderKind.deliveryNo', { no: t.ticketNo ?? '' });
    return t.customerName ? `${base} · ${t.customerName}` : base;
  }
  return t.tableLabel ? tr('tab.table', { label: t.tableLabel }) : tr('tab.noTable');
}

/** Search text matched by the bills list: table label, ticket number and customer name. */
export function matchesSearch(t: Partial<TabNaming>, search: string): boolean {
  const q = asciiDigits(search).trim().toLowerCase();
  if (q === '') return true;
  const hay = [t.tableLabel, t.ticketNo == null ? null : String(t.ticketNo), t.customerName]
    .filter((s): s is string => !!s)
    .map((s) => asciiDigits(s).toLowerCase());
  return hay.some((s) => s.includes(q));
}

export interface AwayForm {
  name: string;
  phone: string;
  address: string;
}

export const emptyAwayForm = (): AwayForm => ({ name: '', phone: '', address: '' });

export type AwayFormErrors = Partial<Record<keyof AwayForm, 'required' | 'tooLong'>>;

const LIMITS: Record<keyof AwayForm, number> = { name: 80, phone: 30, address: 300 };

/** What is missing or too long; empty when the form can be sent. Mirrors open_takeaway_tab. */
export function validateAwayForm(kind: AwayKind, f: AwayForm): AwayFormErrors {
  const out: AwayFormErrors = {};
  for (const k of Object.keys(LIMITS) as (keyof AwayForm)[]) {
    if (f[k].trim().length > LIMITS[k]) out[k] = 'tooLong';
  }
  if (kind === 'delivery') {
    if (f.phone.trim() === '') out.phone = 'required';
    if (f.address.trim() === '') out.address = 'required';
  }
  return out;
}

const orNull = (s: string): string | null => (s.trim() === '' ? null : s.trim());

/** The open_takeaway_tab arguments, without the idempotency key. A takeaway sends no address. */
export function awayArgs(kind: AwayKind, f: AwayForm) {
  return {
    p_kind: kind,
    p_customer_name: orNull(f.name),
    p_customer_phone: orNull(f.phone),
    p_delivery_address: kind === 'delivery' ? orNull(f.address) : null,
  };
}
