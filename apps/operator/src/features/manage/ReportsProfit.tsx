import { formatIQD } from '@rop/i18n';
import { Link } from '@tanstack/react-router';
import { ErrorState, Loading, Money } from '../../components';
import { useLocale } from '../../lib/i18n';
import { formatMinutes, profitLines, type Profit } from './costsLogic';
import type { DateRange } from './manageLogic';
import { useReport } from './reportsData';
import { percentOf, ReportSection, SignedMoney } from './reportsKit';

/** The owner's real profit: sales, less tax, food cost, stock losses, staff wages and expenses. */
export function ReportsProfit({ range, ok }: { range: DateRange; ok: boolean }) {
  const { tr, locale } = useLocale();
  const report = useReport<Profit>('analytics_profit', range, ok);
  const p = report.data;

  return (
    <>
      <ReportSection title={tr('reports.profit.title')} hint={tr('reports.profit.hint')}>
        {report.isError ? (
          <ErrorState error={report.error} onRetry={() => void report.refetch()} />
        ) : !p ? (
          <Loading />
        ) : (
          <>
            <dl className="manage__cards">
              <div className="manage__card">
                <dt>{tr('reports.profit.profit')}</dt>
                <dd className="manage__figure">
                  <SignedMoney amount={p.profit} />
                </dd>
                <dd className="manage__delta">
                  {p.margin_bps === null ? tr('reports.profit.noMargin') : tr('reports.profit.margin', { pct: percentOf(p.margin_bps, locale) })}
                </dd>
              </div>
              <div className="manage__card">
                <dt>{tr('reports.profit.sales')}</dt>
                <dd className="manage__figure">
                  <Money amount={p.sales} />
                </dd>
              </div>
            </dl>

            <table className="profit__lines">
              <caption className="rop-sr-only">{tr('reports.profit.title')}</caption>
              <tbody>
                {profitLines(p).map((l) => (
                  <tr key={l.key}>
                    <th scope="row">
                      {tr(`reports.profit.line.${l.key}`)}
                      {l.key === 'wages' && p.wage_minutes > 0 && (
                        <span className="manage__note"> · {tr('reports.profit.wageHours', { hours: formatMinutes(p.wage_minutes) })}</span>
                      )}
                    </th>
                    <td>
                      <SignedMoney amount={l.amount} />
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row">{tr('reports.profit.profit')}</th>
                  <td>
                    <SignedMoney amount={p.profit} />
                  </td>
                </tr>
              </tfoot>
            </table>

            {p.expenses.by_category.length > 0 && (
              <>
                <h3 className="reports__subhead">{tr('reports.profit.byCategory')}</h3>
                <dl className="reports__leak">
                  {p.expenses.by_category.map((c) => (
                    <div key={c.category}>
                      <dt>{tr(`costs.cat.${c.category}`)}</dt>
                      <dd>
                        <Money amount={c.amount} />
                      </dd>
                    </div>
                  ))}
                </dl>
              </>
            )}

            <ul className="manage__note profit__notes">
              {p.uncosted_sales > 0 && <li>{tr('reports.profit.uncosted', { amount: formatIQD(p.uncosted_sales, locale) })}</li>}
              {p.paid_outs > 0 && <li>{tr('reports.profit.paidOuts', { amount: formatIQD(p.paid_outs, locale) })}</li>}
              <li>
                {tr('reports.profit.recordHint')} <Link to="/manage/costs">{tr('reports.profit.recordLink')}</Link>
              </li>
            </ul>
          </>
        )}
      </ReportSection>
    </>
  );
}
