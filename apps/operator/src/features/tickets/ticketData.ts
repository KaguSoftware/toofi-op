// Kitchen and bar ticket reads and writes. All writes are app.* functions.
import { appRpc } from '../../lib/appRpc';
import { selectRows } from '../manage/shared';
import type { ClaimedTicket, OrderKind, Station, StationStatus, TicketLine } from './ticketLogic';

/** The warning bar re-reads this often; a missed realtime signal is caught here too. */
export const STATUS_REFETCH_MS = 15_000;
/** A printing till asks for new tickets this often, and at once on a realtime signal. */
export const CLAIM_INTERVAL_MS = 4_000;

export function claimTickets(device: string): Promise<ClaimedTicket[]> {
  return appRpc<ClaimedTicket[]>('claim_kitchen_tickets', { p_device: device });
}

export function finishTicket(id: string, device: string, error: string | null): Promise<{ ok: boolean }> {
  return appRpc('finish_kitchen_ticket', { p_ticket_id: id, p_device: device, p_error: error });
}

export function fetchTicketStatus(): Promise<StationStatus[]> {
  return appRpc<StationStatus[]>('ticket_print_status');
}

export interface PrinterRow {
  station: Station;
  host: string;
  port: number;
}

export function fetchPrinters(): Promise<PrinterRow[]> {
  return selectRows<PrinterRow>('ticket_printers', 'station, host, port');
}

export function setPrinter(station: Station, host: string, port: number): Promise<unknown> {
  return appRpc('set_ticket_printer', { p_station: station, p_host: host, p_port: port });
}

export interface RecentTicket {
  id: string;
  station: Station;
  table_label: string | null;
  order_kind: OrderKind;
  ticket_no: number | null;
  placed_by: string;
  created_at: string;
  lines: TicketLine[];
  printed_at: string | null;
  last_error: string | null;
  reprints: number;
}

export function fetchRecentTickets(): Promise<RecentTicket[]> {
  return selectRows<RecentTicket>(
    'kitchen_tickets',
    'id, station, table_label, order_kind, ticket_no, placed_by, created_at, lines, printed_at, last_error, reprints',
    { order: 'created_at', desc: true, limit: 40 },
  );
}

export function reprintTicket(id: string): Promise<unknown> {
  return appRpc('reprint_kitchen_ticket', { p_ticket_id: id });
}

export function setCategoryStation(categoryId: string, station: Station): Promise<unknown> {
  return appRpc('set_menu_category_station', { p_category_id: categoryId, p_station: station });
}
