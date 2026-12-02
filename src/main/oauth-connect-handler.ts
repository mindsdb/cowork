import { ipcMain } from 'electron';
import { diagnostic } from '../shared/diagnostics';
import { IPC } from '../shared/ipc-channels';
import { serverMayReceiveTokens, serverTrust } from './app-secret';
import { fetchBuiltinOAuthCredentials } from './builtin-oauth-credentials';
import { OAUTH_CREDENTIALS, SCOPE_SEPARATORS } from './credentials';
import { setRefreshToken, deleteRefreshToken } from './keychain-service';
import { handOverAfterConnect } from './mcp-app-held';
import { hasRequiredTokens } from './oauth-connect-result';
import { filterExtraFields } from './oauth-extra-fields';
import { fetchAccountIdentity } from './oauth-identity';
import { oauthConnect } from './oauth-service';
import { signInMethodForSpec } from './oauth-sign-in-method';
import { authHeader } from './server-auth';
import { getServerPort } from './server-process';
import { startRefreshLoop } from './token-refresh';

export function registerOAuthConnectHandler(focusMainWindow: () => void): void {
  ipcMain.handle(IPC.OAUTH_CONNECT, async (_event, opts) => {
    const o = opts || {};

    // Builtin flow: renderer passes { engine, name } only.
    // Main owns the full flow — credentials never leave this process.
    if (o.engine && !o.authUrl) {
      const engine: string = o.engine;
      const labelName: string = o.name || '';
      if (!OAUTH_CREDENTIALS[engine]) {
        return {
          ok: false,
          code: 'oauth_credentials_missing',
          reason: `No OAuth credentials configured for "${engine}".`,
        };
      }
      let clientId: string;
      let clientSecret: string;
      try {
        const credsRes = await fetchBuiltinOAuthCredentials(engine);
        if (!credsRes.ok) {
          const err = await credsRes.json().catch(() => ({})) as { detail?: string };
          return {
            ok: false,
            code: credsRes.status === 422 ? 'oauth_credentials_missing' : undefined,
            reason: err.detail || `OAuth credentials not configured for "${engine}".`,
          };
        }
        const credsData = await credsRes.json() as { client_id: string; client_secret: string };
        clientId = credsData.client_id;
        clientSecret = credsData.client_secret;
      } catch {
        return { ok: false, reason: `Could not fetch OAuth credentials for "${engine}".` };
      }

      let oauthBlock: Record<string, any>;
      let oauthMethodId: string;
      let declaredFieldNames: string[] = [];
      try {
        const specRes = await fetch(
          `http://127.0.0.1:${getServerPort()}/api/v1/connectors/specs/${engine}`,
          { headers: authHeader() },
        );
        if (!specRes.ok) throw new Error(`HTTP ${specRes.status}`);
        const spec = await specRes.json() as Record<string, any>;
        // 'mcp' (HubSpot, ENG-487) drives this identical PKCE flow under a
        // different method id — it authenticates against a provider's MCP
        // server rather than its REST API, same OAuth 2.1 + PKCE shape as
        // browser_oauth_builtin otherwise. Live-tested miss: this was the
        // actual entry point that never got widened alongside the renderer's
        // hardcoded 'browser_oauth_builtin' checks (methodHero.js,
        // DataVaultFormPanel.jsx) during code review — this is main-process
        // code, not renderer, so that pass never looked here.
        const builtinMethod = signInMethodForSpec(spec);
        oauthBlock = builtinMethod?.oauth ?? {};
        oauthMethodId = builtinMethod?.id ?? '';
        if (!oauthBlock?.auth_url || !oauthBlock?.token_url || !Array.isArray(oauthBlock?.scopes)) {
          return { ok: false, reason: `Connector spec for "${engine}" is missing OAuth configuration.` };
        }
        declaredFieldNames = (builtinMethod?.fields || [])
          .map((f: any) => f?.name)
          .filter((name: unknown): name is string => typeof name === 'string');
      } catch {
        return { ok: false, reason: `Could not load connector spec for "${engine}".` };
      }
      // A connector's own non-OAuth required fields declared alongside
      // browser_oauth_builtin (e.g. Google Ads' developer_token) — the
      // renderer collects them via the form and forwards them here, same
      // shape the web redirect flow already sends as extraFields to
      // startConnectorOAuth. Restricted to this connector's own declared
      // field names (see filterExtraFields) and merged into the saved
      // values below, after the OAuth-derived fields, so neither an
      // unrelated key nor a same-named spec field can shadow one.
      const extraFields = filterExtraFields(o.extraFields, declaredFieldNames);

      // supports_refresh defaults true (matches the server-side schema
      // default) when a spec doesn't declare it explicitly.
      const supportsRefresh = oauthBlock.supports_refresh !== false;

      const pkceResult = await oauthConnect({
        authUrl: oauthBlock.auth_url,
        tokenUrl: oauthBlock.token_url,
        clientId,
        clientSecret,
        scopes: oauthBlock.scopes,
        scopeSeparator: SCOPE_SEPARATORS[engine],
        extraAuthParams: oauthBlock.extra_auth_params,
        redirectPort: oauthBlock.redirect_port,
        redirectHost: oauthBlock.redirect_host,
        tokenAuthStyle: oauthBlock.token_auth_style,
      });
      if (!hasRequiredTokens(pkceResult, oauthBlock) || !pkceResult.access_token) {
        return { ok: false, reason: pkceResult.reason || 'OAuth flow did not return tokens.' };
      }
      focusMainWindow();

      // Fetch account email — needed as keychain key and for the vault
      // record's display name. The token exchange already succeeded at
      // this point, so retry once on a transient failure rather than
      // forcing the user to redo the whole consent flow.
      let accountIdentity: Awaited<ReturnType<typeof fetchAccountIdentity>> = { email: '' };
      for (let attempt = 0; attempt < 2 && !accountIdentity.email; attempt++) {
        if (attempt > 0) await new Promise((r) => setTimeout(r, 500));
        accountIdentity = await fetchAccountIdentity(engine, pkceResult.access_token, pkceResult.extra);
      }
      const accountEmail = accountIdentity.email;
      if (!accountEmail) return { ok: false, reason: accountIdentity.reason || 'Could not retrieve account email.' };

      // Store refresh_token in OS keychain — never sent over the network.
      // Absent entirely for a supports_refresh: false connector.
      if (pkceResult.refresh_token) {
        await setRefreshToken(engine, accountEmail, pkceResult.refresh_token);
      } else {
        // A reconnect that issued none would otherwise leave the previous
        // grant's token here, and the refresh loop would post that one.
        try { await deleteRefreshToken(engine, accountEmail); } catch {}
      }

      const expiresAt = new Date(Date.now() + (pkceResult.expires_in ?? 3600) * 1000).toISOString();
      const tokenUrl: string = oauthBlock.token_url;

      // A server that has not proved the app secret gets no token.
      if (!serverMayReceiveTokens()) {
        try { await deleteRefreshToken(engine, accountEmail); } catch {}
        return {
          ok: false,
          reason: serverTrust() === 'untrusted'
            ? 'The backend could not be verified. Restart Cowork and try again.'
            : 'The backend is not running.',
        };
      }

      // Persist to vault — refresh_token intentionally excluded.
      const saveRes = await fetch(
        `http://127.0.0.1:${getServerPort()}/api/v1/connectors/connections/save`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeader() },
          body: JSON.stringify({
            connector_id: engine,
            // Save whichever method actually authenticated (e.g. 'mcp' for
            // HubSpot) — hardcoding 'browser_oauth_builtin' here would save
            // the wrong _method tag, breaking every downstream check keyed
            // off it (MCP tool discovery, the access-mode default, the
            // "Tool access" UI's gate) even though the PKCE flow itself
            // completed fine.
            method: oauthMethodId,
            name: labelName,
            replace_existing: Boolean(labelName),
            values: {
              ...extraFields,
              access_token: pkceResult.access_token,
              expires_at: expiresAt,
              account_email: accountEmail,
              ...(accountIdentity.name ? { account_name: accountIdentity.name } : {}),
              token_url: tokenUrl,
              scope: pkceResult.scope || oauthBlock.scopes.join(' '),
              auth_type: 'oauth',
            },
          }),
        },
      );
      if (!saveRes.ok) {
        // Roll back the keychain write from above (a no-op if this
        // connector has none, e.g. supports_refresh: false) — otherwise a
        // live refresh token is orphaned in the OS keychain with no vault
        // record ever pointing at it.
        try { await deleteRefreshToken(engine, accountEmail); } catch {}
        return { ok: false, reason: `Failed to save connection (${saveRes.status}).` };
      }
      const saved = await saveRes.json() as { ok: boolean; name?: string };
      const vaultSlug = saved.name || labelName;

      // Same rule as startOrphanRefreshLoops: a connector that never
      // refreshes (GitHub) gets no loop, which would otherwise mark it
      // needs_reconnect once its nominal expiry passes.
      if (supportsRefresh) {
        startRefreshLoop(engine, vaultSlug, accountEmail, expiresAt, tokenUrl, oauthBlock.token_auth_style, oauthBlock.refresh_token_optional === true);
      }
      if (oauthMethodId === 'mcp') {
        try {
          await handOverAfterConnect(engine, vaultSlug, pkceResult.access_token, expiresAt);
        } catch (err) {
          diagnostic("main.app", "WARNING", "oauth_mcp_app_held_hand_over_failed", `[oauth] could not hand over ${engine}/${vaultSlug} to the server:`, err);
        }
      }
      return { ok: true, name: vaultSlug, account_email: accountEmail };
    }

    // BYOK passthrough: renderer passes full OAuth opts, gets tokens back.
    const byokResult = await oauthConnect(o);
    if (byokResult.ok) focusMainWindow();
    return byokResult;
  });
}
