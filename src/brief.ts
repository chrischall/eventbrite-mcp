import {
  BRIEF_MAX,
  BRIEF_MORE,
  BRIEF_NONE,
  asRecord,
  asString,
  briefDate,
  briefLine,
  briefNote,
  briefNotes,
  briefResult,
} from '@chrischall/mcp-utils';
import type { CallToolResult } from '@modelcontextprotocol/server';
import type { RangedOrders } from './order-range.js';

/**
 * The `view: "brief"` rung (mcp-host context-groups contract) for
 * `eb_my_orders`: one line per order, `event name — <YYYY-MM-DD | no date> —
 * <status>`, built by `@chrischall/mcp-utils`' `briefLine` (escaping, the
 * 120-char bound, title-first cutting) and wrapped by `briefResult` in the
 * untrusted-data envelope, since event names are written by organizers.
 *
 * The one thing beyond the shared contract: a partial page ends with a
 * `-- next: continuation=<token>` note (when it fits in 120 chars) so a brief
 * caller can page on by passing that token back as `continuation`.
 */
const WHO_WROTE = 'Event names are written by the events’ organizers.';

const obj = (v: unknown): Record<string, unknown> => asRecord(v) ?? {};

/**
 * The day an order's event starts, or `no date`. `local` is a zone-less wall
 * time, so its date is kept as written. The brief line prints this and a date
 * range filters on it, so the two cannot disagree.
 */
export function orderDate(order: unknown): string {
  const start = obj(obj(obj(order).event).start);
  return briefDate(start.local ?? start.utc);
}

/** The note carrying the next page's token, when it fits whole. */
function nextNote(continuation: unknown): string[] {
  const token = asString(continuation, { trim: true });
  const next = token && `-- next: continuation=${token}`;
  return next && next.length <= BRIEF_MAX ? [next] : [];
}

/** One order as a brief line. */
export function orderBriefLine(order: unknown): string {
  const o = obj(order);
  const event = obj(o.event);
  return briefLine({
    title: asString(obj(event.name).text) ?? asString(event.name),
    date: orderDate(order),
    status: event.status === 'canceled' ? 'event canceled' : (asString(o.status) ?? 'unknown'),
  });
}

/** The brief answer for an `/users/me/orders/` page. */
export function ordersBrief(data: unknown): CallToolResult {
  const d = obj(data);
  const orders = Array.isArray(d.orders) ? d.orders : [];
  const page = obj(d.pagination);
  const partial = page.has_more_items === true && orders.length > 0;
  const total = typeof page.object_count === 'number' ? page.object_count : undefined;
  const lines = briefNotes(
    orders.map(orderBriefLine),
    partial ? { more: true, ...(total !== undefined ? { total } : {}) } : {},
  );
  if (partial) lines.push(...nextNote(page.continuation));
  // `lines` already carries its notes, so briefResult's own briefNotes pass
  // over this non-empty list adds nothing.
  return briefResult(lines, { whoWrote: WHO_WROTE });
}

/**
 * The brief answer for a date range, read over many pages. A partial read says
 * `-- more`, not `-- N of M shown`: Eventbrite's total counts every order, not
 * the ones in the range. It never says `-- none`, which it cannot know.
 */
export function rangedOrdersBrief({ orders, undated, complete, continuation }: RangedOrders): CallToolResult {
  const lines = orders.map(orderBriefLine);
  if (complete && lines.length === 0) lines.push(BRIEF_NONE);
  if (undated > 0) {
    lines.push(briefNote(`${undated} order${undated === 1 ? '' : 's'} with no event date not shown`));
  }
  if (!complete) lines.push(BRIEF_MORE, ...nextNote(continuation));
  return briefResult(lines, { whoWrote: WHO_WROTE });
}
