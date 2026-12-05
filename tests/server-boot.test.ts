import { join } from 'node:path';
import { defineServerBootSuite } from '@chrischall/mcp-utils/test';

// End-to-end boot guard (the fleet /test kit): the npm bin boots with
// node_modules, and dist/bundle.js boots alone WITHOUT them (the .mcpb
// runtime), both with no EVENTBRITE_TOKEN. A floor, not an exact count —
// tests/index.test.ts owns the exact roster.
defineServerBootSuite({
  root: join(import.meta.dirname, '..'),
  minTools: 10,
  mustInclude: ['eb_healthcheck', 'eb_search_events'],
  blankEnv: ['EVENTBRITE_TOKEN'],
  // The transport binds lazily (first discovery call), so boot never touches
  // the concentrator port — the override is belt-and-suspenders.
  env: { EVENTBRITE_WS_PORT: '37150' },
});
