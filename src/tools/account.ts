import { z } from 'zod';
import { briefWindowParams } from '@chrischall/mcp-utils';
import type { McpServer } from '@modelcontextprotocol/server';
import { viewArg, viewResponse } from '../view.js';
import type { EventbriteClient } from '../client.js';
import { enc, qs, schemaContinuation } from './params.js';
import { LOOKUP_META, TICKET_ALIASES, familyMeta } from './hints.js';
import { ordersBrief, rangedOrdersBrief } from '../brief.js';
import { checkRange, rangeTimeFilter, readOrdersInRange } from '../order-range.js';

/**
 * Account-side tools on the documented API (`eventbriteapi.com/v3`, bearer
 * token). Transport-neutral: a hosted deployment registers these with a
 * per-user client.
 */
export function registerAccountTools(server: McpServer, deps: { client: EventbriteClient }): void {
  const { client } = deps;

  server.registerTool(
    'eb_me',
    {
      description: "Get the authenticated Eventbrite user's profile (id, name, primary email).",
      inputSchema: z.object({
        view: viewArg(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: true },
      _meta: LOOKUP_META,
    },
    async ({ view }) => {
      const data = await client.request('GET', '/users/me/');
      return viewResponse(view, data);
    },
  );

  server.registerTool(
    'eb_my_orders',
    {
      description:
        "List the authenticated user's ticket orders (attendee side), with the event expanded. time_filter narrows to upcoming or past events. " +
        'start/end (YYYY-MM-DD, both inclusive, either optional) keep only orders whose event starts in that range, on the event\'s own local date, reading up to 10 pages; ' +
        'a range includes events already over unless time_filter says otherwise, and orders with no event date are counted, not listed. ' +
        'view:"brief" answers one line per order — event name — start date (YYYY-MM-DD) or "no date" — order status — inside the untrusted-data envelope, ' +
        'upcoming orders only unless time_filter or a date range says otherwise; a partial page ends with a "-- next: continuation=<token>" note to pass back as continuation.',
      annotations: { readOnlyHint: true, openWorldHint: true },
      _meta: familyMeta('whats-on', {
        canonical: true,
        when: { start: 'start', end: 'end' },
        aliases: TICKET_ALIASES,
      }),
      inputSchema: z.object({
        view: z
          .enum(['compact', 'full', 'brief'])
          .optional()
          .describe(
            'compact (default) strips image/avatar URLs; "full" returns Eventbrite\'s payload untouched; ' +
              '"brief" returns one line per order: event name — start or "no date" — status (upcoming by default).',
          ),
        time_filter: z
          .enum(['all', 'current_future', 'past'])
          .optional()
          .describe('Filter orders by event time (default all; current_future under view:"brief" with no date range)'),
        ...briefWindowParams(),
        continuation: schemaContinuation,
      }),
    },
    async ({ time_filter, start, end, continuation, view }) => {
      const ranged = start !== undefined || end !== undefined;
      const range = { start, end };
      if (ranged) checkRange(range);
      const fallback = ranged ? rangeTimeFilter(range) : view === 'brief' ? 'current_future' : undefined;
      const filter = time_filter ?? fallback;
      const fetchPage = (token: string | undefined) => {
        const params = new URLSearchParams({ expand: 'event' });
        if (filter) params.set('time_filter', filter);
        if (token) params.set('continuation', token);
        return client.request('GET', `/users/me/orders/?${params}`);
      };
      if (ranged) {
        const read = await readOrdersInRange(fetchPage, range, continuation);
        if (view === 'brief') return rangedOrdersBrief(read);
        return viewResponse(view, {
          orders: read.orders,
          pagination: read.pagination,
          range: { ...range, complete: read.complete, undated_omitted: read.undated },
        });
      }
      const data = await fetchPage(continuation);
      if (view === 'brief') return ordersBrief(data);
      return viewResponse(view, data);
    },
  );

  server.registerTool(
    'eb_my_organizations',
    {
      description:
        'List the organizations the authenticated user belongs to (organizer side). Use the returned org id with eb_org_events / eb_org_attendees / eb_org_orders.',
      annotations: { readOnlyHint: true, openWorldHint: true },
      _meta: LOOKUP_META,
      inputSchema: z.object({
        view: viewArg(),
        continuation: schemaContinuation,
      }),
    },
    async ({ continuation, view }) => {
      const params = new URLSearchParams();
      if (continuation) params.set('continuation', continuation);
      const data = await client.request('GET', `/users/me/organizations/${qs(params)}`);
      return viewResponse(view, data);
    },
  );

  server.registerTool(
    'eb_org_events',
    {
      description: "List an organization's events (as organizer), optionally filtered by status.",
      annotations: { readOnlyHint: true, openWorldHint: true },
      _meta: LOOKUP_META,
      inputSchema: z.object({
        view: viewArg(),
        org_id: z.string().describe('Organization id (from eb_my_organizations)'),
        status: z
          .enum(['all', 'live', 'draft', 'started', 'ended', 'completed', 'canceled'])
          .optional()
          .describe('Event status filter (default all)'),
        order_by: z.enum(['start_asc', 'start_desc', 'created_asc', 'created_desc']).optional(),
        continuation: schemaContinuation,
      }),
    },
    async ({ org_id, status, order_by, continuation, view }) => {
      const params = new URLSearchParams();
      if (status) params.set('status', status);
      if (order_by) params.set('order_by', order_by);
      if (continuation) params.set('continuation', continuation);
      const data = await client.request(
        'GET',
        `/organizations/${enc(org_id)}/events/${qs(params)}`,
      );
      return viewResponse(view, data);
    },
  );

  server.registerTool(
    'eb_org_attendees',
    {
      description: "List attendees across an organization's events (organizer side).",
      annotations: { readOnlyHint: true, openWorldHint: true },
      _meta: LOOKUP_META,
      inputSchema: z.object({
        view: viewArg(),
        org_id: z.string().describe('Organization id (from eb_my_organizations)'),
        status: z
          .enum(['attending', 'not_attending', 'unpaid'])
          .optional()
          .describe('Attendee status filter'),
        continuation: schemaContinuation,
      }),
    },
    async ({ org_id, status, continuation, view }) => {
      const params = new URLSearchParams();
      if (status) params.set('status', status);
      if (continuation) params.set('continuation', continuation);
      const data = await client.request(
        'GET',
        `/organizations/${enc(org_id)}/attendees/${qs(params)}`,
      );
      return viewResponse(view, data);
    },
  );

  server.registerTool(
    'eb_org_orders',
    {
      description: "List orders across an organization's events (organizer side).",
      annotations: { readOnlyHint: true, openWorldHint: true },
      _meta: LOOKUP_META,
      inputSchema: z.object({
        view: viewArg(),
        org_id: z.string().describe('Organization id (from eb_my_organizations)'),
        continuation: schemaContinuation,
      }),
    },
    async ({ org_id, continuation, view }) => {
      const params = new URLSearchParams();
      if (continuation) params.set('continuation', continuation);
      const data = await client.request(
        'GET',
        `/organizations/${enc(org_id)}/orders/${qs(params)}`,
      );
      return viewResponse(view, data);
    },
  );

  // Simple org-scoped collections: same shape, same pagination, different noun.
  const orgCollections = [
    ['eb_org_venues', 'venues', "List an organization's saved venues (name, address, geo)."],
    [
      'eb_org_discounts',
      'discounts',
      "List an organization's discount and access codes, including their usage limits.",
    ],
    [
      'eb_org_ticket_groups',
      'ticket_groups',
      "List an organization's ticket groups (ticket classes bundled across events).",
    ],
    [
      'eb_org_webhooks',
      'webhooks',
      "List an organization's registered webhooks and the actions they subscribe to.",
    ],
  ] as const;

  for (const [name, noun, description] of orgCollections) {
    server.registerTool(
      name,
      {
        description,
        annotations: { readOnlyHint: true, openWorldHint: true },
        _meta: LOOKUP_META,
        inputSchema: z.object({
          org_id: z.string().describe('Organization id (from eb_my_organizations)'),
          continuation: schemaContinuation,
          view: viewArg(),
        }),
      },
      async ({ org_id, continuation, view }) => {
        const params = new URLSearchParams();
        if (continuation) params.set('continuation', continuation);
        return viewResponse(
          view,
          await client.request('GET', `/organizations/${enc(org_id)}/${noun}/${qs(params)}`),
        );
      },
    );
  }

  server.registerTool(
    'eb_org_report',
    {
      description:
        "Run an organization's sales or attendees report — the aggregated analytics behind its events, optionally windowed by date.",
      annotations: { readOnlyHint: true, openWorldHint: true },
      _meta: LOOKUP_META,
      inputSchema: z.object({
        org_id: z.string().describe('Organization id (from eb_my_organizations)'),
        kind: z.enum(['sales', 'attendees']).describe('Which report to run'),
        start_date: z.string().optional().describe('ISO date lower bound (YYYY-MM-DD)'),
        end_date: z.string().optional().describe('ISO date upper bound (YYYY-MM-DD)'),
        event_status: z.enum(['live', 'started', 'ended', 'completed', 'canceled']).optional(),
        group_by: z
          .string()
          .optional()
          .describe("Grouping dimension, e.g. 'event', 'day', 'ticket_class'"),
        continuation: schemaContinuation,
        view: viewArg(),
      }),
    },
    async ({ org_id, kind, start_date, end_date, event_status, group_by, continuation, view }) => {
      const params = new URLSearchParams();
      if (start_date) params.set('start_date', start_date);
      if (end_date) params.set('end_date', end_date);
      if (event_status) params.set('event_status', event_status);
      if (group_by) params.set('group_by', group_by);
      if (continuation) params.set('continuation', continuation);
      return viewResponse(
        view,
        await client.request('GET', `/organizations/${enc(org_id)}/reports/${kind}/${qs(params)}`),
      );
    },
  );
}
