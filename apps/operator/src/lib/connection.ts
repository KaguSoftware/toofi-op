// The device's connection state, shared by the QueryClient (which reports each read's outcome),
// the auth provider and the offline banner. One store per app.
import { useSyncExternalStore } from 'react';
import { isTransportFailure } from '@rop/core';
import { initialConnection, isOffline, nextConnection, type ConnectionEvent, type ConnectionState } from './connectionLogic';

let state: ConnectionState = initialConnection(typeof navigator === 'undefined' ? true : navigator.onLine);
const listeners = new Set<() => void>();

export function reportConnection(event: ConnectionEvent): void {
  const next = nextConnection(state, event);
  if (next === state) return;
  state = next;
  for (const l of listeners) l();
}

/** Feed a request's outcome in: a transport failure marks the server unreachable; other errors say nothing. */
export function reportRequestError(error: unknown): void {
  if (isTransportFailure(error)) reportConnection({ type: 'transport-failure' });
}

export function reportRequestOk(): void {
  reportConnection({ type: 'request-ok' });
}

/** Follow the browser's online and offline events. Call once at start-up. */
export function watchBrowserConnection(win: Window): void {
  win.addEventListener('online', () => reportConnection({ type: 'browser', online: true }));
  win.addEventListener('offline', () => reportConnection({ type: 'browser', online: false }));
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** True while this device cannot reach the server. */
export function useOffline(): boolean {
  return useSyncExternalStore(subscribe, () => isOffline(state));
}

/** The browser has a network but the server did not answer (so asking again may bring it back). */
export function useBrowserOnline(): boolean {
  return useSyncExternalStore(subscribe, () => state.browserOnline);
}
