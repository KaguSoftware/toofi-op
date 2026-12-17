// /manage/tickets: each station's network printer, and the recent tickets with a reprint.
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { formatTime, type MessageKey } from '@rop/i18n';
import { Button, DataTable, ErrorState, Loading, PageHeader, useToast, type Column } from '../../components';
import { useLocale } from '../../lib/i18n';
import { QK } from '../../lib/queryKeys';
import { NumberField, TextField } from '../manage/formKit';
import { useRun } from '../manage/shared';
import {
  STATUS_REFETCH_MS,
  fetchPrinters,
  fetchRecentTickets,
  fetchTicketStatus,
  reprintTicket,
  setPrinter,
  type PrinterRow,
  type RecentTicket,
} from './ticketData';
import { STATIONS, isPrinterHost, parsePort, ticketState, type Station, type StationStatus } from './ticketLogic';
import '../manage/manage.css';
import './tickets.css';

function PrinterPanel({
  station,
  printer,
  status,
}: {
  station: Station;
  printer: PrinterRow | undefined;
  status: StationStatus | undefined;
}) {
  const { tr } = useLocale();
  const name = tr(`tickets.station.${station}`);
  const [host, setHost] = useState(printer?.host ?? '');
  const [port, setPort] = useState(String(printer?.port ?? 9100));
  const [errors, setErrors] = useState<{ host: MessageKey | null; port: MessageKey | null }>({ host: null, port: null });
  const { busy, run } = useRun(['till']);
  const toast = useToast();

  // A save elsewhere (or the first load) replaces what the boxes show.
  useEffect(() => {
    setHost(printer?.host ?? '');
    setPort(String(printer?.port ?? 9100));
  }, [printer?.host, printer?.port]);

  const save = () => {
    const h = host.trim();
    const p = parsePort(port);
    const next = {
      host: h !== '' && !isPrinterHost(h) ? ('tickets.screen.hostInvalid' as const) : null,
      port: p === null ? ('tickets.screen.portInvalid' as const) : null,
    };
    setErrors(next);
    if (next.host || next.port || p === null) return;
    void run(() => setPrinter(station, h, p)).then((r) => {
      if (r.ok) toast(tr(h === '' ? 'tickets.screen.removed' : 'tickets.screen.saved', { station: name }), 'success');
    });
  };

  return (
    <div className="tickets__printer">
      <h3>
        {name}
        {!printer && <span className="rop-badge">{tr('tickets.screen.notSet')}</span>}
      </h3>
      <div className="tickets__addr">
        <TextField
          label={tr('tickets.screen.host', { station: name })}
          hint={tr('tickets.screen.hostHint')}
          value={host}
          onChange={setHost}
          error={errors.host}
          dir="ltr"
        />
        <NumberField label={tr('tickets.screen.port')} value={port} onChange={setPort} error={errors.port} />
      </div>
      {status && status.waiting > 0 && (
        <p className="tickets__status">
          {tr('tickets.screen.waiting', { count: status.waiting })}
          {status.last_error ? ` · ${tr('tickets.warning.lastError', { error: status.last_error })}` : ''}
        </p>
      )}
      <div className="manage__row">
        <Button variant="primary" busy={busy} onClick={save}>
          {tr('tickets.screen.save', { station: name })}
        </Button>
      </div>
    </div>
  );
}

export function TicketsScreen() {
  const { tr, locale } = useLocale();
  const printers = useQuery({ queryKey: QK.ticketPrinters(), queryFn: fetchPrinters });
  const status = useQuery({ queryKey: QK.ticketStatus(), queryFn: fetchTicketStatus, refetchInterval: STATUS_REFETCH_MS });
  const recent = useQuery({ queryKey: QK.ticketsRecent(), queryFn: fetchRecentTickets, refetchInterval: STATUS_REFETCH_MS });
  const { busy, run } = useRun(['till']);

  const columns: Column<RecentTicket>[] = [
    {
      key: 'time',
      header: tr('tickets.screen.colTime'),
      cell: (t) => <time dateTime={t.created_at}>{formatTime(new Date(t.created_at), locale)}</time>,
    },
    { key: 'station', header: tr('tickets.screen.colStation'), cell: (t) => tr(`tickets.station.${t.station}`) },
    { key: 'table', header: tr('tickets.screen.colTable'), cell: (t) => t.table_label ?? tr('tickets.paper.noTable') },
    { key: 'by', header: tr('tickets.screen.colBy'), cell: (t) => t.placed_by },
    {
      key: 'items',
      header: tr('tickets.screen.colItems'),
      cell: (t) => (
        <ul className="tickets__lines">
          {t.lines.map((l, i) => (
            <li key={i}>
              {l.qty}× {locale === 'ar' ? l.name_ar : l.name_en}
            </li>
          ))}
        </ul>
      ),
    },
    {
      key: 'status',
      header: tr('tickets.screen.colStatus'),
      cell: (t) => {
        const s = ticketState(t);
        return (
          <span className="rop-badge" data-tone={s === 'printed' ? 'success' : s === 'failed' ? 'danger' : 'warning'}>
            {tr(`tickets.screen.state.${s}`)}
          </span>
        );
      },
    },
    {
      key: 'reprint',
      header: '',
      align: 'end',
      cell: (t) => (
        <Button
          busy={busy}
          aria-label={tr('tickets.screen.reprintFor', {
            station: tr(`tickets.station.${t.station}`),
            table: t.table_label ?? tr('tickets.paper.noTable'),
          })}
          onClick={() => void run(() => reprintTicket(t.id), 'tickets.screen.reprinted')}
        >
          {tr('tickets.screen.reprint')}
        </Button>
      ),
    },
  ];

  return (
    <div className="manage">
      <PageHeader title={tr('tickets.screen.title')} meta={tr('tickets.screen.meta')} icon="print" tone="accent" />
      <section className="manage__section" aria-labelledby="tickets-printers">
        <header className="manage__section-head">
          <h2 id="tickets-printers">{tr('tickets.screen.printersTitle')}</h2>
        </header>
        <p className="manage__note">{tr('tickets.screen.printersHint')}</p>
        {printers.isPending ? (
          <Loading />
        ) : printers.error ? (
          <ErrorState error={printers.error} onRetry={() => void printers.refetch()} />
        ) : (
          <div className="tickets__printers">
            {STATIONS.map((s) => (
              <PrinterPanel
                key={s}
                station={s}
                printer={printers.data.find((p) => p.station === s)}
                status={status.data?.find((x) => x.station === s)}
              />
            ))}
          </div>
        )}
      </section>
      <section className="manage__section" aria-labelledby="tickets-recent">
        <header className="manage__section-head">
          <h2 id="tickets-recent">{tr('tickets.screen.recentTitle')}</h2>
        </header>
        {recent.error ? (
          <ErrorState error={recent.error} onRetry={() => void recent.refetch()} />
        ) : (
          <DataTable
            columns={columns}
            rows={recent.data}
            rowKey={(t) => t.id}
            caption={tr('tickets.screen.recentCaption')}
            loading={recent.isPending}
            emptyMessage={tr('tickets.screen.empty')}
          />
        )}
      </section>
    </div>
  );
}
