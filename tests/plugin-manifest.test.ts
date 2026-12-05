import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkPackaging, checkReleaseFiles } from '@chrischall/mcp-utils/test';

const ROOT = join(import.meta.dirname, '..');

// The publish-time invariants (mcp-utils /test kit): plugin.json uses
// `mcpServers` and points at a real file, .mcp.json launches `npx -y <pkg>`
// (never dist/), server.json/manifest.json schemas, package.json files/bin.
describe('packaging', () => {
  it('passes the fleet packaging checks', () => {
    expect(checkPackaging({ root: ROOT })).toEqual([]);
  });

  it('keeps every version-bearing file in release-please extra-files', () => {
    expect(checkReleaseFiles({ root: ROOT, versionFiles: ['src/version.ts'] })).toEqual([]);
  });

  it('.mcp.json still forwards EVENTBRITE_TOKEN', () => {
    const mcp = JSON.parse(readFileSync(join(ROOT, '.mcp.json'), 'utf8')) as {
      mcpServers: Record<string, { env?: Record<string, string> }>;
    };
    expect(mcp.mcpServers.eventbrite?.env).toEqual({ EVENTBRITE_TOKEN: '${EVENTBRITE_TOKEN}' });
  });
});
