import { useMemo, useState, type CSSProperties } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { formatIQD } from '@rop/i18n';
import {
  Button,
  EmptyState,
  ErrorState,
  Icon,
  Loading,
  Modal,
  Money,
  PageHeader,
  useToast,
} from '../../components';
import { AppRpcError, appRpc } from '../../lib/appRpc';
import { useAuth } from '../../lib/auth';
import { errorMessage } from '../../lib/errors';
import { newIdem } from '../../lib/idem';
import { useLocale } from '../../lib/i18n';
import { QK, refreshTabs } from '../../lib/queryKeys';
import { useBroadcast } from '../../lib/realtime';
import {
  clampCovers,
  columnCount,
  groupByArea,
  gridPlacement,
  billIsPrinted,
  isLongOpen,
  isMine,
  minutesOpen,
  splitMinutes,
  summarize,
  tableIsFree,
  type FloorRow,
} from './floorLogic';
import { CoversPicker } from './CoversPicker';
import { fetchAreas, fetchStatus } from './floorData';
import { INBOX_REFETCH_MS, fetchGuestInbox } from '../guest/guestData';
import { callsByTable, waitedSeconds } from '../guest/guestLogic';
import { FloorNav } from './FloorNav';
import { AwayOrders } from './AwayOrders';
import './floor.css';

export function FloorScreen() {
  const { tr, locale } = useLocale();
  const { staff } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  useBroadcast(staff ? `tabs:${staff.venueId}` : null);

  const areas = useQuery({ queryKey: QK.floorAreas(), queryFn: fetchAreas });
  const status = useQuery({ queryKey: QK.floorStatus(), queryFn: fetchStatus });
  const inbox = useQuery({ queryKey: QK.guestInbox(), queryFn: fetchGuestInbox, refetchInterval: INBOX_REFETCH_MS });

  const [pending, setPending] = useState<FloorRow | null>(null);
  const [covers, setCovers] = useState('4');
  const [opening, setOpening] = useState(false);
  const [dayClosed, setDayClosed] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);

  const groups = useMemo(
    () => groupByArea(areas.data ?? [], status.data ?? []),
    [areas.data, status.data],
  );
  const cols = columnCount(status.data ?? []);
  // Minutes are recomputed on every render and refetch; no timer needed.
  const now = new Date();
  const summary = summarize(status.data ?? [], now);
  const calling = callsByTable(inbox.data?.calls ?? []);

  function pick(row: FloorRow) {
    if (row.tab_id) {
      void navigate({ to: '/tab/$tabId', params: { tabId: row.tab_id } });
      return;
    }
    setPending(row);
    setCovers(String(row.seats));
    setOpenError(null);
  }

  async function openTab() {
    if (!pending || opening) return;
    setOpening(true);
    setOpenError(null);
    try {
      const res = await appRpc<{ tab_id: string }>('open_tab', {
        p_table_id: pending.table_id,
        p_covers: clampCovers(Number(covers)),
        p_idempotency_key: newIdem('open_tab'),
      });
      setDayClosed(false);
      setPending(null);
      refreshTabs(qc);
      void navigate({ to: '/tab/$tabId', params: { tabId: res.tab_id } });
    } catch (err) {
      if (err instanceof AppRpcError && err.code === 'DAY_NOT_OPEN') {
        setDayClosed(true);
        setPending(null);
      } else if (err instanceof AppRpcError && err.code === 'TABLE_OCCUPIED') {
        setPending(null);
        toast(errorMessage(err, locale), 'error');
        void qc.invalidateQueries({ queryKey: ['floor'] });
      } else {
        setOpenError(errorMessage(err, locale));
      }
    } finally {
      setOpening(false);
    }
  }

  if (areas.isPending || status.isPending) {
    // Offline with nothing saved yet: the reads wait for the connection instead of failing.
    const waiting = areas.fetchStatus === 'paused' || status.fetchStatus === 'paused';
    return waiting ? <EmptyState message={tr('offline.nothingSaved')} /> : <Loading />;
  }
  // A failed refetch keeps the last floor on screen (the offline banner says so); only a floor never loaded shows the error.
  const failed = areas.data && status.data ? null : (areas.error ?? status.error);
  if (failed) {
    return (
      <ErrorState
        error={failed}
        onRetry={() => {
          void areas.refetch();
          void status.refetch();
        }}
      />
    );
  }

  return (
    <section className="floor">
      <PageHeader
        title={tr('floor.title')} icon="floor"
        meta={
          <>
            <span className="floor__count" data-tone="free">
              <span className="rop-dot" />
              {tr('floor.summaryFree', { count: summary.free })}
            </span>
            <span className="floor__count" data-tone="seated">
              <span className="rop-dot" />
              {tr('floor.summarySeated', { count: summary.seated })}
            </span>
            {summary.billed > 0 && (
              <span className="floor__count" data-tone="billed">
                <Icon name="print" size={16} />
                {tr('floor.summaryBilled', { count: summary.billed })}
              </span>
            )}
            {summary.long > 0 && (
              <span className="floor__count" data-tone="long">
                <Icon name="clock" size={16} />
                {tr('floor.summaryLong', { count: summary.long })}
              </span>
            )}
          </>
        }
      >
        <FloorNav />
      </PageHeader>

      {dayClosed && (
        <div role="alert" className="floor__notice">
          <Icon name="alert" />
          <div>
            <h2>{tr('floor.dayNotOpenTitle')}</h2>
            <p>{tr('floor.dayNotOpenHint')}</p>
          </div>
        </div>
      )}

      <AwayOrders onDayClosed={() => setDayClosed(true)} />

      {groups.length === 0 && <EmptyState message={tr('floor.noAreas')} />}
      {groups.map((g) => (
        <section key={g.area.id} className="floor__area" aria-labelledby={`area-${g.area.id}`}>
          <h2 id={`area-${g.area.id}`}>{locale === 'ar' ? g.area.name_ar : g.area.name_en}</h2>
          {g.tables.length === 0 && <EmptyState message={tr('floor.noTables')} />}
          <div
            className="floor__grid rop-cascade"
            style={{ '--floor-cols': cols } as CSSProperties}
          >
            {g.tables.map((row) => {
              const free = tableIsFree(row);
              const mins = row.opened_at ? minutesOpen(row.opened_at, now) : 0;
              const { hours, minutes } = splitMinutes(mins);
              const long = !free && isLongOpen(mins);
              const mine = !free && isMine(row, staff?.id);
              const billed = billIsPrinted(row);
              const calledAt = calling.get(row.table_id);
              const callMinutes = calledAt ? Math.floor(waitedSeconds(calledAt, now.getTime()) / 60) : 0;
              const time =
                hours > 0
                  ? tr('floor.timeHours', { hours, minutes })
                  : tr('floor.timeMinutes', { minutes });
              const busyLabel = [
                tr('floor.tableBusy', { label: row.label, guests: row.covers ?? 0 }),
                tr('floor.due', { amount: formatIQD(row.due ?? 0, locale) }),
                hours > 0
                  ? tr('floor.openHours', { hours, minutes })
                  : tr('floor.openMinutes', { minutes }),
                ...(billed ? [tr('floor.billPrinted')] : []),
                ...(mine ? [tr('floor.yours')] : []),
                ...(long ? [tr('floor.longOpen')] : []),
              ].join(', ');
              const callLabel = calledAt ? tr('guestInbox.callingLabel', { minutes: callMinutes }) : null;
              const tileLabel = free ? tr('floor.tableFree', { label: row.label, seats: row.seats }) : busyLabel;
              return (
                <button
                  key={row.table_id}
                  type="button"
                  className="floor__table"
                  data-state={free ? 'free' : 'occupied'}
                  data-mine={mine || undefined}
                  data-billed={billed || undefined}
                  data-long={long || undefined}
                  style={gridPlacement(row)}
                  aria-label={callLabel ? `${tileLabel}, ${callLabel}` : tileLabel}
                  onClick={() => pick(row)}
                >
                  <span className="floor__top">
                    <span className="floor__label">{row.label}</span>
                    {!free && (
                      <span className="rop-badge floor__time" data-tone={long ? 'warning' : undefined}>
                        <Icon name="clock" />
                        {time}
                      </span>
                    )}
                  </span>
                  {calledAt && (
                    <span className="rop-badge floor__calling" data-tone="warning">
                      <Icon name="bell" />
                      {tr('guestInbox.calling', { minutes: callMinutes })}
                    </span>
                  )}
                  {free ? (
                    <>
                      <span className="floor__meta">{tr('floor.seats', { count: row.seats })}</span>
                      <span className="floor__state">
                        <span className="rop-dot" />
                        {tr('floor.free')}
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="floor__meta">
                        <span>{tr('floor.guests', { count: row.covers ?? 0 })}</span>
                        {mine ? (
                          <span className="floor__mine">
                            <Icon name="person" size={16} />
                            {tr('floor.yours')}
                          </span>
                        ) : (
                          row.waiter_name && <span>{row.waiter_name}</span>
                        )}
                      </span>
                      {billed && (
                        <span className="rop-badge floor__billed">
                          <Icon name="print" />
                          {tr('floor.billPrinted')}
                        </span>
                      )}
                      <span className="floor__due">
                        <span className="floor__due-label">{tr('tab.due')}</span>
                        <Money amount={row.due ?? 0} />
                      </span>
                    </>
                  )}
                </button>
              );
            })}
          </div>
        </section>
      ))}

      <Modal
        open={pending !== null}
        title={tr('floor.openTabTitle', { label: pending?.label ?? '' })}
        onClose={() => setPending(null)}
        footer={
          <>
            <Button onClick={() => setPending(null)}>{tr('common.cancel')}</Button>
            <Button variant="primary" busy={opening} onClick={() => void openTab()}>
              {tr('floor.openTab')}
            </Button>
          </>
        }
      >
        <form
          className="rop-form"
          onSubmit={(e) => {
            e.preventDefault();
            void openTab();
          }}
        >
          <CoversPicker value={covers} onChange={setCovers} error={openError} />
        </form>
      </Modal>
    </section>
  );
}
