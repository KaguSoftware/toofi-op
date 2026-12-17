// Is this device able to reach the server? Pure state for the offline banner.
// Two signals: the browser's own online/offline flag (no network at all), and the last request's
// outcome (the Wi-Fi is up but the internet behind it is not, which the browser cannot see).

export interface ConnectionState {
  /** navigator.onLine and its online/offline events. */
  browserOnline: boolean;
  /** False after a request failed in transport, true again after any request succeeds. */
  serverReachable: boolean;
}

export type ConnectionEvent =
  | { type: 'browser'; online: boolean }
  | { type: 'request-ok' }
  | { type: 'transport-failure' };

/** While offline with the browser online, the active reads are asked again this often to notice the way back. */
export const RECHECK_MS = 15_000;

export function initialConnection(browserOnline: boolean): ConnectionState {
  return { browserOnline, serverReachable: true };
}

export function nextConnection(state: ConnectionState, event: ConnectionEvent): ConnectionState {
  switch (event.type) {
    case 'browser':
      // Back on the network: assume the server is reachable until a request says otherwise.
      if (event.online === state.browserOnline) return state;
      return { browserOnline: event.online, serverReachable: event.online ? true : state.serverReachable };
    case 'request-ok':
      return state.serverReachable && state.browserOnline ? state : { browserOnline: true, serverReachable: true };
    case 'transport-failure':
      return state.serverReachable ? { ...state, serverReachable: false } : state;
  }
}

export function isOffline(state: ConnectionState): boolean {
  return !state.browserOnline || !state.serverReachable;
}

/** Query areas whose last copy the offline banner dates (the ones kept on the device). */
const SHOWN_AREAS: ReadonlySet<unknown> = new Set(['floor', 'tab']);

/** When the floor and menu on screen were last loaded: the newest successful read of the kept areas. */
export function lastLoadedAt(
  queries: readonly { queryKey: readonly unknown[]; state: { status: string; dataUpdatedAt: number } }[],
): number | null {
  let newest = 0;
  for (const q of queries) {
    if (q.state.status !== 'success' || !SHOWN_AREAS.has(q.queryKey[0])) continue;
    if (q.state.dataUpdatedAt > newest) newest = q.state.dataUpdatedAt;
  }
  return newest > 0 ? newest : null;
}
