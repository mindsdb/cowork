import { createHash, randomUUID } from 'crypto';
import { diagnostic } from '../shared/diagnostics';
import { sameDesktopIdentity, type DesktopIdentity } from './jwt';

/* What one tab's token can still do. 'revoked' says it was revoked, by the
   desktop or when the sidecar's inference identity changed. 'restarted' says the sidecar that minted
   it is gone or holds no record of it, as after a restart. */
export type TerminalAccess = 'active' | 'revoked' | 'restarted';

/* Adds the loopback names to the launch's NO_PROXY, keeping the user's own
   entries once each, and sets both NO_PROXY and no_proxy to the result, since
   tools read either spelling. */
function bypassProxyForLoopback(env: NodeJS.ProcessEnv): void {
  const entries: string[] = [];
  const add = (entry: string) => {
    const trimmed = entry.trim();
    if (trimmed && !entries.some((seen) => seen.toLowerCase() === trimmed.toLowerCase())) entries.push(trimmed);
  };
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() !== 'NO_PROXY') continue;
    for (const entry of (env[key] ?? '').split(',')) add(entry);
    delete env[key];
  }
  for (const host of ['127.0.0.1', 'localhost']) add(host);
  env.NO_PROXY = entries.join(',');
  env.no_proxy = env.NO_PROXY;
}

/* The user's own CLAUDE_* settings a MindsHub launch keeps, since none of
   them picks a provider or a sign-in: Windows needs the Git Bash path for the
   Bash tool, and the rest choose the shell, the temporary folder and whether
   Claude Code sends nonessential traffic such as telemetry. */
const HOSTED_KEPT_CLAUDE_SETTINGS = new Set([
  'CLAUDE_CODE_GIT_BASH_PATH',
  'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
  'CLAUDE_CODE_SHELL',
  'CLAUDE_CODE_TMPDIR',
]);

/* The Factory shell's own terminal rendering overrides, which a Factory
   tab's MindsHub launch keeps; none selects a provider or credential. */
const FACTORY_KEPT_CLAUDE_SETTINGS = new Set(['CLAUDE_CODE_DISABLE_AGENT_VIEW', 'CLAUDE_CODE_FORCE_SYNC_OUTPUT',
  'CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD', 'CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN',
  'CLAUDE_CODE_NO_FLICKER', 'CLAUDE_CODE_EFFORT_LEVEL', 'CLAUDE_CODE_ENABLE_TELEMETRY']);

/* Whether a MindsHub launch drops the variable `key`: every ANTHROPIC_,
   OPENAI_ and CLAUDE_ variable but HOSTED_KEPT_CLAUDE_SETTINGS, and for a
   Factory tab FACTORY_KEPT_CLAUDE_SETTINGS. */
function mindsHubDrops(key: string, factory: boolean): boolean {
  const upper = key.toUpperCase();
  return /^(ANTHROPIC_|OPENAI_|CLAUDE_)/.test(upper) && !HOSTED_KEPT_CLAUDE_SETTINGS.has(upper)
    && !(factory && FACTORY_KEPT_CLAUDE_SETTINGS.has(upper));
}

/* The variables of `env` a Factory tab's MindsHub launch keeps, with Claude
   Code's config folder at `configDir`: what that tab's Claude Code reads its
   config folders from (applyMindsHubEnvironment() below), before its lease
   is minted. */
export function mindsHubConfigEnvironment(env: Readonly<Record<string, string>>, configDir: string): Record<string, string> {
  const kept = Object.fromEntries(Object.entries(env).filter(([key]) => !mindsHubDrops(key, true)));
  return { ...kept, CLAUDE_CONFIG_DIR: configDir };
}

/* Use a managed provider only in this mode. */
export function applyMindsHubEnvironment(env: NodeJS.ProcessEnv, lease: TerminalToken, configDir: string, factory = false): void {
  for (const key of Object.keys(env)) {
    if (mindsHubDrops(key, factory)) delete env[key];
  }
  Object.assign(env, {
    ANTHROPIC_BASE_URL: lease.baseUrl, ANTHROPIC_AUTH_TOKEN: lease.token,
    CLAUDE_CONFIG_DIR: configDir, CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT: '1',
  });
  bypassProxyForLoopback(env);
}

export class MindsHubLaunchError extends Error {
  constructor(message: string, readonly code?: 'signedOut' | 'organizationKeyUnavailable') {
    super(message);
  }
}

export interface TerminalToken {
  readonly token: string;
  readonly baseUrl: string;
  revoke(): Promise<void>;
  /* A failed read keeps the last answer, so an outage never ends a tab. */
  access(): Promise<TerminalAccess>;
}

/* The sidecar's per-tab token status. `unknown` says this sidecar process holds
   no record of the tab's token, and `revoked` is then true as well. */
interface TabTokenStatus {
  readonly revoked?: unknown;
  readonly unknown?: unknown;
}

/* How many times a revoke asks the sidecar before it gives up. Between tries
   it waits 1, 2, 4, 8 and then 10 seconds. */
const REVOKE_ATTEMPTS = 6;

/** Bind each mint to one sidecar launch. Factory may retire the same digest on a replacement sidecar serving the same identity. */
export function anthropicTerminalClient(port: () => number | null, headers: () => Record<string, string>, identity: () => DesktopIdentity) {

  function connection() {
    const currentPort = port();
    const currentHeaders = headers();
    if (!currentPort || !currentHeaders.Authorization) return null;
    const baseUrl = `http://127.0.0.1:${currentPort}/api/v1/coding/anthropic`;
    const live = () => port() === currentPort && headers().Authorization === currentHeaders.Authorization;
    const request = async (suffix: string, options: RequestInit = {}) => {
      if (!live()) throw new Error('The local server restarted.');
      return fetch(baseUrl + suffix, {
        ...options,
        headers: { ...currentHeaders, ...options.headers, ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      });
    };
    return { baseUrl, live, request };
  }
  return {
    proxyPort: port,
    async mint(taskId: string, factorySessionId?: string, checkedPort?: number | null): Promise<TerminalToken> {
      if (checkedPort !== undefined && checkedPort !== port()) throw new Error('The local server restarted.');
      const sidecar = connection();
      if (!sidecar) throw new Error('The local server is unavailable.');
      const selected = identity();
      const sessionId = factorySessionId ?? randomUUID();
      let digest: string | undefined;
      let closing: Promise<void> | null = null;
      /* Asks the sidecar to revoke the token until it answers. A 2xx revoked
         it, a 404 says it was gone, and any other 4xx won't change on a
         retry. A sidecar that restarted holds no token to revoke. */
      async function remove(): Promise<void> {
        let delay = 1_000;
        for (let attempt = 1; attempt <= REVOKE_ATTEMPTS; attempt++) {
          const current = sidecar?.live() ? sidecar : factorySessionId && sameDesktopIdentity(identity(), selected) ? connection() : null;
          if (!current || (factorySessionId && !digest)) return;
          try {
            const response = await current.request('/tokens/' + sessionId + (factorySessionId ? '' : '?standalone=true'), {
              method: 'DELETE', ...(factorySessionId && { headers: { 'If-Match': '"' + digest + '"' } }),
            });
            if (response.ok || (response.status >= 400 && response.status < 500)) return;
          } catch { /* The DELETE is idempotent. */ }
          if (attempt >= REVOKE_ATTEMPTS) {
            diagnostic('main.coding-anthropic', 'WARNING', 'coding_anthropic_revoke_gave_up', '[coding-anthropic] the local server did not confirm a terminal token revoke');
            return;
          }
          await new Promise<void>((resolve) => setTimeout(resolve, delay).unref());
          delay = Math.min(delay * 2, 10_000);
        }
      }
      const revoke = () => closing ??= remove();
      try {
        const response = await sidecar.request('/tokens', {
          method: 'POST', body: JSON.stringify({ sessionId, taskId }),
        });
        if (!response.ok) {
          if (response.status >= 400 && response.status < 500) closing = Promise.resolve();
          const body = await response.json().catch(() => null);
          if (response.status === 403 && body?.error?.type === 'permission_error' && !factorySessionId) {
            if (!identity().accountId) throw new MindsHubLaunchError('Sign in to Cowork and try again.', 'signedOut');
            throw new MindsHubLaunchError('The MindsHub key for this organization is unavailable. Reconnect and try again.', 'organizationKeyUnavailable');
          }
          const reason = body?.error?.message ?? body?.detail;
          throw new MindsHubLaunchError(typeof reason === 'string' && response.status === 403
            ? reason.slice(0, 300) : 'The local server refused the token.');
        }
        const { token } = await response.json();
        if (factorySessionId && typeof token === 'string' && token) digest = createHash('sha256').update(token).digest('hex');
        if (typeof token !== 'string' || !token || !sidecar.live() || !sameDesktopIdentity(identity(), selected)) {
          throw new Error('The local server returned no usable token.');
        }
        let ended: Exclude<TerminalAccess, 'active'> | null = null;
        return {
          token, baseUrl: sidecar.baseUrl, revoke,
          async access() {
            if (closing) return 'revoked';
            if (!sidecar.live()) return 'restarted';
            if (ended) return ended;
            try {
              const status = await sidecar.request('/tokens/' + sessionId);
              if (status.ok) {
                const reply = (await status.json()) as TabTokenStatus | null;
                if (reply?.unknown === true) ended = 'restarted';
                else if (reply?.revoked === true) ended = 'revoked';
              }
            } catch { /* An unavailable status read does not end an active session. */ }
            return ended ?? 'active';
          },
        };
      } catch (error) {
        // The server might have committed the mint before the transport failed.
        void revoke();
        throw error;
      }
    },
  };
}

export type AnthropicTerminalClient = ReturnType<typeof anthropicTerminalClient>;
