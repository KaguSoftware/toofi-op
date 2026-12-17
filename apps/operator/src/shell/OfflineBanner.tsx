import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { formatDate, formatDateTime, formatTime } from '@rop/i18n';
import { Icon, useToast } from '../components';
import { useBrowserOnline, useOffline } from '../lib/connection';
import { RECHECK_MS, lastLoadedAt } from '../lib/connectionLogic';
import { useLocale } from '../lib/i18n';

/**
 * Says plainly when the server can't be reached, and from when the floor and menu on screen date.
 * While the browser still has a network (the Wi-Fi is up, the internet behind it is not), it asks
 * the open screen's reads again every RECHECK_MS, so the banner leaves as soon as one gets through.
 */
export function OfflineBanner() {
  const { tr, locale } = useLocale();
  const qc = useQueryClient();
  const toast = useToast();
  const offline = useOffline();
  const browserOnline = useBrowserOnline();
  const wasOffline = useRef(offline);

  useEffect(() => {
    if (!offline || !browserOnline) return;
    const id = window.setInterval(() => void qc.refetchQueries({ type: 'active' }), RECHECK_MS);
    return () => window.clearInterval(id);
  }, [offline, browserOnline, qc]);

  useEffect(() => {
    if (wasOffline.current && !offline) {
      toast(tr('offline.back'), 'success');
      void qc.refetchQueries({ type: 'active' });
    }
    wasOffline.current = offline;
  }, [offline, qc, toast, tr]);

  // The live region stays mounted so the banner is announced when it appears.
  if (!offline) return <div role="status" className="rop-offline-region" />;

  const at = lastLoadedAt(qc.getQueryCache().getAll());
  let body = tr('offline.body');
  if (at !== null) {
    const when = new Date(at);
    const time = formatDate(when, locale) === formatDate(new Date(), locale) ? formatTime(when, locale) : formatDateTime(when, locale);
    body = tr('offline.bodySaved', { time });
  }

  return (
    <div role="status" className="rop-offline-region">
      <div className="rop-offline">
        <Icon name="offline" size={22} />
        <p>
          <strong>{tr('offline.title')}</strong> {body}
        </p>
      </div>
    </div>
  );
}
