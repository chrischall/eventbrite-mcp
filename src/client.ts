import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { loadDotenvSafely, deferredEnv, createApiClient, type DeferredEnv, ApiError, type ApiClient } from '@chrischall/mcp-utils';

// Load .env for local dev; silently skip if dotenv is unavailable (e.g. mcpb
// bundle). `loadDotenvSafely` swallows a missing dotenv module and never lets
// .env override a host-provided value.
// The try/catch guards a non-Node runtime, where `import.meta.url`
// is undefined and `fileURLToPath(undefined)` would throw at module init
// startup validation in such a runtime — and there is no .env to load there.
try {
  const dir = dirname(fileURLToPath(import.meta.url));
  await loadDotenvSafely({ path: join(dir, '..', '.env'), override: false });
} catch {
  /* non-Node runtime (Workers): no .env to load */
}

const BASE_URL = 'https://www.eventbriteapi.com/v3';
const SERVICE_NAME = 'Eventbrite';

/**
 * Client for the documented Eventbrite API (`eventbriteapi.com/v3`) — the
 * server-side-reachable surface: your identity, your orders/tickets, the
 * organizations you belong to, and any event by id. Public event *search*
 * does not exist here (removed in 2019); that lives on the WAF-walled
 * consumer surface handled by `discovery.ts` via the browser bridge.
 */
export class EventbriteClient {
  /** The token, or `get()` throws a `no_credential` McpToolError naming the fix. */
  private readonly token: DeferredEnv;
  private readonly api: ApiClient;

  /**
   * Defer the config error so the server can still start (and respond to the
   * host's install-time smoke test) when EVENTBRITE_TOKEN isn't set yet.
   * Tool calls re-raise the error at request time (mcp-utils `deferredEnv`).
   *
   * Optional constructor seam: a hosted per-user deployment builds one
   * client per request with that user's `token` injected. The stdio path
   * passes no options, so the token resolves from the environment.
   * The constructor is PURE (no I/O, no randomness) — it may run in module
   * global scope via the module singleton below.
   */
  constructor(opts?: { token?: string }) {
    // An injected token is read through the same hardening as the env one
    // (a blank injected token is unset, never a fallback to the environment).
    this.token = deferredEnv('EVENTBRITE_TOKEN', {
      message:
        'EVENTBRITE_TOKEN environment variable is required (create a private token at https://www.eventbrite.com/platform/api-keys)',
      ...(opts?.token !== undefined ? { env: { EVENTBRITE_TOKEN: opts.token } } : {}),
    });

    this.api = createApiClient({
      baseUrl: BASE_URL,
      getToken: () => this.token.get(),
      serviceName: SERVICE_NAME,
      retry: { count: 1, delayMs: 2000 },
      timeout: 30_000,
      // An ApiError, not a bare Error: it keeps the 401 so eb_healthcheck's
      // shared ladder reads it as `credential_rejected` (a bare Error has no
      // status and fell through to `unknown`). A CDN/WAF refusal 401 never
      // reaches here — createApiClient throws EdgeBlockedError for it first.
      onUnauthorized: () =>
        new ApiError(401, 'EVENTBRITE_TOKEN is invalid or missing (eventbrite.com/platform/api-keys)'),
      // Status-carrying, so discovery.ts can tell a rate limit (surface it) from
      // a failure the browser bridge could rescue (fall back).
      onRateLimited: () =>
        new ApiError(429, 'Rate limited by the Eventbrite API (default 2,000 calls/hour)'),
    });
  }

  /** Whether a token is configured. Never exposes the token itself. */
  hasToken(): boolean {
    return this.token.configured;
  }

  /**
   * `idempotent: true` marks a read sent as POST (the discovery search): a
   * timeout or dropped connection then throws the plain read error instead of
   * mcp-utils' `WriteOutcomeUnknownError` ("the write may have happened").
   */
  async request<T>(
    method: string,
    path: string,
    body?: unknown,
    opts: { idempotent?: boolean } = {}
  ): Promise<T> {
    return this.api.fetchJson<T>(method, path, {
      ...(body !== undefined ? { body } : {}),
      ...(opts.idempotent ? { idempotent: true } : {}),
    });
  }
}

/**
 * Module-level singleton shared by every tool module. Constructing it here (not
 * in `index.ts`) keeps the deferred-config-error pattern: the server boots and
 * answers the host's install-time tools/list smoke test even when the token is
 * absent — the error only surfaces on the first request.
 */
export const client = new EventbriteClient();
