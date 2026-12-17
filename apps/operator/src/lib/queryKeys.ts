import type { QueryClient } from '@tanstack/react-query';

// Every React Query key lives here, so a realtime signal can invalidate by prefix.
// Pattern: QK.<name>(...args) returns a tuple whose first item is the area name
// ('floor', 'tab', 'till', 'manage', 'stock'). Each screen agent adds keys in its own block.
export const QK = {
  // --- floor ---
  floorAreas: () => ['floor', 'areas'] as const,
  floorStatus: () => ['floor', 'status'] as const,
  floorAway: () => ['floor', 'away'] as const,
  // --- tab ---
  tabFreeTables: () => ['tab', 'free-tables'] as const,
  tabLines: (tabId: string) => ['tab', tabId, 'lines'] as const,
  tabTotals: (tabId: string) => ['tab', tabId, 'totals'] as const,
  tabMenu: () => ['tab', 'menu'] as const,
  tabOpenTabs: () => ['tab', 'open-tabs'] as const,
  // --- till ---
  tillOpenTabs: () => ['till', 'openTabs'] as const,
  tillSettled: () => ['till', 'settled'] as const,
  tillBill: (tabId: string) => ['till', 'bill', tabId] as const,
  tillShiftStatus: (device: string) => ['till', 'shiftStatus', device] as const,
  tillOpenShifts: () => ['till', 'openShifts'] as const,
  tillCashMovements: (shiftId: string) => ['till', 'cashMovements', shiftId] as const,
  tillSettings: () => ['till', 'settings'] as const,
  // --- manage ---
  manage: (...parts: readonly (string | number)[]) => ['manage', ...parts] as const,
  // --- stock ---
  stock: (...parts: readonly (string | number)[]) => ['stock', ...parts] as const,
  // --- kitchen and bar tickets: under 'till' so a new ticket's realtime signal refetches them ---
  ticketStatus: () => ['till', 'ticketStatus'] as const,
  ticketsRecent: () => ['till', 'tickets'] as const,
  ticketPrinters: () => ['till', 'ticketPrinters'] as const,
  // --- guest (QR menu calls and orders) ---
  guestInbox: () => ['guest', 'inbox'] as const,
} as const;

/** Realtime topic area -> the query-key prefixes refetched when that topic signals. */
export const TOPIC_PREFIXES: Readonly<Record<string, readonly (readonly string[])[]>> = {
  tabs: [['floor'], ['tab'], ['till'], ['guest']],
  stock: [['stock']],
};

/**
 * After this device writes to a tab: the floor, the tab and the bill all show the same money,
 * so all of them refetch. Realtime is for other devices; a missed echo must not leave our own
 * screens on the old figures.
 */
export function refreshTabs(qc: QueryClient): void {
  for (const prefix of TOPIC_PREFIXES.tabs ?? []) void qc.invalidateQueries({ queryKey: [...prefix] });
}
