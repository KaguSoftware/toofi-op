import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { MessageKey } from '@rop/i18n';
import { isTransportFailure } from '@rop/core';
import { supabase } from './supabase';
import { clearIdleState } from './idleLogic';
import { clearCachedStaff, readCachedStaff, staffFromRow, writeCachedStaff, type StaffInfo } from './authLogic';
import { reportRequestError, reportRequestOk, useOffline } from './connection';
import type { AuthStatus } from './navLogic';

/** Runs `fn` on localStorage, or returns null where storage is blocked. */
function withStorage<T>(fn: (store: Storage) => T): T | null {
  try {
    return fn(window.localStorage);
  } catch {
    return null;
  }
}

interface AuthValue {
  status: AuthStatus;
  staff: StaffInfo | null;
  /** Why the last sign-in was refused or ended (inactive account, ...). */
  message: MessageKey | null;
  /** Resolves to an error message key, or null on success. */
  signIn: (email: string, password: string) => Promise<MessageKey | null>;
  signOut: () => Promise<void>;
}

const Ctx = createContext<AuthValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [userId, setUserId] = useState<string | null | undefined>(undefined); // undefined: not known yet
  const [staff, setStaff] = useState<StaffInfo | null>(null);
  const [message, setMessage] = useState<MessageKey | null>(null);

  // The staff row came from this device's saved copy because the server could not be reached.
  const [staffFromDevice, setStaffFromDevice] = useState(false);
  // Bumped to read the staff row again from the server once the connection returns.
  const [recheck, setRecheck] = useState(0);
  const offline = useOffline();

  useEffect(() => {
    void supabase.auth.getSession().then(({ data, error }) => {
      if (data.session) {
        setUserId(data.session.user.id);
        return;
      }
      // A session that expired while there was no internet could not be renewed, but it is not
      // signed out: keep the last person on this till so the saved floor and menu stay readable.
      // The renewal runs again by itself once the connection returns.
      const kept = error && isTransportFailure(error) ? withStorage((s) => readCachedStaff(s)) : null;
      setUserId(kept?.id ?? null);
    });
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      // The first session is read above, where "no internet" can be told apart from "signed out".
      if (event === 'INITIAL_SESSION') return;
      setUserId(session?.user.id ?? null);
    });
    return () => data.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (staffFromDevice && !offline) setRecheck((n) => n + 1);
  }, [staffFromDevice, offline]);

  // Load the staff row after the session is known (never inside onAuthStateChange: it would deadlock).
  useEffect(() => {
    if (userId === undefined) return;
    if (userId === null) {
      setStaff(null);
      setStaffFromDevice(false);
      withStorage(clearCachedStaff);
      qc.clear(); // a shared tablet must not show the previous person's cached data
      return;
    }
    let cancelled = false;
    void (async () => {
      const { data, error } = await supabase
        .from('staff')
        .select('id, full_name, role, venue_id, is_active')
        .eq('id', userId)
        .maybeSingle();
      if (cancelled) return;
      if (error) {
        reportRequestError(error);
        // No internet: carry on as the same person from the saved row, and check it again once back online.
        const kept = isTransportFailure(error) ? withStorage((s) => readCachedStaff(s, userId)) : null;
        if (kept) {
          setStaff(kept);
          setStaffFromDevice(true);
          return;
        }
        setMessage('errors.network');
        await supabase.auth.signOut();
        return;
      }
      reportRequestOk();
      const result = staffFromRow(data);
      setStaffFromDevice(false);
      if ('staff' in result) {
        setStaff(result.staff);
        withStorage((s) => writeCachedStaff(s, result.staff));
      } else {
        withStorage(clearCachedStaff);
        setMessage(result.problem === 'inactive' ? 'auth.inactive' : 'auth.noStaff');
        await supabase.auth.signOut();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [userId, qc, recheck]);

  const signIn = useCallback(async (email: string, password: string) => {
    setMessage(null);
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    return error ? ('auth.badCredentials' as MessageKey) : null;
  }, []);

  const signOut = useCallback(async () => {
    setMessage(null);
    withStorage(clearIdleState);
    withStorage(clearCachedStaff);
    const { error } = await supabase.auth.signOut();
    if (error) {
      // Without internet the server can't be told, so sign this device out on its own.
      await supabase.auth.signOut({ scope: 'local' });
      setUserId(null);
    }
  }, []);

  const value = useMemo<AuthValue>(() => {
    const status: AuthStatus = userId === undefined || (userId !== null && !staff) ? 'loading' : staff ? 'ready' : 'signedOut';
    return { status, staff, message, signIn, signOut };
  }, [userId, staff, message, signIn, signOut]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthValue {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAuth needs <AuthProvider>');
  return v;
}
