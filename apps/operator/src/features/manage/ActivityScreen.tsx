import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { formatDateTime, formatIQD, type MessageKey } from '@rop/i18n';
import { Button, DataTable, ErrorState, PageHeader, type Column } from '../../components';
import { useLocale } from '../../lib/i18n';
import { QK } from '../../lib/queryKeys';
import { supabase } from '../../lib/supabase';
import {
  ACTIVITY_FILTERS,
  ACTIVITY_LIMIT,
  approverOf,
  countByFilter,
  describe,
  fetchBounds,
  filterRows,
  inBusinessRange,
  type ActivityFilter,
  type AuditRow,
  type DescribeContext,
} from './activityLogic';
import type { DateRange } from './manageLogic';
import { RangePicker, useRangeState } from './RangePicker';
import { selectRows } from './shared';
import './manage.css';

interface AuditQuery {
  select: (cols: string) => AuditQuery;
  gte: (col: string, v: string) => AuditQuery;
  lt: (col: string, v: string) => AuditQuery;
  order: (col: string, o: { ascending: boolean }) => AuditQuery;
  limit: (n: number) => PromiseLike<{ data: unknown; error: { message?: string; code?: string } | null }>;
}

interface Activity {
  rows: AuditRow[];
  capped: boolean;
  staff: Map<string, string>;
}

async function fetchActivity(range: DateRange): Promise<Activity> {
  const { since, until } = fetchBounds(range);
  const query = (supabase as unknown as { from: (t: string) => AuditQuery })
    .from('audit_log')
    .select('id, actor_id, authorized_by, action, entity, entity_id, before, after, reason, created_at')
    .gte('created_at', since)
    .lt('created_at', until)
    .order('created_at', { ascending: false })
    .limit(ACTIVITY_LIMIT);
  const [res, staff] = await Promise.all([query, selectRows<{ id: string; full_name: string }>('staff', 'id, full_name')]);
  if (res.error) throw res.error;
  const all = (res.data ?? []) as AuditRow[];
  return {
    rows: all.filter((r) => inBusinessRange(r.created_at, range)),
    capped: all.length >= ACTIVITY_LIMIT,
    staff: new Map(staff.map((s) => [s.id, s.full_name])),
  };
}

/** /manage/activity: who voided, discounted, gave away or changed what, and who approved it. */
export function ActivityScreen() {
  const { tr, locale } = useLocale();
  const rangeState = useRangeState('today');
  const { range, error } = rangeState;
  const [filter, setFilter] = useState<ActivityFilter>('key');
  const q = useQuery({
    queryKey: QK.manage('activity', range.from, range.to),
    queryFn: () => fetchActivity(range),
    enabled: error === null,
  });

  const data = q.data;
  const counts = useMemo(() => countByFilter(data?.rows ?? []), [data]);
  const rows = useMemo(() => filterRows(data?.rows ?? [], filter), [data, filter]);

  const staffName = (id: string | null): string =>
    id === null ? tr('manage.activity.system') : (data?.staff.get(id) ?? tr('manage.activity.unknownStaff'));
  const ctx: DescribeContext = {
    name: (en, ar) => {
      const e = typeof en === 'string' ? en : '';
      const a = typeof ar === 'string' ? ar : '';
      return locale === 'ar' && a ? a : e || a;
    },
    money: (n) => formatIQD(n, locale),
    staffName,
    label: (k: MessageKey) => tr(k),
  };

  const cols: Column<AuditRow>[] = [
    { key: 'when', header: tr('manage.activity.when'), cell: (r) => <bdi>{formatDateTime(new Date(r.created_at), locale)}</bdi> },
    { key: 'who', header: tr('manage.activity.who'), cell: (r) => staffName(r.actor_id) },
    {
      key: 'what',
      header: tr('manage.activity.what'),
      cell: (r) => {
        const d = describe(r, ctx);
        return tr(d.key, d.params);
      },
    },
    {
      key: 'approved',
      header: tr('manage.activity.approvedBy'),
      cell: (r) => {
        const by = approverOf(r);
        return by ? staffName(by) : '';
      },
    },
    { key: 'reason', header: tr('manage.activity.reason'), cell: (r) => r.reason ?? '' },
  ];

  return (
    <section className="manage activity">
      <PageHeader title={tr('manage.activity.title')} icon="clock" tone="accent" meta={tr('manage.activity.subtitle')} />
      <RangePicker state={rangeState} />
      <div className="rop-segmented manage__range" role="group" aria-label={tr('manage.activity.filter')}>
        {ACTIVITY_FILTERS.map((f) => (
          <Button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>
            {tr(`manage.activity.f_${f}` as MessageKey)}
            {data ? ` (${counts[f]})` : ''}
          </Button>
        ))}
      </div>
      {q.error ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <>
          {data?.capped && <p className="manage__period">{tr('manage.activity.capped', { count: ACTIVITY_LIMIT })}</p>}
          <DataTable
            columns={cols}
            rows={error === null ? rows : []}
            rowKey={(r) => r.id}
            caption={tr('manage.activity.title')}
            loading={q.isPending && error === null}
            emptyMessage={tr('manage.activity.empty')}
          />
        </>
      )}
    </section>
  );
}
