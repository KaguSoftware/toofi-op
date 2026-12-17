import { isStaffRole, type StaffRole } from '@rop/core';

export interface StaffInfo {
  id: string;
  fullName: string;
  role: StaffRole;
  venueId: string;
}

export type StaffProblem = 'noStaff' | 'inactive';

interface StaffRow {
  id: string;
  full_name: string;
  role: string;
  venue_id: string;
  is_active: boolean;
}

/** A missing or inactive staff row (or an unknown role) means the person must be signed out. */
export function staffFromRow(row: StaffRow | null): { staff: StaffInfo } | { problem: StaffProblem } {
  if (!row || !isStaffRole(row.role)) return { problem: 'noStaff' };
  if (!row.is_active) return { problem: 'inactive' };
  return { staff: { id: row.id, fullName: row.full_name, role: row.role, venueId: row.venue_id } };
}

/** The last signed-in person's staff row, kept so a till that starts without internet still knows who is signed in. */
export const STAFF_CACHE_KEY = 'rop.staff';

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function writeCachedStaff(store: Store, staff: StaffInfo): void {
  store.setItem(STAFF_CACHE_KEY, JSON.stringify(staff));
}

export function clearCachedStaff(store: Store): void {
  store.removeItem(STAFF_CACHE_KEY);
}

/** The kept staff row, only if it is well formed (and, when given, belongs to this user). */
export function readCachedStaff(store: Store, userId?: string): StaffInfo | null {
  let raw: unknown;
  try {
    raw = JSON.parse(store.getItem(STAFF_CACHE_KEY) ?? 'null');
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const { id, fullName, role, venueId } = o;
  if (typeof id !== 'string' || typeof fullName !== 'string' || typeof venueId !== 'string') return null;
  if (typeof role !== 'string' || !isStaffRole(role)) return null;
  if (userId !== undefined && id !== userId) return null;
  return { id, fullName, role, venueId };
}
