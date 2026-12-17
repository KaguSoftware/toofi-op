// Floor reads, shared by the floor screen and the guest inbox (same query keys, same cache).
import { supabase } from '../../lib/supabase';
import { namingOf, type TabNaming } from '../../lib/orderKindLogic';
import type { FloorArea, FloorRow } from './floorLogic';

export async function fetchAreas(): Promise<FloorArea[]> {
  const { data, error } = await supabase
    .from('floor_areas')
    .select('id, name_en, name_ar, sort')
    .order('sort');
  if (error) throw error;
  return (data ?? []) as FloorArea[];
}

export async function fetchStatus(): Promise<FloorRow[]> {
  const { data, error } = await supabase.from('v_floor_status').select('*');
  if (error) throw error;
  return (data ?? []) as unknown as FloorRow[];
}

/** An open takeaway or delivery tab: no table, named by its ticket number. */
export interface AwayTab {
  tabId: string;
  naming: TabNaming;
  customerPhone: string | null;
  waiterId: string;
  waiterName: string | null;
  openedAt: string;
  due: number;
}

export async function fetchAwayTabs(): Promise<AwayTab[]> {
  const { data, error } = await supabase
    .from('v_open_tabs')
    .select('tab_id, kind, ticket_no, customer_name, customer_phone, waiter_id, waiter_name, opened_at, due')
    .in('kind', ['takeaway', 'delivery'])
    .order('opened_at', { ascending: true });
  if (error) throw error;
  return ((data ?? []) as unknown as Record<string, unknown>[]).map((r) => ({
    tabId: String(r.tab_id),
    naming: namingOf(r, null),
    customerPhone: typeof r.customer_phone === 'string' ? r.customer_phone : null,
    waiterId: String(r.waiter_id ?? ''),
    waiterName: typeof r.waiter_name === 'string' ? r.waiter_name : null,
    openedAt: String(r.opened_at),
    due: Number(r.due ?? 0) || 0,
  }));
}
