import {
  BRIEF_MAX,
  asRecord,
  asString,
  briefDate,
  briefLine,
  briefNotes,
  briefResult,
} from '@chrischall/mcp-utils';
import type { CallToolResult } from '@modelcontextprotocol/server';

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

/** One order as a brief line. */
export function orderBriefLine(order: unknown): string {
  const o = obj(order);
  const event = obj(o.event);
  const start = obj(event.start);
  return briefLine({
    title: asString(obj(event.name).text) ?? asString(event.name),
    // `local` is a zone-less wall time, so its date is kept as written.
    date: briefDate(start.local ?? start.utc),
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
  if (partial) {
    const token = asString(page.continuation, { trim: true });
    const next = token && `-- next: continuation=${token}`;
    if (next && next.length <= BRIEF_MAX) lines.push(next);
  }
  // `lines` already carries its notes, so briefResult's own briefNotes pass
  // over this non-empty list adds nothing.
  return briefResult(lines, { whoWrote: WHO_WROTE });
}
