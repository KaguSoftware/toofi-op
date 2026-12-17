// The printer warning on every screen: a station's tickets have waited over a minute,
// or tickets wait for a station that has no printer. Managers get a link to the setup.
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { can } from '@rop/core';
import { Icon } from '../../components';
import { useAuth } from '../../lib/auth';
import { useLocale } from '../../lib/i18n';
import { QK } from '../../lib/queryKeys';
import { STATUS_REFETCH_MS, fetchTicketStatus } from './ticketData';
import { printerWarnings } from './ticketLogic';
import './tickets.css';

export function PrinterAlert() {
  const { tr } = useLocale();
  const { staff } = useAuth();
  const q = useQuery({
    queryKey: QK.ticketStatus(),
    queryFn: fetchTicketStatus,
    enabled: !!staff,
    refetchInterval: STATUS_REFETCH_MS,
  });
  const warnings = printerWarnings(q.data);
  if (warnings.length === 0) return null;
  const mayFix = !!staff && can(staff.role, 'adminCatalog');

  return (
    <aside className="tickets-alert" role="alert" aria-label={tr('tickets.warning.label')}>
      <Icon name="print" />
      <div className="tickets-alert__text">
        {warnings.map((w) => {
          const station = tr(`tickets.station.${w.station}`);
          return (
            <p key={w.station}>
              <strong>
                {w.kind === 'stuck' ? tr('tickets.warning.stuck', { station }) : tr('tickets.warning.noPrinter', { station })}
              </strong>
              {w.kind === 'stuck' && w.error && (
                <span className="tickets-alert__error"> {tr('tickets.warning.lastError', { error: w.error })}</span>
              )}
            </p>
          );
        })}
      </div>
      {mayFix && (
        <Link to="/manage/tickets" className="rop-btn tickets-alert__link">
          {tr('tickets.warning.open')}
        </Link>
      )}
    </aside>
  );
}
