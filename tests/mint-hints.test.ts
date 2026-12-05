import { describe, it, expect, vi, afterEach } from 'vitest';
import { createTestHarness } from './helpers.js';
import { expectMintHintContract, mintHintReport } from '@chrischall/mcp-utils/test';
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

  it('eb_my_orders is the canonical whats-on read: no subject (one account), no range argument, offers brief', async () => {
    const t = (await servedTools()).find((x) => x.name === 'eb_my_orders')!;
    const mint = (t._meta as { mint?: Record<string, unknown> } | undefined)?.mint;
    expect(mint).toMatchObject({ domain: 'family', intent: 'whats-on', canonical: true });
    expect(mint).not.toHaveProperty('subject');
    expect(mint).not.toHaveProperty('when');
    expect(mint?.aliases).toEqual(expect.arrayContaining(['tickets', 'eventbrite']));
    const view = (t.inputSchema?.properties as Record<string, { enum?: unknown[] }>).view;
    expect(view?.enum).toContain('brief');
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
