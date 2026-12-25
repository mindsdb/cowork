// The boot sign-in step: refresh a stored MindsHub session and, when the
// backend is not installed, release boot routing. Pulled out of app.ts so the
// order can be tested. app.ts wires the real calls in.

import { updateEnvFile } from './dotenv-update';
import { OwnerUnread } from './private-files';

import { diagnostic } from '../shared/diagnostics';
import type { TokenRefreshResult } from './minds-auth';

/** The calls and gates the boot sign-in step needs; app.ts passes the real ones. */
export interface BootAuthDeps {
  /** Whether cowork-server is installed, from `checkInstallStatus`. */
  antonInstalled: boolean;
  /** The stored refresh token, or null when no session is stored. */
  getRefreshToken: () => string | null;
  /** `refreshTokensOnly`; clears the stored tokens itself on `invalid_grant`. */
  refreshTokensOnly: () => Promise<TokenRefreshResult>;
  /** The account's `.env` path, read only when a dead session must be stripped. */
  getEnvPath: () => string;
  /** Releases `bootServerSettled`, which `checkConfigured` waits on. */
  resolveBootServer: () => void;
  /** Releases the boot-update gate. */
  bootUpdateDone: () => void;
}

/** What app.ts does next: start the server, or stop because setup will install it. */
export type BootAuthNext = 'start-server' | 'not-installed';

/**
 * Run the boot sign-in step.
 *
 * Both paths first await the stored session's refresh. The access token lives
 * only in memory, so routing released before it would read a signed-in user
 * as signed out.
 * Not installed: then releases both boot gates and returns `not-installed`.
 * Installed: returns `start-server`; app.ts then starts the server and
 * releases the gates itself.
 */
export async function runBootAuth(deps: BootAuthDeps): Promise<BootAuthNext> {
  if (!deps.antonInstalled) {
    diagnostic("main.app", "INFO", "server_skipped_cowork_server_not_installed_setup_screen_will_handle", '[server] skipped: cowork-server not installed; setup screen will handle.');
  }
  await refreshStoredSession(deps);
  if (!deps.antonInstalled) {
    deps.resolveBootServer();
    deps.bootUpdateDone();  // no boot poll on this path — don't strand the gate
    return 'not-installed';
  }
  return 'start-server';
}

/**
 * Silently refresh stored MindsHub SSO tokens before the server reads `.env`.
 *
 * Local auth state is destroyed ONLY on a definitive `invalid_grant`.
 * A transient failure (Windows boots the app before the network is up) keeps
 * everything; minds-auth retries on its own timer.
 */
async function refreshStoredSession(deps: BootAuthDeps): Promise<void> {
  if (!deps.getRefreshToken()) return;
  const outcome = await deps.refreshTokensOnly();
  if (outcome.status === 'invalid_grant') {
    // Tokens are already cleared by refreshTokensOnly. The strip runs on
    // installed boots only: a not-installed boot leaves `.env` as it is,
    // because the OpenAI line may be the user's own key.
    if (deps.antonInstalled) await stripApiKeys(deps.getEnvPath());
  } else if (outcome.status === 'transient') {
    diagnostic("main.app", "WARNING", "auth_boot_token_refresh_failed_transiently_keeping_session_retry_scheduled", '[auth] boot token refresh failed transiently — keeping session, retry scheduled');
  } else if (outcome.status === 'handoff_pending') {
    // Expected at boot: the sidecar starts later, and its start hook pushes.
    diagnostic("main.app", "INFO", "auth_boot_token_refreshed_sidecar_gets_it_when_it_starts", '[auth] boot token refreshed — sidecar gets it when it starts');
  } else if (outcome.status !== 'ok') {
    diagnostic("main.app", "WARNING", "auth_boot_token_refresh_skipped_keeping_session", `[auth] boot token refresh skipped (${outcome.status}) — keeping session`);
  }
}

/** Remove the OpenAI and MindsHub API key lines from `.env`, keeping the rest. */
async function stripApiKeys(envPath: string): Promise<void> {
  try {
    await updateEnvFile(envPath, (existing) => existing === null ? null : existing.split('\n')
      .filter(line => !line.startsWith('ANTON_OPENAI_API_KEY=') && !line.startsWith('ANTON_MINDS_API_KEY='))
      .join('\n'));
  } catch (err) {
    if (!(err instanceof OwnerUnread)) throw err;
    diagnostic("main.app", "WARNING", "auth_left_stale_credentials_in_a_dotenv_whose_owner_it_could_not_check", '[auth] left the dotenv as it is: Cowork could not check who owns it', err);
  }
}
