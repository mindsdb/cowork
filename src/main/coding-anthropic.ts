import { randomUUID } from 'crypto';
import { diagnostic } from '../shared/diagnostics';
import { sameDesktopIdentity, type DesktopIdentity } from './jwt';

/* The sidecar's answer for the Claude grant. 'wrong_org' says the active
   organization is not the one auth's entitlement names, and 'wrong_key_org'
   says the saved mdb_ key the sidecar forwards belongs to another
   organization. */
export type GrantState = 'allowed' | 'wrong_org' | 'wrong_key_org' | 'retrying' | 'hidden';
export interface AnthropicGrant { state: GrantState }

/* What one tab's token can still do. 'revoked' says it was revoked, by the
   desktop or by the sidecar's grant. 'restarted' says the sidecar that minted
   it is gone or holds no record of it, as after a restart. */
export type TerminalAccess = 'active' | 'revoked' | 'restarted';

export interface TerminalToken {
  readonly token: string;
  readonly baseUrl: string;
  revoke(): Promise<void>;
  /* A failed read keeps the last answer, so an outage never ends a tab. */
  access(): Promise<TerminalAccess>;
}

/* The sidecar's per-tab grant read. `unknown` says this sidecar process holds
   no record of the tab's token, and `revoked` is then true as well. */
interface TabGrantReply {
  readonly revoked?: unknown;
  readonly unknown?: unknown;
}

/* How many times a revoke asks the sidecar before it gives up. Between tries
   it waits 1, 2, 4, 8 and then 10 seconds. */
const REVOKE_ATTEMPTS = 6;

/** Captures one authenticated sidecar launch, so neither a mint nor its cleanup crosses a restart. */
export function anthropicTerminalClient(port: () => number | null, headers: () => Record<string, string>, identity: () => DesktopIdentity) {
  let lastAllowed: (() => boolean) | null = null;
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
        headers: { ...currentHeaders, ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      });
    };
    return { baseUrl, live, request };
  }
  return {
    async grant(): Promise<AnthropicGrant> {
      const sidecar = connection();
      if (!sidecar) {
        lastAllowed = null;
        return { state: 'hidden' };
      }
      const selected = identity();
      const current = () => sidecar.live() && sameDesktopIdentity(identity(), selected);
      try {
        const response = await sidecar.request('/grant');
        if (!current()) return { state: 'hidden' };
        if (response.status >= 500) throw new Error('The local server is unavailable.');
        const state = response.ok ? (await response.json()).state : 'hidden';
        if (!current()) return { state: 'hidden' };
        if (state === 'allowed' || state === 'retrying') {
          lastAllowed = current;
          return { state };
        }
        lastAllowed = null;
        return { state: state === 'wrong_org' || state === 'wrong_key_org' ? state : 'hidden' };
      } catch {
        return { state: current() && lastAllowed?.() ? 'retrying' : 'hidden' };
      }
    },
    async mint(taskId: string): Promise<TerminalToken> {
      const sidecar = connection();
      if (!sidecar) throw new Error('The local server is unavailable.');
      const selected = identity();
      const sessionId = randomUUID();
      let closing: Promise<void> | null = null;
      /* Asks the sidecar to revoke the token until it answers. A 2xx revoked
         it, a 404 says it was gone, and any other 4xx won't change on a
         retry. A sidecar that restarted holds no token to revoke. */
      async function remove(): Promise<void> {
        let delay = 1_000;
        for (let attempt = 1; sidecar?.live(); attempt++) {
          try {
            const response = await sidecar.request('/tokens/' + sessionId, { method: 'DELETE' });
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
          throw new Error('The local server refused the token.');
        }
        const { token } = await response.json();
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
              const status = await sidecar.request('/grant?session_id=' + sessionId);
              if (status.ok) {
                const reply = (await status.json()) as TabGrantReply | null;
                if (reply?.unknown === true) ended = 'restarted';
                else if (reply?.revoked === true) ended = 'revoked';
              }
            } catch { /* An unavailable grant read does not end an active session. */ }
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
