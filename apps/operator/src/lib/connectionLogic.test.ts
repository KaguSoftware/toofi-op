import { describe, expect, it } from 'vitest';
import { initialConnection, isOffline, lastLoadedAt, nextConnection } from './connectionLogic';

describe('nextConnection', () => {
  it('starts online when the browser says so', () => {
    expect(isOffline(initialConnection(true))).toBe(false);
    expect(isOffline(initialConnection(false))).toBe(true);
  });

  it('goes offline when the browser loses the network, and back when it returns', () => {
    const off = nextConnection(initialConnection(true), { type: 'browser', online: false });
    expect(isOffline(off)).toBe(true);
    expect(isOffline(nextConnection(off, { type: 'browser', online: true }))).toBe(false);
  });

  it('goes offline when a request fails in transport while the browser still has a network', () => {
    const s = nextConnection(initialConnection(true), { type: 'transport-failure' });
    expect(s.browserOnline).toBe(true);
    expect(isOffline(s)).toBe(true);
  });

  it('comes back after any request succeeds', () => {
    const s = nextConnection(initialConnection(true), { type: 'transport-failure' });
    expect(isOffline(nextConnection(s, { type: 'request-ok' }))).toBe(false);
  });

  it('keeps the same object when nothing changes, so subscribers do not re-render', () => {
    const s = initialConnection(true);
    expect(nextConnection(s, { type: 'request-ok' })).toBe(s);
    expect(nextConnection(s, { type: 'browser', online: true })).toBe(s);
    const down = nextConnection(s, { type: 'transport-failure' });
    expect(nextConnection(down, { type: 'transport-failure' })).toBe(down);
  });
});

describe('lastLoadedAt', () => {
  const q = (key: string, status: string, at: number) => ({ queryKey: [key, 'x'], state: { status, dataUpdatedAt: at } });

  it('is the newest successful floor or tab read', () => {
    expect(lastLoadedAt([q('floor', 'success', 100), q('tab', 'success', 300), q('floor', 'success', 200)])).toBe(300);
  });

  it('ignores other areas and failed or empty reads', () => {
    expect(lastLoadedAt([q('manage', 'success', 900), q('floor', 'error', 800), q('tab', 'pending', 0)])).toBeNull();
  });
});
