import { vi } from 'vitest';
import { listRegisteredTools } from '@chrischall/mcp-utils/test';
import { registerAccountTools } from '../src/tools/account.js';
import { registerEventTools } from '../src/tools/events.js';
import { registerLookupTools } from '../src/tools/lookup.js';
import { registerDiscoveryTools } from '../src/tools/discovery.js';
import type { DiscoveryClient } from '../src/discovery.js';
import type { EventbriteClient } from '../src/client.js';

/**
 * The full SERVED `tools/list` (annotations, inputSchema and `_meta`
 * included), from every registrar index.ts wires up — so a tool added by any
 * means, including the table-driven `eb_org_*` loop, is held to the contract.
 */
export function servedTools() {
  const client = { request: vi.fn(), hasToken: () => true } as unknown as EventbriteClient;
  return listRegisteredTools([
    (server) => registerAccountTools(server, { client }),
    (server) => registerEventTools(server, { client }),
    (server) => registerLookupTools(server, { client }),
    (server) =>
      registerDiscoveryTools(server, {
        discovery: { search: vi.fn(), resolvePlace: vi.fn() } as unknown as DiscoveryClient,
        transport: null,
        client,
      }),
  ]);
}
