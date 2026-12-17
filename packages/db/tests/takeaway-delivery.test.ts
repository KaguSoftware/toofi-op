/**
 * Takeaway and delivery orders: app.open_takeaway_tab (no table, a ticket number per
 * business day, delivery details), seating one at a table with transfer_tab, the new
 * v_open_tabs columns, and app.analytics_order_types.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  appRpc,
  cleanupStaff,
  createStaffOfRole,
  endDb,
  sql,
  stackAvailable,
  testIdemKey,
  withRollback,
  type TestStaff,
} from './helpers';
import { addItems, makeMenu, makeTable, openFreshDay, totals, type Menu } from './money-fixtures';
import { call, payment, refund, tab } from './stock-fixtures';

const up = await stackAvailable();

type Opened = { tab_id: string; table_id: string | null; covers: number; kind: string; ticket_no: number };

describe.skipIf(!up)('takeaway and delivery orders', () => {
  let manager: TestStaff;
  let waiter: TestStaff;
  let menu: Menu;

  beforeAll(async () => {
    manager = await createStaffOfRole('manager');
    waiter = await createStaffOfRole('waiter');
    menu = await makeMenu();
    await openFreshDay(manager);
  });

  afterAll(async () => {
    await cleanupStaff();
    await endDb();
  });

  const open = (kind: string, extra: Record<string, unknown> = {}, key = testIdemKey('tab')) =>
    appRpc(waiter.client, 'open_takeaway_tab', {
      p_kind: kind,
      p_customer_name: null,
      p_customer_phone: null,
      p_delivery_address: null,
      p_idempotency_key: key,
      ...extra,
    });

  describe('open_takeaway_tab', () => {
    it('opens a takeaway with no table and the next ticket number, and replays its key', async () => {
      const key = testIdemKey('tab');
      const first = await open('takeaway', { p_customer_name: '  Ali  ' }, key);
      expect(first.error).toBeNull();
      const a = first.data as Opened;
      expect(a).toMatchObject({ table_id: null, covers: 1, kind: 'takeaway', status: 'open' });
      expect(a.ticket_no).toBeGreaterThanOrEqual(1);

      const again = await open('takeaway', { p_customer_name: 'Ali' }, key);
      expect(again.data).toEqual(first.data);

      const second = (await open('takeaway')).data as Opened;
      expect(second.ticket_no).toBe(a.ticket_no + 1);

      const [row] = await sql(`select customer_name, waiter_id, table_id from tabs where id = $1`, [a.tab_id]);
      expect(row).toEqual({ customer_name: 'Ali', waiter_id: waiter.id, table_id: null });
    });

    it('needs a phone and an address for a delivery, and keeps them', async () => {
      expect((await open('delivery', { p_customer_phone: '0770 123 4567' })).error?.message).toBe(
        'DELIVERY_DETAILS_REQUIRED',
      );
      expect((await open('delivery', { p_delivery_address: 'Karrada, street 52' })).error?.message).toBe(
        'DELIVERY_DETAILS_REQUIRED',
      );
      const ok = await open('delivery', {
        p_customer_name: 'Sara',
        p_customer_phone: '0770 123 4567',
        p_delivery_address: 'Karrada, street 52',
      });
      expect(ok.error).toBeNull();
      const { data } = await waiter.client
        .from('v_open_tabs')
        .select('kind, ticket_no, customer_name, customer_phone, delivery_address, table_label')
        .eq('tab_id', (ok.data as Opened).tab_id)
        .single();
      expect(data).toMatchObject({
        kind: 'delivery',
        customer_name: 'Sara',
        customer_phone: '0770 123 4567',
        delivery_address: 'Karrada, street 52',
        table_label: null,
      });
    });

    it('drops an address given for a takeaway', async () => {
      const t = (await open('takeaway', { p_delivery_address: 'somewhere' })).data as Opened;
      const [row] = await sql(`select delivery_address from tabs where id = $1`, [t.tab_id]);
      expect(row).toEqual({ delivery_address: null });
    });

    it('refuses dine-in, a missing kind and over-long details', async () => {
      expect((await open('dine_in')).error?.message).toBe('INVALID_ORDER_KIND');
      expect((await open(null as unknown as string)).error?.message).toBe('INVALID_ORDER_KIND');
      expect((await open('takeaway', { p_customer_name: 'x'.repeat(81) })).error?.message).toBe('INVALID_ARGUMENT');
    });

    it('needs an open business day', async () => {
      await sql(`update tabs set status = 'void', closed_at = now() where status = 'open'`);
      await sql(`update day_sessions set closed_at = now(), closed_by = opened_by where closed_at is null`);
      try {
        expect((await open('takeaway')).error?.message).toBe('DAY_NOT_OPEN');
      } finally {
        await openFreshDay(manager);
      }
    });

    it('starts ticket numbers at 1 on a new business day', async () => {
      await openFreshDay(manager);
      expect(((await open('takeaway')).data as Opened).ticket_no).toBe(1);
      expect(((await open('delivery', { p_customer_phone: '1', p_delivery_address: 'a' })).data as Opened).ticket_no).toBe(2);
    });

    it('takes orders and prices them like any tab', async () => {
      const t = (await open('takeaway')).data as Opened;
      await addItems(waiter, t.tab_id, [{ menu_item_id: menu.burger, qty: 2 }]);
      expect((await totals(waiter, t.tab_id)).total).toBe(24000);
    });
  });

  describe('transfer_tab', () => {
    it('seats a takeaway at a table: it becomes dine-in there', async () => {
      const t = (await open('takeaway')).data as Opened;
      const table = await makeTable();
      const moved = await appRpc(waiter.client, 'transfer_tab', { p_tab_id: t.tab_id, p_table_id: table });
      expect(moved.error).toBeNull();
      const [row] = await sql(`select kind, table_id, ticket_no from tabs where id = $1`, [t.tab_id]);
      expect(row).toEqual({ kind: 'dine_in', table_id: table, ticket_no: t.ticket_no });
    });
  });

  describe('constraints', () => {
    it('a takeaway or delivery tab cannot have a table, and a delivery needs its details', async () => {
      const t = (await open('takeaway')).data as Opened;
      const table = await makeTable();
      await expect(sql(`update tabs set table_id = $2 where id = $1`, [t.tab_id, table])).rejects.toThrow(
        /tabs_away_has_no_table/,
      );
      await expect(sql(`update tabs set kind = 'delivery' where id = $1`, [t.tab_id])).rejects.toThrow(
        /tabs_delivery_details/,
      );
    });
  });

  describe('analytics_order_types', () => {
    it('splits net sales and tab counts by order kind', async () => {
      await withRollback(manager.id, async (q) => {
        const B = (local: string) => `${local}+03:00`;
        const d = '2031-04-02';
        const dine = await tab(q, waiter.id, { openedAt: B(`${d}T12:00:00`), status: 'settled' });
        await payment(q, dine, waiter.id, 20000, 'cash', B(`${d}T12:30:00`));
        const away = await tab(q, waiter.id, { openedAt: B(`${d}T13:00:00`), status: 'settled' });
        await q(`update tabs set kind = 'takeaway', ticket_no = 990001 where id = $1`, [away]);
        const pa = await payment(q, away, waiter.id, 9000, 'card', B(`${d}T13:10:00`));
        await refund(q, pa, away, manager.id, 1000, 'card', B(`${d}T13:20:00`));
        const voided = await tab(q, waiter.id, { openedAt: B(`${d}T14:00:00`), status: 'void' });
        await q(
          `update tabs set kind = 'delivery', ticket_no = 990002, customer_phone = '1', delivery_address = 'a'
            where id = $1`,
          [voided],
        );
        await payment(q, voided, waiter.id, 5000, 'cash', B(`${d}T14:05:00`));

        const out = await call<{ kinds: { kind: string; tabs: number; net: number }[] }>(
          q,
          'analytics_order_types',
          [d, d],
          ['date', 'date'],
        );
        expect(out.kinds).toEqual([
          { kind: 'dine_in', tabs: 1, net: 20000 },
          { kind: 'takeaway', tabs: 1, net: 8000 },
          { kind: 'delivery', tabs: 0, net: 0 },
        ]);
      });
    });

    it('is for managers and owners only', async () => {
      const r = await appRpc(waiter.client, 'analytics_order_types', { p_from: '2031-04-02', p_to: '2031-04-02' });
      expect(r.error?.message).toBe('FORBIDDEN');
    });
  });
});
