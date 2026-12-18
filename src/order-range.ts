import { McpToolError, NO_DATE, asRecord, asString, inBriefWindow, shiftIsoDate, todayIso } from '@chrischall/mcp-utils';
import { orderDate } from './brief.js';

/**
 * The date range of `eb_my_orders`. Eventbrite filters orders by upcoming/past
 * only (`time_filter`) — no date parameter is documented or captured — so the
 * range is applied here, over every page, on the day the event starts: the
 * same date the brief line prints.
 */
export interface OrderRange {
  start?: string | undefined;
  end?: string | undefined;
}

/** Most pages one ranged call reads; past it the answer is partial and carries the next token. */
export const RANGE_MAX_PAGES = 10;

/** Refuse a range that can hold no day, which would otherwise read as "nothing on". */
export function checkRange({ start, end }: OrderRange): void {
  if (start !== undefined && end !== undefined && start > end) {
    throw new McpToolError(`The range ends (${end}) before it starts (${start}).`, {
      hint: 'Pass start on or before end; both days are included.',
    });
  }
}

/**
 * The `time_filter` a range needs when the caller named none: upcoming orders
 * only when no event in the range can have started yet, otherwise every order,
 * since "today" and "this week" include events that have already ended. The
 * spare day covers an event's zone, or the caller's, being ahead of this
 * server's.
 */
export function rangeTimeFilter({ start }: OrderRange): 'current_future' | undefined {
  if (start === undefined) return undefined;
  return start > shiftIsoDate(todayIso(), 1) ? 'current_future' : undefined;
}

export interface RangedOrders {
  orders: unknown[];
  /** Orders read whose event has no date, so in no range. */
  undated: number;
  /** Whether every page was read. */
  complete: boolean;
  /** Where to resume a partial read. */
  continuation?: string | undefined;
  /** The last page's envelope, as Eventbrite sent it. */
  pagination: unknown;
}

/** Read order pages from `continuation` on, keeping the orders in `range`. */
export async function readOrdersInRange(
  fetchPage: (continuation: string | undefined) => Promise<unknown>,
  range: OrderRange,
  continuation?: string,
): Promise<RangedOrders> {
  const orders: unknown[] = [];
  const seen = new Set<string>(continuation ? [continuation] : []);
  let undated = 0;
  let token = continuation;
  for (let page = 1; ; page++) {
    const data = asRecord(await fetchPage(token));
    for (const order of Array.isArray(data?.orders) ? data.orders : []) {
      const date = orderDate(order);
      if (date === NO_DATE) undated++;
      else if (inBriefWindow(date, range.start, range.end)) orders.push(order);
    }
    const pagination = asRecord(data?.pagination);
    if (pagination?.has_more_items !== true) {
      return { orders, undated, complete: true, pagination };
    }
    const next = asString(pagination.continuation, { trim: true });
    // No usable next token: say the read is partial rather than loop.
    if (!next || seen.has(next)) return { orders, undated, complete: false, pagination };
    if (page === RANGE_MAX_PAGES) {
      return { orders, undated, complete: false, continuation: next, pagination };
    }
    seen.add(next);
    token = next;
  }
}
