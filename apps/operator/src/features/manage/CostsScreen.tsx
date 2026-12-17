import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { formatDate, formatIQD, type MessageKey } from '@rop/i18n';
import { Button, DataTable, ErrorState, Field, Loading, Money, PageHeader, type Column } from '../../components';
import { appRpc } from '../../lib/appRpc';
import { newIdem } from '../../lib/idem';
import { useLocale } from '../../lib/i18n';
import { QK } from '../../lib/queryKeys';
import { parseAmount } from '../till/tillLogic';
import {
  COSTS_TABS,
  EXPENSE_CATEGORIES,
  activeTotal,
  formatMinutes,
  noteNeeded,
  parseHours,
  shiftCost,
  type CostEntries,
  type CostsTab,
  type ExpenseRow,
  type HoursRow,
  type WageRow,
} from './costsLogic';
import { EditDialog, SelectField, TextField } from './formKit';
import { businessDate, type DateRange } from './manageLogic';
import { RangePicker, useRangeState } from './RangePicker';
import { ReportSection } from './reportsKit';
import { useRun } from './shared';
import './manage.css';
import './reports.css';

/** A business date ('YYYY-MM-DD') in the reader's language. Noon UTC is the same day in Baghdad. */
function useDayLabel() {
  const { locale } = useLocale();
  return (day: string) => <bdi>{formatDate(new Date(`${day}T12:00:00Z`), locale)}</bdi>;
}

function useCostEntries(range: DateRange, enabled: boolean) {
  return useQuery({
    queryKey: QK.manage('costs', range.from, range.to),
    enabled,
    queryFn: () => appRpc<CostEntries>('cost_entries', { p_from: range.from, p_to: range.to }),
  });
}

/** /manage/costs: the owner's spending. Expenses and staff hours by date, and each person's hourly wage. */
export function CostsScreen() {
  const { tr } = useLocale();
  const rangeState = useRangeState('month');
  const [tab, setTab] = useState<CostsTab>('expenses');
  const ok = rangeState.error === null;
  const entries = useCostEntries(rangeState.range, ok);

  return (
    <section className="manage costs">
      <PageHeader title={tr('costs.title')} icon="receipt" tone="accent" lead={tr('costs.lead')}>
        <div className="rop-segmented manage__tabs" role="tablist" aria-label={tr('costs.tabs.label')}>
          {COSTS_TABS.map((t) => (
            <Button key={t} role="tab" id={`costs-tab-${t}`} aria-selected={tab === t} aria-controls="costs-panel" onClick={() => setTab(t)}>
              {tr(`costs.tabs.${t}`)}
            </Button>
          ))}
        </div>
      </PageHeader>
      {tab !== 'wages' && <RangePicker state={rangeState} />}
      <div id="costs-panel" role="tabpanel" aria-labelledby={`costs-tab-${tab}`}>
        {entries.isError ? (
          <ErrorState error={entries.error} onRetry={() => void entries.refetch()} />
        ) : !ok ? null : entries.isPending ? (
          <Loading />
        ) : tab === 'expenses' ? (
          <ExpensesPanel rows={entries.data.expenses} />
        ) : tab === 'hours' ? (
          <HoursPanel rows={entries.data.hours} wages={entries.data.wages} />
        ) : (
          <WagesPanel wages={entries.data.wages} />
        )}
      </div>
    </section>
  );
}

function DateField({ label, value, onChange, error }: { label: string; value: string; onChange: (v: string) => void; error?: MessageKey | null }) {
  const { tr } = useLocale();
  return (
    <Field label={label} error={error ? tr(error) : null}>
      {(p) => <input {...p} type="date" max={businessDate(new Date())} value={value} onChange={(e) => onChange(e.target.value)} />}
    </Field>
  );
}

/** A cancelled entry stays in the list, marked, with its reason. */
function Cancelled({ reason }: { reason: string | null }) {
  const { tr } = useLocale();
  return (
    <>
      <span className="rop-badge" data-tone="danger">
        {tr('costs.cancelled')}
      </span>{' '}
      {reason}
    </>
  );
}

/** Asks for a reason, then cancels one entry. */
function CancelDialog({ target, onClose }: { target: { fn: 'void_expense' | 'void_staff_hours'; id: string; label: string } | null; onClose: () => void }) {
  const { tr } = useLocale();
  const { busy, run } = useRun(['manage']);
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);
  const key = useRef(newIdem('void_cost'));

  const close = () => {
    setReason('');
    setTried(false);
    key.current = newIdem('void_cost');
    onClose();
  };

  async function save() {
    if (!target) return;
    setTried(true);
    if (!reason.trim()) return;
    const idArg = target.fn === 'void_expense' ? { p_expense_id: target.id } : { p_entry_id: target.id };
    const r = await run(() => appRpc(target.fn, { ...idArg, p_reason: reason.trim(), p_idempotency_key: key.current } as never), 'costs.cancelDone');
    if (r.ok) close();
  }

  return (
    <EditDialog open={target !== null} title={tr('costs.cancelTitle')} onClose={close} onSave={() => void save()} busy={busy} saveLabel={tr('costs.cancelSave')}>
      <p className="manage__note">{target?.label}</p>
      <TextField label={tr('common.reasonLabel')} value={reason} onChange={setReason} hint={tr('common.reasonHint')} error={tried && !reason.trim() ? 'costs.err.reason' : null} />
    </EditDialog>
  );
}

function ExpensesPanel({ rows }: { rows: ExpenseRow[] }) {
  const { tr, locale } = useLocale();
  const day = useDayLabel();
  const { busy, run } = useRun(['manage']);
  const [spentOn, setSpentOn] = useState(() => businessDate(new Date()));
  const [category, setCategory] = useState('');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [tried, setTried] = useState(false);
  const [cancel, setCancel] = useState<{ fn: 'void_expense'; id: string; label: string } | null>(null);
  const key = useRef(newIdem('record_expense'));

  const n = parseAmount(amount);
  const amountBad = n === null || n <= 0;
  const needNote = noteNeeded(category, note);

  async function submit() {
    setTried(true);
    if (!spentOn || !category || amountBad || needNote) return;
    const r = await run(
      () =>
        appRpc('record_expense', {
          p_spent_on: spentOn,
          p_category: category as never,
          p_amount: n as number,
          p_note: note.trim(),
          p_idempotency_key: key.current,
        }),
      'costs.expenseSaved',
    );
    if (r.ok) {
      key.current = newIdem('record_expense');
      setAmount('');
      setNote('');
      setTried(false);
    }
  }

  const cols: Column<ExpenseRow>[] = [
    { key: 'day', header: tr('costs.date'), cell: (r) => day(r.spent_on) },
    { key: 'cat', header: tr('costs.category'), cell: (r) => tr(`costs.cat.${r.category}`) },
    { key: 'note', header: tr('costs.note'), cell: (r) => (r.voided_at ? <Cancelled reason={r.void_reason} /> : r.note || '–') },
    { key: 'amount', header: tr('costs.amount'), align: 'end', cell: (r) => (r.voided_at ? <s><Money amount={r.amount} /></s> : <Money amount={r.amount} />) },
    {
      key: 'act',
      header: tr('manage.actions'),
      align: 'end',
      cell: (r) =>
        r.voided_at ? null : (
          <Button
            onClick={() =>
              setCancel({ fn: 'void_expense', id: r.id, label: `${tr(`costs.cat.${r.category}`)} · ${formatIQD(r.amount, locale)}` })
            }
          >
            {tr('costs.cancel')}
          </Button>
        ),
    },
  ];

  return (
    <>
      <ReportSection title={tr('costs.expenseAdd')} hint={tr('costs.expenseHint')}>
        <form
          className="manage__form costs__form"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <DateField label={tr('costs.date')} value={spentOn} onChange={setSpentOn} error={tried && !spentOn ? 'costs.err.date' : null} />
          <SelectField
            label={tr('costs.category')}
            value={category}
            onChange={setCategory}
            placeholder={tr('manage.choose')}
            options={EXPENSE_CATEGORIES.map((c) => ({ value: c, label: tr(`costs.cat.${c}`) }))}
            error={tried && !category ? 'costs.err.category' : null}
          />
          <TextField label={tr('costs.amountIqd')} value={amount} onChange={setAmount} error={tried && amountBad ? 'costs.err.amount' : null} />
          <TextField label={tr('costs.note')} value={note} onChange={setNote} hint={tr('costs.noteHint')} error={tried && needNote ? 'costs.err.note' : null} />
          <div>
            <Button type="submit" variant="primary" busy={busy}>
              {tr('costs.expenseSave')}
            </Button>
          </div>
        </form>
      </ReportSection>

      <ReportSection title={tr('costs.expenseList')}>
        {rows.length > 0 && (
          <p className="reports__total">
            {tr('costs.total')}: <strong><Money amount={activeTotal(rows, (r) => r.amount)} /></strong>
          </p>
        )}
        <DataTable columns={cols} rows={rows} rowKey={(r) => r.id} caption={tr('costs.expenseList')} emptyMessage={tr('costs.expenseNone')} />
      </ReportSection>
      <CancelDialog target={cancel} onClose={() => setCancel(null)} />
    </>
  );
}

function HoursPanel({ rows, wages }: { rows: HoursRow[]; wages: WageRow[] }) {
  const { tr, locale } = useLocale();
  const day = useDayLabel();
  const { busy, run } = useRun(['manage']);
  const [staffId, setStaffId] = useState('');
  const [workDate, setWorkDate] = useState(() => businessDate(new Date()));
  const [hours, setHours] = useState('');
  const [note, setNote] = useState('');
  const [tried, setTried] = useState(false);
  const [cancel, setCancel] = useState<{ fn: 'void_staff_hours'; id: string; label: string } | null>(null);
  const key = useRef(newIdem('record_staff_hours'));

  const people = wages.filter((w) => w.is_active);
  const wage = people.find((w) => w.staff_id === staffId)?.hourly_wage ?? null;
  const minutes = parseHours(hours);
  const noWage = staffId !== '' && wage === null;

  async function submit() {
    setTried(true);
    if (!staffId || noWage || !workDate || minutes === null) return;
    const r = await run(
      () =>
        appRpc('record_staff_hours', {
          p_staff_id: staffId,
          p_work_date: workDate,
          p_minutes: minutes,
          p_note: note.trim(),
          p_idempotency_key: key.current,
        }),
      'costs.hoursSaved',
    );
    if (r.ok) {
      key.current = newIdem('record_staff_hours');
      setHours('');
      setNote('');
      setTried(false);
    }
  }

  const cols: Column<HoursRow>[] = [
    { key: 'day', header: tr('costs.date'), cell: (r) => day(r.work_date) },
    { key: 'who', header: tr('costs.person'), cell: (r) => r.full_name },
    { key: 'hours', header: tr('costs.hours'), align: 'end', cell: (r) => <bdi>{formatMinutes(r.minutes)}</bdi> },
    { key: 'wage', header: tr('costs.wage'), align: 'end', cell: (r) => <Money amount={r.hourly_wage} /> },
    { key: 'note', header: tr('costs.note'), cell: (r) => (r.voided_at ? <Cancelled reason={r.void_reason} /> : r.note || '–') },
    { key: 'cost', header: tr('costs.cost'), align: 'end', cell: (r) => (r.voided_at ? <s><Money amount={r.cost} /></s> : <Money amount={r.cost} />) },
    {
      key: 'act',
      header: tr('manage.actions'),
      align: 'end',
      cell: (r) =>
        r.voided_at ? null : (
          <Button onClick={() => setCancel({ fn: 'void_staff_hours', id: r.id, label: `${r.full_name} · ${formatMinutes(r.minutes)} · ${formatIQD(r.cost, locale)}` })}>
            {tr('costs.cancel')}
          </Button>
        ),
    },
  ];

  return (
    <>
      <ReportSection title={tr('costs.hoursAdd')} hint={tr('costs.hoursHint')}>
        <form
          className="manage__form costs__form"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <SelectField
            label={tr('costs.person')}
            value={staffId}
            onChange={setStaffId}
            placeholder={tr('manage.choose')}
            options={people.map((w) => ({ value: w.staff_id, label: w.full_name }))}
            error={tried && !staffId ? 'costs.err.person' : noWage ? 'costs.err.noWage' : null}
          />
          <DateField label={tr('costs.date')} value={workDate} onChange={setWorkDate} error={tried && !workDate ? 'costs.err.date' : null} />
          <TextField label={tr('costs.hours')} value={hours} onChange={setHours} hint={tr('costs.hoursFormat')} error={tried && minutes === null ? 'costs.err.hours' : null} />
          <TextField label={tr('costs.note')} value={note} onChange={setNote} />
          {wage !== null && minutes !== null && (
            <p className="manage__note">
              {tr('costs.preview', { hours: formatMinutes(minutes), wage: formatIQD(wage, locale), cost: formatIQD(shiftCost(minutes, wage), locale) })}
            </p>
          )}
          <div>
            <Button type="submit" variant="primary" busy={busy}>
              {tr('costs.hoursSave')}
            </Button>
          </div>
        </form>
      </ReportSection>

      <ReportSection title={tr('costs.hoursList')}>
        {rows.length > 0 && (
          <p className="reports__total">
            {tr('costs.total')}: <strong><Money amount={activeTotal(rows, (r) => r.cost)} /></strong> ·{' '}
            <bdi>{formatMinutes(activeTotal(rows, (r) => r.minutes))}</bdi> {tr('costs.hoursUnit')}
          </p>
        )}
        <DataTable columns={cols} rows={rows} rowKey={(r) => r.id} caption={tr('costs.hoursList')} emptyMessage={tr('costs.hoursNone')} />
      </ReportSection>
      <CancelDialog target={cancel} onClose={() => setCancel(null)} />
    </>
  );
}

function WagesPanel({ wages }: { wages: WageRow[] }) {
  const { tr } = useLocale();
  const day = useDayLabel();
  const { busy, run } = useRun(['manage']);
  const [editing, setEditing] = useState<WageRow | null>(null);
  const [value, setValue] = useState('');
  const [tried, setTried] = useState(false);
  const key = useRef(newIdem('set_staff_wage'));

  const open = (w: WageRow) => {
    setEditing(w);
    setValue(w.hourly_wage === null ? '' : String(w.hourly_wage));
    setTried(false);
    key.current = newIdem('set_staff_wage');
  };
  const n = parseAmount(value);
  const bad = n === null || n <= 0;

  async function save() {
    if (!editing) return;
    setTried(true);
    if (bad) return;
    const r = await run(() => appRpc('set_staff_wage', { p_staff_id: editing.staff_id, p_hourly_wage: n as number, p_idempotency_key: key.current }), 'costs.wageSaved');
    if (r.ok) setEditing(null);
  }

  const cols: Column<WageRow>[] = [
    { key: 'who', header: tr('costs.person'), cell: (r) => r.full_name },
    { key: 'role', header: tr('costs.role'), cell: (r) => tr(`auth.role.${r.role}` as MessageKey) },
    { key: 'wage', header: tr('costs.wage'), align: 'end', cell: (r) => (r.hourly_wage === null ? <span className="reports__unknown">{tr('costs.noWage')}</span> : <Money amount={r.hourly_wage} />) },
    { key: 'since', header: tr('costs.since'), cell: (r) => (r.set_at ? day(r.set_at.slice(0, 10)) : '–') },
    {
      key: 'act',
      header: tr('manage.actions'),
      align: 'end',
      cell: (r) => <Button onClick={() => open(r)}>{tr(r.hourly_wage === null ? 'costs.wageSet' : 'costs.wageChange')}</Button>,
    },
  ];

  return (
    <ReportSection title={tr('costs.wagesTitle')} hint={tr('costs.wagesHint')}>
      <DataTable columns={cols} rows={wages.filter((w) => w.is_active)} rowKey={(r) => r.staff_id} caption={tr('costs.wagesTitle')} emptyMessage={tr('costs.wagesNone')} />
      <EditDialog open={editing !== null} title={tr('costs.wageTitle', { name: editing?.full_name ?? '' })} onClose={() => setEditing(null)} onSave={() => void save()} busy={busy}>
        <TextField label={tr('costs.wageIqd')} value={value} onChange={setValue} hint={tr('costs.wageHint')} error={tried && bad ? 'costs.err.amount' : null} />
      </EditDialog>
    </ReportSection>
  );
}
