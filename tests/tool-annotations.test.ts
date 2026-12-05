import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { annotationProblems, checkManifestRoster } from '@chrischall/mcp-utils/test';
import { servedTools } from './served-tools.js';

/**
 * The fleet annotation rules (mcp-utils /test `annotationProblems`), read off
 * the SERVED `tools/list`. Eventbrite is read-only today; this pins that the
 * day a write arrives it declares `destructiveHint`, and that no read claims
 * otherwise.
 */
describe('every tool declares what it does', () => {
  it('covers the full served surface (guards against a registrar being dropped)', async () => {
    expect(await servedTools()).toHaveLength(31);
  });

  it('meets the fleet annotation rules', async () => {
    expect(annotationProblems(await servedTools())).toEqual([]);
  });
});

const root = join(import.meta.dirname, '..');
const readJson = (f: string) => JSON.parse(readFileSync(join(root, f), 'utf8'));

/**
 * The env keys the install surfaces declare. `EVENTBRITE_TOKEN` and
 * `EVENTBRITE_WS_PORT` are this server's own (README / .env.example);
 * `FETCHPROXY_WS_HOST` and `FETCHPROXY_IDENTITY_DIR` are read by the bundled
 * `@fetchproxy/server` because this server never passes `host` /
 * `identityDir`. `FETCHPROXY_WS_PORT` is honoured as the fleet-wide fallback
 * when `EVENTBRITE_WS_PORT` is unset, but the per-server key is the one
 * declared.
 */
const ENV = ['EVENTBRITE_TOKEN', 'EVENTBRITE_WS_PORT', 'FETCHPROXY_IDENTITY_DIR', 'FETCHPROXY_WS_HOST'];

describe('install surfaces match the server', () => {
  it('manifest.json tools[] lists exactly the served tools', async () => {
    expect(checkManifestRoster({ root, registered: await servedTools() })).toEqual([]);
  });

  it('manifest.json passes every declared env key, each from an optional user_config entry', () => {
    const m = readJson('manifest.json');
    const env = m.server.mcp_config.env as Record<string, string>;
    expect(Object.keys(env).sort()).toEqual(ENV);
    for (const [key, value] of Object.entries(env)) {
      const ref = /^\$\{user_config\.([^}]+)\}$/.exec(value)?.[1];
      expect(ref, key).toBeDefined();
      expect(m.user_config[ref!]?.required, key).toBe(false);
    }
  });

  it('server.json declares every declared env key as optional', () => {
    const vars = readJson('server.json').packages[0].environmentVariables as {
      name: string;
      isRequired: boolean;
    }[];
    expect(vars.map((v) => v.name).sort()).toEqual(ENV);
    expect(vars.every((v) => v.isRequired === false)).toBe(true);
  });
});
