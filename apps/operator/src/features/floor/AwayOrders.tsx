import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { formatIQD } from '@rop/i18n';
import { Button, EmptyState, Field, Icon, Modal, Money } from '../../components';
import { AppRpcError, appRpc } from '../../lib/appRpc';
import { useAuth } from '../../lib/auth';
import { errorMessage } from '../../lib/errors';
import { newIdem } from '../../lib/idem';
import { useLocale } from '../../lib/i18n';
import {
  awayArgs,
  emptyAwayForm,
  tabTitle,
  validateAwayForm,
  type AwayForm,
  type AwayFormErrors,
  type AwayKind,
} from '../../lib/orderKindLogic';
import { QK, refreshTabs } from '../../lib/queryKeys';
import { fetchAwayTabs } from './floorData';
import { isLongOpen, minutesOpen, splitMinutes } from './floorLogic';
import './floor.css';

/**
 * Takeaway and delivery on the floor: two buttons that open an order with no table, and a
 * tile for every one still open. The tiles look like seated tables and open the same tab screen.
 */
export function AwayOrders({ onDayClosed }: { onDayClosed: () => void }) {
  const { tr, locale } = useLocale();
  const { staff } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const away = useQuery({ queryKey: QK.floorAway(), queryFn: fetchAwayTabs });

  const [kind, setKind] = useState<AwayKind | null>(null);
  const [form, setForm] = useState<AwayForm>(emptyAwayForm);
  const [errors, setErrors] = useState<AwayFormErrors>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // One key per dialog: a double tap or a retry replays the same order instead of opening two.
  const [key, setKey] = useState('');

  function start(k: AwayKind) {
    setKind(k);
    setForm(emptyAwayForm());
    setErrors({});
    setFailure(null);
    setKey(newIdem('open_tab'));
  }

  async function submit() {
    if (!kind || busy) return;
    const found = validateAwayForm(kind, form);
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    setFailure(null);
    try {
      const res = await appRpc<{ tab_id: string }>('open_takeaway_tab', { ...awayArgs(kind, form), p_idempotency_key: key });
      setKind(null);
      refreshTabs(qc);
      void navigate({ to: '/tab/$tabId', params: { tabId: res.tab_id } });
    } catch (err) {
      if (err instanceof AppRpcError && err.code === 'DAY_NOT_OPEN') {
        setKind(null);
        onDayClosed();
      } else {
        setFailure(errorMessage(err, locale));
      }
    } finally {
      setBusy(false);
    }
  }

  const fieldError = (k: keyof AwayForm) =>
    errors[k] === 'required' ? tr('orderKind.required') : errors[k] === 'tooLong' ? tr('orderKind.tooLong') : null;
  const set = (k: keyof AwayForm) => (v: string) => setForm((f) => ({ ...f, [k]: v }));
  const now = new Date();
  const rows = away.data ?? [];

  return (
    <section className="floor__area floor__away" aria-labelledby="area-away">
      <div className="floor__away-head">
        <h2 id="area-away">{tr('orderKind.section')}</h2>
        <div className="floor__away-actions">
          <Button aria-label={tr('orderKind.newTakeawayLabel')} onClick={() => start('takeaway')}>
            <Icon name="takeaway" />
            {tr('orderKind.newTakeaway')}
          </Button>
          <Button aria-label={tr('orderKind.newDeliveryLabel')} onClick={() => start('delivery')}>
            <Icon name="delivery" />
            {tr('orderKind.newDelivery')}
          </Button>
        </div>
      </div>
      {away.data && rows.length === 0 && <p className="floor__away-none">{tr('orderKind.none')}</p>}
      {away.error && !away.data && <EmptyState message={errorMessage(away.error, locale)} />}
      {rows.length > 0 && (
        <div className="floor__grid floor__away-grid rop-cascade">
          {rows.map((t) => {
            const title = tabTitle(t.naming, tr);
            const mins = minutesOpen(t.openedAt, now);
            const { hours, minutes } = splitMinutes(mins);
            const long = isLongOpen(mins);
            const mine = !!staff?.id && t.waiterId === staff.id;
            const time = hours > 0 ? tr('floor.timeHours', { hours, minutes }) : tr('floor.timeMinutes', { minutes });
            return (
              <button
                key={t.tabId}
                type="button"
                className="floor__table"
                data-state="occupied"
                data-kind={t.naming.kind}
                data-mine={mine || undefined}
                data-long={long || undefined}
                aria-label={tr('orderKind.tileLabel', { title, amount: formatIQD(t.due, locale) })}
                onClick={() => void navigate({ to: '/tab/$tabId', params: { tabId: t.tabId } })}
              >
                <span className="floor__top">
                  <span className="floor__label floor__away-label">
                    <Icon name={t.naming.kind === 'delivery' ? 'delivery' : 'takeaway'} />
                    {t.naming.ticketNo}
                  </span>
                  <span className="rop-badge floor__time" data-tone={long ? 'warning' : undefined}>
                    <Icon name="clock" />
                    {time}
                  </span>
                </span>
                <span className="floor__meta">
                  <span>{tr(`orderKind.${t.naming.kind}`)}</span>
                  {t.naming.customerName && <span>{t.naming.customerName}</span>}
                  {mine && (
                    <span className="floor__mine">
                      <Icon name="person" size={16} />
                      {tr('floor.yours')}
                    </span>
                  )}
                </span>
                <span className="floor__due">
                  <span className="floor__due-label">{tr('tab.due')}</span>
                  <Money amount={t.due} />
                </span>
              </button>
            );
          })}
        </div>
      )}

      <Modal
        open={kind !== null}
        title={tr(kind === 'delivery' ? 'orderKind.titleDelivery' : 'orderKind.titleTakeaway')}
        onClose={() => setKind(null)}
        footer={
          <>
            <Button onClick={() => setKind(null)}>{tr('common.cancel')}</Button>
            <Button variant="primary" busy={busy} onClick={() => void submit()}>
              {tr('orderKind.open')}
            </Button>
          </>
        }
      >
        <form
          className="rop-form"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <Field label={tr('orderKind.name')} hint={tr('orderKind.nameHint')} error={fieldError('name')}>
            {(p) => (
              <input {...p} type="text" autoComplete="off" maxLength={80} value={form.name} onChange={(e) => set('name')(e.target.value)} />
            )}
          </Field>
          {kind === 'delivery' && (
            <>
              <Field label={tr('orderKind.phone')} hint={tr('orderKind.phoneHint')} error={fieldError('phone')}>
                {(p) => (
                  <input
                    {...p}
                    type="tel"
                    inputMode="tel"
                    dir="ltr"
                    autoComplete="off"
                    maxLength={30}
                    value={form.phone}
                    onChange={(e) => set('phone')(e.target.value)}
                  />
                )}
              </Field>
              <Field label={tr('orderKind.address')} hint={tr('orderKind.addressHint')} error={fieldError('address')}>
                {(p) => (
                  <textarea {...p} rows={3} maxLength={300} value={form.address} onChange={(e) => set('address')(e.target.value)} />
                )}
              </Field>
            </>
          )}
          {failure && (
            <p className="rop-field__error" role="alert">
              {failure}
            </p>
          )}
          <button type="submit" hidden />
        </form>
      </Modal>
    </section>
  );
}
