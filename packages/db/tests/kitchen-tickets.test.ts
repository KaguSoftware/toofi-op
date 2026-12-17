/**
 * Kitchen and bar tickets (20261217+): Send makes one ticket per station, a till
 * claims and prints them once, a failed print is retried, a manager can reprint,
 * printer addresses stay on the restaurant network, and ticket_print_status reports
 * a printer that has stopped. Role gates are in rls-matrix.ts.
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
  type TestStaff,
} from './helpers';
import { addItems, makeMenu, openFreshDay, openTab, type Menu } from './money-fixtures';

const up = await stackAvailable();

interface Claimed {
  id: string;
  station: 'kitchen' | 'bar';
  table_label: string | null;
  order_kind: 'dine_in' | 'takeaway' | 'delivery';
  ticket_no: number | null;
  customer_name: string | null;
  placed_by: string;
  lines: { qty: number; name_en: string; note: string | null; modifiers: { name_en: string }[] }[];
  reprints: number;
  printer: { host: string; port: number };
}

interface StationStatus {
  station: 'kitchen' | 'bar';
  printer_set: boolean;
  waiting: number;
  stuck: number;
  last_error: string | null;
}

describe.skipIf(!up)('kitchen and bar tickets', () => {
  let manager: TestStaff;
  let waiter: TestStaff;
  let menu: Menu;

  async function claim(device: string): Promise<Claimed[]> {
    const { data, error } = await appRpc(waiter.client, 'claim_kitchen_tickets', { p_device: device });
    if (error) throw new Error(`claim failed: ${error.message}`);
    return data as Claimed[];
  }

  async function status(): Promise<StationStatus[]> {
    const { data, error } = await appRpc(waiter.client, 'ticket_print_status');
    if (error) throw new Error(`status failed: ${error.message}`);
    return data as StationStatus[];
  }

  beforeAll(async () => {
    manager = await createStaffOfRole('manager');
    waiter = await createStaffOfRole('waiter');
    menu = await makeMenu();
    await openFreshDay(manager);
    // Tea prints at the bar; burger and steak stay in the kitchen.
    const [bar] = await sql<{ id: string }>(
      `insert into menu_categories (name_en, name_ar, print_station) values ('Drinks kt', 'Drinks kt', 'bar') returning id`,
    );
    await sql(`update menu_items set category_id = $1 where id = $2`, [bar!.id, menu.tea]);
    for (const [station, host] of [
      ['kitchen', '192.168.77.10'],
      ['bar', '192.168.77.11'],
    ]) {
      const { error } = await appRpc(manager.client, 'set_ticket_printer', {
        p_station: station,
        p_host: host,
        p_port: 9100,
      });
      expect(error).toBeNull();
    }
  });

  afterAll(async () => {
    await sql(`delete from ticket_printers where host like '192.168.77.%'`);
    await cleanupStaff();
    await endDb();
  });

  /** Tickets from earlier test files would be claimed first; mark them done. */
  async function clearQueue() {
    await sql(`update kitchen_tickets set printed_at = now(), printed_by = 'TEST' where printed_at is null`);
  }

  it('a takeaway ticket carries its number and the customer name, with no table', async () => {
    await clearQueue();
    const { data, error } = await appRpc(waiter.client, 'open_takeaway_tab', {
      p_kind: 'takeaway',
      p_customer_name: 'Omar',
      p_customer_phone: null,
      p_delivery_address: null,
      p_idempotency_key: testIdemKey('kt_away'),
    });
    expect(error).toBeNull();
    const opened = data as { tab_id: string; ticket_no: number };
    await addItems(waiter, opened.tab_id, [{ menu_item_id: menu.burger, qty: 1 }]);
    const got = (await claim('TILL-T1')).filter((t) => t.station === 'kitchen');
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({
      table_label: null,
      order_kind: 'takeaway',
      ticket_no: opened.ticket_no,
      customer_name: 'Omar',
    });
    await clearQueue();
  });

  it('Send makes one ticket per station with the lines, the table and the waiter', async () => {
    await clearQueue();
    const tab = await openTab(waiter);
    await addItems(waiter, tab, [
      { menu_item_id: menu.burger, qty: 2, note: 'no onion' },
      { menu_item_id: menu.steak, qty: 1, modifier_ids: [menu.mod.wellDone] },
      { menu_item_id: menu.tea, qty: 3 },
    ]);
    const rows = await sql<{ station: string; lines: Claimed['lines'] }>(
      `select station, lines from kitchen_tickets where tab_id = $1 order by station`,
      [tab],
    );
    expect(rows.map((r) => r.station).sort()).toEqual(['bar', 'kitchen']);
    const kitchen = rows.find((r) => r.station === 'kitchen')!;
    expect(kitchen.lines).toHaveLength(2);
    expect(kitchen.lines.find((l) => l.name_en === 'Burger')).toMatchObject({ qty: 2, note: 'no onion' });
    expect(kitchen.lines.find((l) => l.name_en === 'Steak')!.modifiers.map((m) => m.name_en)).toEqual(['Well done']);
    const bar = rows.find((r) => r.station === 'bar')!;
    expect(bar.lines).toEqual([expect.objectContaining({ qty: 3, name_en: 'Tea' })]);

    const got = await claim('TILL-T1');
    expect(got.map((t) => t.station).sort()).toEqual(['bar', 'kitchen']);
    expect(got.find((t) => t.station === 'bar')!.printer).toEqual({ host: '192.168.77.11', port: 9100 });
    expect(got[0]!.placed_by.length).toBeGreaterThan(0);
    for (const t of got) {
      const { data } = await appRpc(waiter.client, 'finish_kitchen_ticket', {
        p_ticket_id: t.id,
        p_device: 'TILL-T1',
        p_error: null,
      });
      expect(data).toEqual({ ok: true });
    }
    expect(await claim('TILL-T1')).toEqual([]);
  });

  it('only one till gets a ticket, and a failed print is tried again after the lease', async () => {
    await clearQueue();
    const tab = await openTab(waiter);
    await addItems(waiter, tab, [{ menu_item_id: menu.burger, qty: 1 }]);

    const first = await claim('TILL-T1');
    expect(first).toHaveLength(1);
    expect(await claim('TILL-T2')).toEqual([]);

    const wrong = await appRpc(waiter.client, 'finish_kitchen_ticket', {
      p_ticket_id: first[0]!.id,
      p_device: 'TILL-T2',
      p_error: null,
    });
    expect(wrong.data).toEqual({ ok: false });

    await appRpc(waiter.client, 'finish_kitchen_ticket', {
      p_ticket_id: first[0]!.id,
      p_device: 'TILL-T1',
      p_error: 'printer did not answer',
    });
    const kitchen = (await status()).find((s) => s.station === 'kitchen')!;
    expect(kitchen.waiting).toBe(1);
    expect(kitchen.last_error).toBe('printer did not answer');

    await sql(`update kitchen_tickets set claimed_at = now() - interval '20 seconds' where id = $1`, [first[0]!.id]);
    const again = await claim('TILL-T2');
    expect(again.map((t) => t.id)).toEqual([first[0]!.id]);
  });

  it('a ticket waiting over a minute counts as stuck', async () => {
    await sql(
      `update kitchen_tickets set created_at = now() - interval '2 minutes' where printed_at is null and station = 'kitchen'`,
    );
    const kitchen = (await status()).find((s) => s.station === 'kitchen')!;
    expect(kitchen.stuck).toBeGreaterThan(0);
  });

  it('a manager reprint puts the ticket back in the queue marked as a reprint', async () => {
    await clearQueue();
    const [t] = await sql<{ id: string }>(`select id from kitchen_tickets order by created_at desc limit 1`);
    const { error } = await appRpc(manager.client, 'reprint_kitchen_ticket', { p_ticket_id: t!.id });
    expect(error).toBeNull();
    const got = await claim('TILL-T1');
    expect(got.find((x) => x.id === t!.id)!.reprints).toBe(1);
    const [audit] = await sql<{ n: number }>(
      `select count(*)::int as n from audit_log where action = 'kitchen_ticket.reprint' and entity_id = $1`,
      [t!.id],
    );
    expect(audit!.n).toBe(1);
  });

  it('printer addresses must be on the restaurant network', async () => {
    for (const host of ['8.8.8.8', '999.1.1.1', 'printer.local']) {
      const { error } = await appRpc(manager.client, 'set_ticket_printer', {
        p_station: 'bar',
        p_host: host,
        p_port: 9100,
      });
      expect(error?.message).toBe('INVALID_PRINTER');
    }
  });

  it('a station with no printer is reported and its tickets wait', async () => {
    await clearQueue();
    await appRpc(manager.client, 'set_ticket_printer', { p_station: 'bar', p_host: '', p_port: 9100 });
    const bar = (await status()).find((s) => s.station === 'bar')!;
    expect(bar.printer_set).toBe(false);
    const tab = await openTab(waiter);
    await addItems(waiter, tab, [{ menu_item_id: menu.tea, qty: 1 }]);
    expect(await claim('TILL-T1')).toEqual([]);
    await appRpc(manager.client, 'set_ticket_printer', { p_station: 'bar', p_host: '192.168.77.11', p_port: 9100 });
    expect((await claim('TILL-T1')).map((t) => t.station)).toEqual(['bar']);
  });

  it('a category moves between kitchen and bar', async () => {
    const [row] = await sql<{ category_id: string }>(`select category_id from menu_items where id = $1`, [menu.burger]);
    const { error } = await appRpc(manager.client, 'set_menu_category_station', {
      p_category_id: row!.category_id,
      p_station: 'bar',
    });
    expect(error).toBeNull();
    const [cat] = await sql<{ print_station: string }>(`select print_station from menu_categories where id = $1`, [
      row!.category_id,
    ]);
    expect(cat!.print_station).toBe('bar');
  });
});
