import { describe, expect, it } from 'vitest';
import { STAFF_CACHE_KEY, clearCachedStaff, readCachedStaff, staffFromRow, writeCachedStaff } from './authLogic';

const row = { id: 'u1', full_name: 'Sara', role: 'waiter', venue_id: 'v1', is_active: true };

describe('staffFromRow', () => {
  it('accepts an active staff row', () => {
    expect(staffFromRow(row)).toEqual({ staff: { id: 'u1', fullName: 'Sara', role: 'waiter', venueId: 'v1' } });
  });
  it('flags a missing row', () => expect(staffFromRow(null)).toEqual({ problem: 'noStaff' }));
  it('flags an inactive row', () => expect(staffFromRow({ ...row, is_active: false })).toEqual({ problem: 'inactive' }));
  it('flags an unknown role', () => expect(staffFromRow({ ...row, role: 'chef' })).toEqual({ problem: 'noStaff' }));
});

describe('cached staff', () => {
  const store = () => {
    const m = new Map<string, string>();
    return {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      removeItem: (k: string) => void m.delete(k),
    };
  };
  const staff = { id: 'u1', fullName: 'Sara', role: 'waiter' as const, venueId: 'v1' };

  it('reads back what was written, for the same user only', () => {
    const s = store();
    writeCachedStaff(s, staff);
    expect(readCachedStaff(s)).toEqual(staff);
    expect(readCachedStaff(s, 'u1')).toEqual(staff);
    expect(readCachedStaff(s, 'u2')).toBeNull();
  });
  it('is gone after clearing', () => {
    const s = store();
    writeCachedStaff(s, staff);
    clearCachedStaff(s);
    expect(readCachedStaff(s)).toBeNull();
  });
  it('rejects broken or tampered entries', () => {
    const s = store();
    s.setItem(STAFF_CACHE_KEY, '{not json');
    expect(readCachedStaff(s)).toBeNull();
    s.setItem(STAFF_CACHE_KEY, JSON.stringify({ ...staff, role: 'superuser' }));
    expect(readCachedStaff(s)).toBeNull();
    s.setItem(STAFF_CACHE_KEY, JSON.stringify({ ...staff, venueId: 3 }));
    expect(readCachedStaff(s)).toBeNull();
  });
});
