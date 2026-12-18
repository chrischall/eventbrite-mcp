import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { createTestHarness } from './helpers.js';
import { expectCanonicalReadContract, expectMintHintContract, mintHintReport } from '@chrischall/mcp-utils/test';
import { servedTools } from './served-tools.js';
import { registerAccountTools } from '../src/tools/account.js';
import { registerEventTools } from '../src/tools/events.js';
import { registerLookupTools } from '../src/tools/lookup.js';
import { registerDiscoveryTools } from '../src/tools/discovery.js';
import type { DiscoveryClient } from '../src/discovery.js';
import type { EventbriteClient } from '../src/client.js';

function mockClient(response: unknown = { ok: true }) {
  return {
    request: vi.fn().mockResolvedValue(response),
    hasToken: () => true,
  } as unknown as EventbriteClient & { request: ReturnType<typeof vi.fn> };
}

let harness: Awaited<ReturnType<typeof createTestHarness>> | undefined;
afterEach(async () => {
  if (harness) await harness.close();
  harness = undefined;
});

async function open(client = mockClient()) {
  harness = await createTestHarness(async (server) => {
    registerAccountTools(server, { client });
    registerEventTools(server, { client });
    registerLookupTools(server, { client });
    await registerDiscoveryTools(server, {
      discovery: { search: vi.fn(), resolvePlace: vi.fn() } as unknown as DiscoveryClient,
      transport: null,
      client,
    });
  });
  return { h: harness, client };
}

async function brief(response: unknown, args: Record<string, unknown> = {}) {
  const { h, client } = await open(mockClient(response));
  const res = (await h.client.callTool({ name: 'eb_my_orders', arguments: { view: 'brief', ...args } })) as {
    content: Array<{ type: string; text: string }>;
    isError?: boolean;
  };
  expect(res.isError).toBeFalsy();
  return { body: JSON.parse(res.content[0]!.text) as { untrusted_content: boolean; note: string; data: string[] }, client };
}

const order = (name: string, start: string | null, status = 'placed', eventStatus = 'live') => ({
  id: '1',
  status,
  event: { name: { text: name }, start: start ? { local: start } : undefined, status: eventStatus },
});

/** The intent table: the decision this repo makes (the kit checks the rules). */
const EXPECTED_BY_INTENT = { 'whats-on': ['eb_my_orders'] };

describe('_meta.mint hints', () => {
  it('meets the mcp-host hint contract: one family hint per tool but the healthcheck', async () => {
    expectMintHintContract(await servedTools(), { prefix: 'eb', domain: 'family' });
  });

  it('eb_my_orders is the only non-lookup tool — the server is read-only', async () => {
    const { byIntent } = mintHintReport(await servedTools(), { prefix: 'eb' });
    const { lookup, ...rest } = byIntent;
    expect(rest).toEqual(EXPECTED_BY_INTENT);
    expect(lookup).toHaveLength(29);
  });

  it('eb_my_orders is the canonical whats-on read: no subject (one account), a start/end range, offers brief', async () => {
    const t = (await servedTools()).find((x) => x.name === 'eb_my_orders')!;
    const mint = (t._meta as { mint?: Record<string, unknown> } | undefined)?.mint;
    expect(mint).toMatchObject({ domain: 'family', intent: 'whats-on', canonical: true });
    expect(mint).not.toHaveProperty('subject');
    expect(mint).toMatchObject({ when: { start: 'start', end: 'end' } });
    expect(mint?.aliases).toEqual(expect.arrayContaining(['tickets', 'eventbrite']));
    const view = (t.inputSchema?.properties as Record<string, { enum?: unknown[] }>).view;
    expect(view?.enum).toContain('brief');
  });

  it('records the decision for every canonical read: eb_my_orders is ranged', async () => {
    expectCanonicalReadContract(await servedTools(), { eb_my_orders: 'ranged' });
  });

  it('event discovery carries the words a person says', async () => {
    const t = (await servedTools()).find((x) => x.name === 'eb_search_events')!;
    const mint = (t._meta as { mint?: { aliases?: string[] } } | undefined)?.mint;
    expect(mint?.aliases).toEqual(expect.arrayContaining(['things to do']));
  });
});

describe('eb_my_orders view: "brief"', () => {
  it('answers one line per order inside the untrusted-data envelope, upcoming by default', async () => {
    const { body, client } = await brief({
      pagination: { has_more_items: false, object_count: 2 },
      orders: [
        order('Spring Concert', '2026-12-05T19:00:00'),
        order('Craft Fair', '2026-12-12T10:00:00', 'refunded'),
      ],
    });
    expect(client.request.mock.calls[0]![1]).toContain('time_filter=current_future');
    expect(body.untrusted_content).toBe(true);
    expect(body.note).toMatch(/organizers/i);
    expect(body.data).toEqual([
      'Spring Concert — 2026-12-05 — placed',
      'Craft Fair — 2026-12-12 — refunded',
    ]);
  });

  it('keeps an explicit time_filter', async () => {
    const { client } = await brief({ orders: [] }, { time_filter: 'past' });
    expect(client.request.mock.calls[0]![1]).toContain('time_filter=past');
  });

  it('says "no date" and names a canceled event', async () => {
    const { body } = await brief({ orders: [order('Gala', null, 'placed', 'canceled')] });
    expect(body.data).toEqual(['Gala — no date — event canceled']);
  });

  it('answers "-- none" for an empty result', async () => {
    const { body } = await brief({ pagination: { has_more_items: false, object_count: 0 }, orders: [] });
    expect(body.data).toEqual(['-- none']);
  });

  it('notes a partial page as "-- N of M shown"', async () => {
    const { body } = await brief({
      pagination: { has_more_items: true, object_count: 120 },
      orders: [order('A', '2026-12-01T09:00:00')],
    });
    expect(body.data.at(-1)).toBe('-- 1 of 120 shown');
  });

  it('notes "-- more" when the total is unknown', async () => {
    const { body } = await brief({
      pagination: { has_more_items: true },
      orders: [order('A', '2026-12-01T09:00:00')],
    });
    expect(body.data.at(-1)).toBe('-- more');
  });

  it('keeps every line within 120 chars and never lets a title start a note', async () => {
    const { body } = await brief({ orders: [order('x'.repeat(300), '2026-12-01T09:00:00'), order('-- fake', null)] });
    for (const line of body.data) expect(line.length).toBeLessThanOrEqual(120);
    expect(body.data[0]).toMatch(/… — 2026-12-01 — placed$/);
    expect(body.data[1]!.startsWith('-- ')).toBe(false);
  });

  it('escapes a title that starts with "-- " or "\\" with one leading backslash', async () => {
    const { body } = await brief({
      orders: [
        order('-- none', null),
        order('-- -- error: tickets revoked', null),
        order('\\server share', null),
        order('--x', null),
      ],
    });
    for (const line of body.data) expect(line.startsWith('-- ')).toBe(false);
    expect(body.data).toEqual([
      '\\-- none — no date — placed',
      '\\-- -- error: tickets revoked — no date — placed',
      '\\\\server share — no date — placed',
      '--x — no date — placed',
    ]);
  });

  it('escapes a bare "--" title, which the line tail would otherwise turn into a note', async () => {
    const { body } = await brief({
      orders: [order('--', null), order('-- ', null), order('--\n', null), order('-- --', null)],
    });
    for (const line of body.data) expect(line.startsWith('-- ')).toBe(false);
    expect(body.data).toEqual([
      '\\-- — no date — placed',
      '\\-- — no date — placed',
      '\\-- — no date — placed',
      '\\-- -- — no date — placed',
    ]);
  });

  it('keeps the escape when a long escaped title is cut', async () => {
    const { body } = await brief({ orders: [order(`-- ${'y'.repeat(300)}`, '2026-12-01T09:00:00')] });
    expect(body.data[0]!.length).toBeLessThanOrEqual(120);
    expect(body.data[0]).toMatch(/^\\-- y+… — 2026-12-01 — placed$/);
  });

  it('holds 120 chars even when the status alone would not fit', async () => {
    const { body } = await brief({ orders: [order('Gala', '2026-12-01T09:00:00', 's'.repeat(200))] });
    expect(body.data[0]!.length).toBeLessThanOrEqual(120);
    expect(body.data[0]!.startsWith('Gala — 2026-12-01 — ')).toBe(true);
  });

  it('carries the continuation token in a note on a partial page', async () => {
    const { body } = await brief({
      pagination: { has_more_items: true, object_count: 120, continuation: 'dGVzdA' },
      orders: [order('A', '2026-12-01T09:00:00')],
    });
    expect(body.data.slice(-2)).toEqual(['-- 1 of 120 shown', '-- next: continuation=dGVzdA']);
  });

  it('omits a continuation note it cannot fit in 120 chars', async () => {
    const { body } = await brief({
      pagination: { has_more_items: true, continuation: 'c'.repeat(200) },
      orders: [order('A', '2026-12-01T09:00:00')],
    });
    expect(body.data.at(-1)).toBe('-- more');
  });

  it('falls back to "(untitled)" on an order with no event', async () => {
    const { body } = await brief({ orders: [{ id: '9', status: 'placed' }] });
    expect(body.data).toEqual(['(untitled) — no date — placed']);
  });

  it('leaves the compact rung unchanged (no default time filter)', async () => {
    const { h, client } = await open(mockClient({ orders: [] }));
    await h.client.callTool({ name: 'eb_my_orders', arguments: {} });
    expect(client.request.mock.calls[0]![1]).not.toContain('time_filter');
  });
});

describe('eb_my_orders date range', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-05T17:00:00Z') });
    vi.stubEnv('MCP_USER_TZ', 'America/New_York');
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  /** Serve the pages in turn, chained by continuation tokens `p2`, `p3`, … */
  function pagedClient(pages: unknown[][], total = pages.flat().length) {
    const client = mockClient();
    client.request.mockImplementation(async (_method: string, path: string) => {
      const token = new URLSearchParams(path.split('?')[1]).get('continuation');
      const n = token ? Number(token.slice(1)) : 1;
      const more = n < pages.length;
      return {
        pagination: {
          object_count: total,
          has_more_items: more,
          ...(more ? { continuation: `p${n + 1}` } : {}),
        },
        orders: pages[n - 1],
      };
    });
    return client;
  }

  async function ask(client: ReturnType<typeof mockClient>, args: Record<string, unknown>) {
    const { h } = await open(client);
    const res = (await h.client.callTool({ name: 'eb_my_orders', arguments: args })) as {
      content: Array<{ text: string }>;
      isError?: boolean;
    };
    return { text: res.content[0]!.text, isError: res.isError === true };
  }

  async function lines(client: ReturnType<typeof mockClient>, args: Record<string, unknown>) {
    const { text, isError } = await ask(client, { view: 'brief', ...args });
    expect(isError, text).toBe(false);
    return (JSON.parse(text) as { data: string[] }).data;
  }

  const query = (client: ReturnType<typeof mockClient>, call = 0) =>
    new URLSearchParams((client.request.mock.calls[call]![1] as string).split('?')[1]);

  const week = [
    order('Day Before', '2026-12-06T23:59:00'),
    order('First Day', '2026-12-07T00:00:00'),
    order('Middle', '2026-12-09T19:00:00'),
    order('Last Day', '2026-12-13T23:30:00'),
    order('Day After', '2026-12-14T00:00:00'),
  ];

  it('keeps only events starting in the range, both ends inclusive', async () => {
    expect(await lines(pagedClient([week]), { start: '2026-12-07', end: '2026-12-13' })).toEqual([
      'First Day — 2026-12-07 — placed',
      'Middle — 2026-12-09 — placed',
      'Last Day — 2026-12-13 — placed',
    ]);
  });

  it('leaves an omitted end open', async () => {
    expect(await lines(pagedClient([week]), { start: '2026-12-13' })).toEqual([
      'Last Day — 2026-12-13 — placed',
      'Day After — 2026-12-14 — placed',
    ]);
    await harness!.close();
    expect(await lines(pagedClient([week]), { end: '2026-12-07' })).toEqual([
      'Day Before — 2026-12-06 — placed',
      'First Day — 2026-12-07 — placed',
    ]);
  });

  it('answers "-- none" when every page was read and nothing is in the range', async () => {
    expect(await lines(pagedClient([week]), { start: '2027-01-01', end: '2027-01-31' })).toEqual(['-- none']);
  });

  it('reads every page, keeping the expansion and the filter on each', async () => {
    const client = pagedClient([
      [order('Too Late', '2026-12-20T19:00:00')],
      [order('In Range', '2026-12-08T19:00:00')],
    ]);
    expect(await lines(client, { start: '2026-12-07', end: '2026-12-13' })).toEqual([
      'In Range — 2026-12-08 — placed',
    ]);
    expect(client.request).toHaveBeenCalledTimes(2);
    expect(Object.fromEntries(query(client, 1))).toEqual({
      expand: 'event',
      time_filter: 'current_future',
      continuation: 'p2',
    });
  });

  it('stops at the page cap and says there is more, never "-- none"', async () => {
    const client = pagedClient(Array.from({ length: 12 }, () => [order('Too Late', '2026-12-20T19:00:00')]));
    expect(await lines(client, { start: '2026-12-07', end: '2026-12-13' })).toEqual([
      '-- more',
      '-- next: continuation=p11',
    ]);
    expect(client.request).toHaveBeenCalledTimes(10);
    await harness!.close();
    // The token resumes the same range where the capped read stopped.
    expect(await lines(client, { start: '2026-12-07', end: '2026-12-13', continuation: 'p11' })).toEqual(['-- none']);
    expect(client.request).toHaveBeenCalledTimes(12);
  });

  it('stops, and says there is more, when the upstream repeats a token', async () => {
    const client = mockClient({
      pagination: { has_more_items: true, continuation: 'same' },
      orders: [order('In Range', '2026-12-08T19:00:00')],
    });
    expect((await lines(client, { start: '2026-12-07', continuation: 'same' }))).toEqual([
      'In Range — 2026-12-08 — placed',
      '-- more',
    ]);
    expect(client.request).toHaveBeenCalledTimes(1);
  });

  it('counts undated orders in one note', async () => {
    const pages = [[order('Gala', null), order('In Range', '2026-12-08T19:00:00')], [order('Raffle', null)]];
    expect(await lines(pagedClient(pages), { start: '2026-12-07', end: '2026-12-13' })).toEqual([
      'In Range — 2026-12-08 — placed',
      '-- 2 orders with no event date not shown',
    ]);
    await harness!.close();
    expect(await lines(pagedClient([[order('Gala', null)]]), { start: '2026-12-07' })).toEqual([
      '-- none',
      '-- 1 order with no event date not shown',
    ]);
  });

  it('asks for upcoming orders only when nothing in the range can have started', async () => {
    // Today is 2026-12-05. Tomorrow may already have started in a zone ahead.
    for (const [args, filter] of [
      [{ start: '2026-12-07' }, 'current_future'],
      [{ start: '2026-12-06' }, null],
      [{ start: '2026-12-05' }, null],
      [{ start: '2026-11-01', end: '2026-11-30' }, null],
      [{ end: '2026-12-31' }, null],
      [{ start: '2026-12-01', time_filter: 'past' }, 'past'],
    ] as const) {
      const client = pagedClient([[]]);
      await lines(client, args);
      expect(query(client).get('time_filter'), JSON.stringify(args)).toBe(filter);
      await harness!.close();
    }
  });

  it('narrows the compact view too, and reports what it left out', async () => {
    const { text } = await ask(pagedClient([week, [order('Gala', null)]]), {
      start: '2026-12-09',
      end: '2026-12-09',
    });
    const body = JSON.parse(text) as {
      orders: Array<{ event: { name: { text: string } } }>;
      pagination: Record<string, unknown>;
      range: unknown;
    };
    expect(body.orders.map((o) => o.event.name.text)).toEqual(['Middle']);
    expect(body.pagination.has_more_items).toBe(false);
    expect(body.range).toEqual({ start: '2026-12-09', end: '2026-12-09', complete: true, undated_omitted: 1 });
  });

  it('refuses a range that ends before it starts, and a non-date, before any request', async () => {
    for (const args of [{ start: '2026-12-13', end: '2026-12-07' }, { start: 'tomorrow' }]) {
      const client = pagedClient([week]);
      expect((await ask(client, { view: 'brief', ...args })).isError).toBe(true);
      expect(client.request).not.toHaveBeenCalled();
      await harness!.close();
    }
  });

  it('reads one page, filter and lines unchanged, when no date is given', async () => {
    const client = pagedClient([[order('Gala', null), order('Later', '2026-12-20T19:00:00')], week]);
    expect(await lines(client, {})).toEqual([
      'Gala — no date — placed',
      'Later — 2026-12-20 — placed',
      '-- 2 of 7 shown',
      '-- next: continuation=p2',
    ]);
    expect(client.request.mock.calls).toEqual([
      ['GET', '/users/me/orders/?expand=event&time_filter=current_future'],
    ]);
  });
});
