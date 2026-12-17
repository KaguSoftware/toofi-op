// Runs on every signed-in till in the desktop app: claims new kitchen and bar tickets
// from the server and prints each once on its station's network printer. Several
// tills may run this at once; the server's claim gives each ticket to one of them.
import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../../lib/auth';
import { getBridge, isDesktop } from '../../lib/bridge';
import { useLocale } from '../../lib/i18n';
import { QK } from '../../lib/queryKeys';
import { useBroadcast } from '../../lib/realtime';
import { CLAIM_INTERVAL_MS, claimTickets, finishTicket } from './ticketData';
import { buildTicketHtml, type ClaimedTicket } from './ticketLogic';

/** The station this window can print for, or null (browser, unconfigured, broken setup). */
function printingStation(): string | null {
  if (!isDesktop()) return null;
  const s = getBridge().getStation();
  if (!s.configured || s.configError || !s.stationId || s.stationId === 'UNCONFIGURED') return null;
  return s.stationId;
}

async function printOne(t: ClaimedTicket, device: string, locale: 'en' | 'ar'): Promise<void> {
  let error: string | null = null;
  try {
    const r = await getBridge().printTicket({ html: buildTicketHtml(t, locale), printer: t.printer });
    if ('error' in r && r.error) error = r.error;
    else if (!('ok' in r) || !r.ok) error = 'print failed';
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  // A lost answer here is safe: the claim runs out and the ticket is printed again.
  await finishTicket(t.id, device, error ? `${t.printer.host}:${t.printer.port} ${error}` : null).catch(() => undefined);
}

export function useTicketPrinter(): void {
  const { staff } = useAuth();
  const { locale } = useLocale();
  const qc = useQueryClient();
  const device = staff ? printingStation() : null;
  const localeRef = useRef(locale);
  localeRef.current = locale;
  const running = useRef(false);
  const again = useRef(false);
  const pumpRef = useRef<() => void>(() => undefined);

  pumpRef.current = () => {
    if (!device) return;
    if (running.current) {
      again.current = true;
      return;
    }
    running.current = true;
    void (async () => {
      try {
        do {
          again.current = false;
          let batch: ClaimedTicket[] = [];
          try {
            batch = await claimTickets(device);
          } catch {
            break; // offline or signed out: the next tick tries again
          }
          for (const t of batch) await printOne(t, device, localeRef.current);
          if (batch.length > 0) void qc.invalidateQueries({ queryKey: QK.ticketStatus() });
          if (batch.length >= 10) again.current = true;
        } while (again.current);
      } finally {
        running.current = false;
      }
    })();
  };

  useBroadcast(device && staff ? `tabs:${staff.venueId}` : null, () => pumpRef.current());

  useEffect(() => {
    if (!device) return;
    pumpRef.current();
    const id = setInterval(() => pumpRef.current(), CLAIM_INTERVAL_MS);
    return () => clearInterval(id);
  }, [device]);
}
