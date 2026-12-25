/*
 * Resumes the refresh loops of the built-in OAuth connections on the store the
 * sidecar serves. The started hook calls it after every start, and it covers
 * each sidecar run once, so a start that finds the sidecar already up, like the
 * Code view's before each write, costs nothing. A run whose connection list
 * can't be read is covered again at the next start.
 */

import { diagnostic } from '../shared/diagnostics';
import { appSecretGeneration } from './app-secret';
import { OAUTH_CREDENTIALS } from './credentials';
import { getRefreshToken } from './keychain-service';
import { signInMethodForSpec } from './oauth-sign-in-method';
import { getServerPort } from './server-process';
import { authHeader } from './server-auth';
import { hasRefreshLoop, refreshLoopKey, revokedConnections, startRefreshLoop } from './token-refresh';

const OAUTH_ENGINES = new Set(Object.keys(OAUTH_CREDENTIALS));

// The sidecar run the last pass covered, by its app secret.
let coveredRun: string | null = null;

export function __resetOAuthRefreshResumeForTests(): void {
  coveredRun = null;
}

export async function resumeOAuthRefreshLoops(): Promise<void> {
  const run = appSecretGeneration();
  if (run === null || run === coveredRun) return;
  coveredRun = run;
  try {
    const base = `http://127.0.0.1:${getServerPort()}/api/v1/connectors/connections`;
    const listRes = await fetch(`${base}/`, { headers: authHeader() });
    if (!listRes.ok) {
      if (coveredRun === run) coveredRun = null;
      return;
    }
    const connections = await listRes.json() as Array<{ engine: string; name: string }>;

    for (const { engine, name } of connections) {
      if (!OAUTH_ENGINES.has(engine)) continue;
      try {
        await resumeLoop(base, engine, name);
      } catch (err) {
        diagnostic("main.oauth-refresh-resume", "WARNING", "token_refresh_could_not_resume_loop_for", `[token-refresh] could not resume loop for ${engine}/${name}:`, err);
      }
    }
  } catch (err) {
    if (coveredRun === run) coveredRun = null;
    diagnostic("main.oauth-refresh-resume", "WARNING", "token_refresh_orphan_cleanup_failed", '[token-refresh] orphan cleanup failed:', err);
  }
}

async function resumeLoop(base: string, engine: string, name: string): Promise<void> {
  const detailRes = await fetch(`${base}/${engine}/${name}`, { headers: authHeader() });
  if (!detailRes.ok) return;
  const detail = await detailRes.json() as { method?: string; fields?: Record<string, string> };
  const fields = detail.fields || {};
  // Use _method (underscore-prefixed, never masked by the API) rather than
  // auth_type or token_url which are in secure_keys and come back as sentinels.
  // 'mcp' (HubSpot, ENG-487) needs this loop just as much as
  // browser_oauth_builtin connectors — its refresh tokens rotate
  // (single-use), so skipping it here would silently stop refreshing
  // until the access token expires and the connection needs a full
  // reconnect.
  if (detail.method !== 'browser_oauth_builtin' && detail.method !== 'mcp') return;
  if (fields.status === 'needs_reconnect') return;
  const accountEmail = fields.account_email;
  const expiresAt = fields.expires_at;
  if (!accountEmail || !expiresAt) return;
  // A disconnect in progress: its loop must stay stopped.
  if (revokedConnections.has(refreshLoopKey(engine, accountEmail))) return;
  // This store's loop keeps its schedule and any refresh it has in flight. A
  // loop for the same account from another store, or under another name, is
  // replaced.
  if (hasRefreshLoop(engine, accountEmail, name)) return;
  // Fetch token_url from the spec — it's masked in the vault detail response.
  const specRes = await fetch(`http://127.0.0.1:${getServerPort()}/api/v1/connectors/specs/${engine}`, { headers: authHeader() });
  if (!specRes.ok) return;
  const oauthBlock = signInMethodForSpec(await specRes.json(), detail.method)?.oauth;
  if (oauthBlock?.supports_refresh === false) return;
  const tokenUrl = oauthBlock?.token_url;
  if (!tokenUrl) return;
  const refreshToken = await getRefreshToken(engine, accountEmail);
  // Without a refresh token the loop only marks the connection
  // needs_reconnect at expiry, which matters for refresh_token_optional.
  if (!refreshToken && oauthBlock?.refresh_token_optional !== true) return;
  startRefreshLoop(engine, name, accountEmail, expiresAt, tokenUrl, oauthBlock?.token_auth_style, oauthBlock?.refresh_token_optional === true);
  diagnostic("main.oauth-refresh-resume", "INFO", "token_refresh_resumed_loop_for", `[token-refresh] resumed loop for ${engine}:${accountEmail}`);
}
