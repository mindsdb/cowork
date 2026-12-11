// Side-panel host that mounts the latest `data-vault-form` for the
// active conversation. Subscribes to the form store; the markdown
// extension publishes specs into that store as it parses
// `data-vault-form` code blocks during streaming.
//
// Submit / skip / cancel:
//   1. POST /v1/datavault/submissions to stage the values (server
//      keeps them in memory keyed by submission_id; never echoed).
//   2. Dispatch a chat continuation message that references the
//      submission_id, action id, form_id, and skipped field NAMES.
//      Field VALUES never appear in the chat — Anton's tool fetches
//      them server-side just-in-time.
//
// The cancel action skips the staging step; we just send a
// continuation that says "user cancelled".

import { useEffect, useRef, useState } from 'react';
import Ico from '../Icons';
import { Alert, Button, Tooltip } from '../ui';
import { ConnectorTestPrompt } from './ConnectorTestPrompt';
import { TEST_DECLINED, TEST_ENDED, clearPendingTest, dropPendingTest, getPendingTest, pendingTestFromAnswer, setPendingTest, setPendingTestCanceller, subscribePendingTest } from './connectorTestStore';
import { DataVaultForm } from './DataVaultForm';
import { providerNameFromSpec } from './methodHero';
import {
  clearForm, getForm, patchForm, setForm, subscribe,
  getSelectedMethod, subscribeSelectedMethod, setSelectedMethod,
} from './formStore';

import { allowConnectorTestHost, cancelConnectorTest, confirmConnectorTest, connectCustomConnector, createDatasourceConnection, editDatasourceConnection, discoverPostHogProjects, saveConnector, fetchDatasources, fetchSubmissionReplaces, startConnectorOAuth, pollConnectorOAuth } from '../../api';
import { connectSuccessSubtitle, customConnectPayload, describeConnectFailure } from '../../lib/customConnect';
import { buildDatasourcePayload, describeConnectionState } from '../../lib/datasourceSubmission';
import { host } from '../../../platform/host';
import { PLATFORM_UI } from '../../../lib/deployment';
import { trackDataSourceConnected } from '../../lib/analytics';

import { submitDataVaultForm } from '../../api';
import { useTranslation } from '../../../lib/i18n';
import { cloudApi } from '../../api';
import { isCloudAddressRefusal } from '../../lib/cloudErrors';
import { CONNECTOR_LOCATION, specForLocation } from '../../lib/connectorLocation';
import LocationChoice from '../cloud/LocationChoice';
import { productName } from '../../../lib/deploymentBrand';

// Ends a waiting connection test on the server, which otherwise keeps the
// typed values until its timeout. Registered so every drop path uses it.
function cancelPendingTestOnServer(pending, reason) {
  const id = pending.kind === 'approval' ? { approvalId: pending.id } : { confirmId: pending.id };
  cancelConnectorTest({ ...id, reason })
    .catch((err) => console.warn('Could not cancel a connection test', err));
}
setPendingTestCanceller(cancelPendingTestOnServer);

const BROWSER_OAUTH_POLL_MS    = 3000;
const BROWSER_OAUTH_TIMEOUT_MS = 2 * 60 * 1000;

// The web-fallback OAuth routes' "service" slug and the "X connected"
// success title both come from the connector's own spec (oauth.service_id,
// label) rather than a hardcoded per-engine map, so any OAuth connector works
// here without a code change. Looked up by the method actually chosen: the
// OAuth method isn't always `browser_oauth_builtin` (HubSpot's is `mcp`).
function getOAuthMethod(spec, methodId) {
  return (Array.isArray(spec?.methods) ? spec.methods.find((m) => m.id === methodId) : null) || null;
}

const FONT_BODY = 'var(--font-body)';

export function DataVaultFormPanel({ conversationId, onContinue, onSubmit, onNavigateToConnectors, onClose, highlighted = false, onUseBrowser }) {
  const { t } = useTranslation('library');
  const [spec, setSpec] = useState(() => getForm(conversationId));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const errorRef = useRef(null);
  // The error renders under the submit button, below the fold on a long
  // database form. Each submit clears it first, so a repeat refusal scrolls too.
  useEffect(() => {
    if (!error || !spec?._cloud_datasource) return;
    errorRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [error, spec?._cloud_datasource]);
  const clearCloudDatasourceError = () => {
    if (spec?._cloud_datasource) setError('');
  };
  // A new connection that would overwrite a saved one waits here for the
  // user to choose Replace or Cancel.
  const [replacePrompt, setReplacePrompt] = useState(null);
  // Track the form_id we last animated in for. A new form for the
  // same conversation (e.g. user starts a second connection in the
  // same chat) should re-trigger the appearance, but a patch into
  // the same form_id should NOT — it'd be jarring to re-fade on
  // every status update.
  const animatedFormIdRef = useRef(null);
  const oauthPollRef = useRef(null);
  const [appearKey, setAppearKey] = useState(0);
  // Status toast: shown when spec.status_text is set; user can
  // dismiss with × . Once dismissed for a given text, it stays
  // hidden — but a NEW status text (e.g. probe phase advanced)
  // re-shows the toast with the new content. Tracked here rather
  // than on the spec so server-side updates don't have to know
  // anything about UI dismissal state.
  const [dismissedStatus, setDismissedStatus] = useState(null);
  // Active method for the panel chrome — when set (and not on the
  // success screen), the header bar becomes the "← Back to options ·
  // <method>" breadcrumb. Source of truth lives in formStore so
  // DataVaultForm can write it (on pick) and the panel can clear it
  // (on "back").
  const [activeMethodId, setActiveMethodId] = useState(
    () => (conversationId ? getSelectedMethod(conversationId) : null)
  );
  // Generic "name this connection" label — submitted as `user_label`
  // alongside whatever per-connector fields the form collects.
  const [userLabel, setUserLabel] = useState(spec?.user_label || '');

  useEffect(() => () => { if (oauthPollRef.current) clearInterval(oauthPollRef.current); }, []);

  // `useState`'s initial value is only read on mount. This panel is reused
  // across different connections without unmounting (e.g. the store swaps
  // `spec` under it), so `spec.user_label` changing on its own wouldn't
  // update `userLabel` — it would keep showing whatever the *first*
  // connection's value was. Reset explicitly whenever the underlying
  // connection identity changes (mirrors how `spec._existing_name` already
  // identifies "which connection is this panel for").
  useEffect(() => {
    setUserLabel(spec?.user_label || '');
  }, [spec?._existing_name]);

  // After a successful save, prefer the authoritative label the server
  // resolved (may differ from what was typed — e.g. de-duplicated with a
  // " 2" suffix, or a computed default when none was typed) over the
  // locally-typed value. Only overwrites when the store actually carries
  // one; no-op until whatever patched the form in also threads it through.
  useEffect(() => {
    if (spec?._is_success && spec?.user_label) {
      setUserLabel(spec.user_label);
    }
  }, [spec?._is_success, spec?.user_label]);

  useEffect(() => {
    setSpec(getForm(conversationId));
    return subscribe(conversationId, (next) => setSpec(next));
  }, [conversationId]);

  // A custom connector's test waiting on the user. Read from its own store,
  // never from the spec, so no key the model writes can show these buttons.
  const [pendingTest, setPendingTestState] = useState(() => getPendingTest(conversationId));
  const [testBusy, setTestBusy] = useState(false);
  const [testError, setTestError] = useState('');
  useEffect(() => {
    setPendingTestState(getPendingTest(conversationId));
    return subscribePendingTest(conversationId, (next) => { setPendingTestState(next); setTestError(''); });
  }, [conversationId]);

  useEffect(() => {
    if (!conversationId) return undefined;
    setActiveMethodId(getSelectedMethod(conversationId));
    return subscribeSelectedMethod(conversationId, (mid) => {
      setActiveMethodId(mid || null);
    });
  }, [conversationId]);

  useEffect(() => {
    const fid = spec?.form_id || null;
    if (fid && fid !== animatedFormIdRef.current) {
      animatedFormIdRef.current = fid;
      // Bump key to remount the wrapper so the CSS animation re-fires.
      setAppearKey((k) => k + 1);
      // Reset dismissal state when a NEW form arrives — old
      // dismissal isn't relevant to a fresh connection attempt.
      setDismissedStatus(null);
    }
    if (!fid) {
      animatedFormIdRef.current = null;
      setDismissedStatus(null);
    }
  }, [spec?.form_id]);

  // Status toast disabled — LLM feedback should land in the chat
  // only, not duplicated inside the form panel. The chat already
  // surfaces every progress / tool-result event, and a toast inside
  // the form just made the surface feel busy. Kept the local
  // `dismissedStatus` state untouched in case we want a different
  // in-form indicator in the future.
  const showStatusToast = false;

  const startBrowserOAuthPoll = (state, successTitle, formId, engine) => {
    const deadline = Date.now() + BROWSER_OAUTH_TIMEOUT_MS;
    // A check can outlast the interval, so a later tick may already be in
    // flight when one settles; only the first settled outcome counts.
    let settled = false;
    oauthPollRef.current = setInterval(async () => {
      try {
        if (settled) return;
        if (Date.now() > deadline) {
          settled = true;
          clearInterval(oauthPollRef.current);
          setBusy(false);
          patchForm(conversationId, {
            form_id: formId,
            _is_probing: false,
            form_error: 'Sign-in timed out. Please try again.',
            _is_success: false,
          });
          return;
        }
        const outcome = await pollConnectorOAuth(state);
        if (settled) return;
        if (outcome?.status === 'success') {
          settled = true;
          clearInterval(oauthPollRef.current);
          setBusy(false);
          // Bring this tab back to the foreground now that sign-in
          // finished — mirrors desktop regaining window focus once its
          // own browser-tab OAuth flow completes (ENG-2190). Doesn't
          // depend on a popup reference (window.open()'s return value is
          // discarded above — noopener-adjacent by not being captured at
          // all) — the sign-in tab closes itself from the web app's
          // /oauth/finish page once the finish saved the connection.
          try { window.focus(); } catch { /* best effort */ }
          try { await fetchDatasources(); } catch { /* best effort */ }
          patchForm(conversationId, {
            form_id: formId,
            _is_probing: false,
            _is_success: true,
            title: successTitle,
            subtitle: t('dataVault.saved.now', { product: productName('Cowork') }),
          });
          // Same source_type as the desktop branches that start this flow.
          trackDataSourceConnected(engine);
        } else if (outcome?.status === 'error') {
          settled = true;
          clearInterval(oauthPollRef.current);
          setBusy(false);
          patchForm(conversationId, {
            form_id: formId,
            _is_probing: false,
            form_error: outcome.error || t('dataVault.oauth.signInFailed'),
            _is_success: false,
          });
        }
      } catch { /* keep polling */ }
    }, BROWSER_OAUTH_POLL_MS);
  };

  const handleAction = async ({ id, kind, values, skipped, authMethod, replaceName }) => {
    if (!spec) return;
    setError('');
    setReplacePrompt(null);

    // Nothing left to submit branch — two intents:
    //   • view_connectors → route to the Connect Apps and Data page,
    //     then clear the panel
    //   • dismiss / cancel → just clear the panel
    // The connection is already stored either way; nothing to dispatch back
    // to anton. A pending cloud database belongs here too: its credential is
    // in auth and a separate check decides the rest, so routing these buttons
    // through the generic paths would send a chat message on Close and
    // attempt a duplicate create on View connections.
    if (spec._is_success || spec._datasource_pending) {
      if (id === 'view_connectors') {
        onNavigateToConnectors?.();
      }
      handleClose();
      return;
    }

    // A custom connector connects through its own check, never through the
    // chat: Cancel only closes the panel and nothing reaches the turn.
    if (spec._custom_connect) {
      if (kind === 'cancel') {
        handleClose();
        return;
      }
      setBusy(true);
      try {
        const connection = await connectCustomConnector(
          spec._custom_connect.connectorId,
          customConnectPayload(values, userLabel.trim() || spec._custom_connect.label),
        );
        patchForm(conversationId, {
          form_id: spec.form_id,
          _is_probing: false,
          form_error: '',
          _is_success: true,
          // The form's Connect and Cancel would override the success screen's own buttons.
          actions: null,
          title: `Connected ${connection?.name || spec._custom_connect.label}`,
          subtitle: connectSuccessSubtitle(spec, values, skipped),
        });
        window.dispatchEvent(new CustomEvent('anton:connections-changed'));
      } catch (e) {
        patchForm(conversationId, { form_id: spec.form_id, _is_probing: false, form_error: describeConnectFailure(e) });
      } finally {
        setBusy(false);
      }
      return;
    }

    // Parse-error recovery — when the form is the synthetic
    // "fm_parse_error" spec the markdown extension publishes, the
    // primary action just dispatches a recovery message back to
    // anton so it can re-emit a clean form. No staging needed.
    if (spec._is_error) {
      if (id === 'retry' && kind === 'primary') {
        onContinue?.({
          text: (
            'The data-vault-form spec you just emitted did not parse as valid '
            + 'JSON' + (spec.form_error ? ` (${spec.form_error})` : '') + '. '
            + 'Please call `request_credentials` again — the tool returns the '
            + 'block already formatted, so you only need to provide the spec '
            + 'object and include the returned markdown verbatim.'
          ),
          payload: { kind: 'retry_form', form_id: spec.form_id },
        });
      }
      // Any action on the error form clears it from the side panel
      // so a successful retry can replace it cleanly.
      return;
    }

    // Cancel — short-circuit, just send a continuation with cancel.
    if (kind === 'cancel') {
      onContinue?.(buildContinuation({
        spec, action: id, kind, submissionId: null, skipped: skipped || [],
        fieldNames: [],
      }));
      return;
    }

    // PostHog projects are account-scoped. Users know their project by name,
    // not the numeric ID that the connector engine needs, so discover choices
    // before posting the generic connector submission. Only applies to the
    // personal-API-key method — browser_oauth_builtin has no personal_api_key/
    // host fields to probe with (its own branch below handles project context
    // differently, or not at all yet).
    if (spec._connector_id === 'posthog' && kind === 'primary'
      && authMethod !== 'browser_oauth_builtin'
      && !String(values?.project_id || '').trim()
      && !String(values?.posthog_project_choice || '').trim()) {
      setBusy(true);
      try {
        const result = await discoverPostHogProjects({
          personalApiKey: values?.personal_api_key,
          host: values?.host,
          customHost: values?.custom_host,
        });
        const options = (result.projects || []).map((project) => ({
          value: String(project.id),
          label: project.name || t('dataVault.posthog.project', { id: project.id }),
        }));
        if (!options.length) {
          throw new Error(t('dataVault.posthog.none'));
        }
        patchForm(conversationId, {
          form_id: spec.form_id,
          form_error: null,
          subtitle: t('dataVault.posthog.choose'),
          methods: {
            [authMethod || 'personal-api-key']: {
              fields: {
                posthog_project_choice: {
                  name: 'posthog_project_choice',
                  label: t('dataVault.posthog.label'),
                  type: 'select',
                  required: true,
                  options,
                  help: t('dataVault.posthog.help'),
                },
              },
            },
          },
        });
      } catch (err) {
        setError(err?.message || t('dataVault.posthog.findFailed'));
      } finally {
        setBusy(false);
      }
      return;
    }

    // Built-in browser OAuth — user clicked Submit after filling any
    // required fields (e.g. developer token for Google Ads). 'mcp' drives
    // the identical host.oauthConnect() PKCE call — HubSpot's MCP Auth App
    // (ENG-487) is OAuth 2.1 + PKCE with a fixed client_id/secret, same
    // shape as browser_oauth_builtin, just a different method id since it
    // authenticates against HubSpot's MCP server rather than its REST API.
    if ((authMethod === 'browser_oauth_builtin' || authMethod === 'mcp') && kind === 'primary') {
      const engine = spec.engine || spec._connector_id || 'google_drive';
      const providerLabel = providerNameFromSpec(spec);
      const successTitle = t('dataVault.providerConnected', { provider: providerLabel });
      setBusy(true);
      setError('');

      if (host.isElectron) {
        // Electron — main process owns the full PKCE flow, keychain storage,
        // /save call, and refresh loop start. Renderer gets { ok, name } back.
        patchForm(conversationId, {
          form_id: spec.form_id,
          _is_probing: true,
          status_text: t('dataVault.oauth.waiting', { provider: providerLabel }),
          form_error: null,
        });
        try {
          const result = await host.oauthConnect({ engine, name: values?.label || '', extraFields: values || {} });
          if (!result || result.ok === false) throw new Error(result?.reason || t('dataVault.oauth.failed'));
          setBusy(false);
          try { await fetchDatasources(); } catch { /* best effort */ }
          patchForm(conversationId, {
            form_id: spec.form_id,
            _is_probing: false,
            _is_success: true,
            title: successTitle,
            subtitle: t('dataVault.saved.now', { product: productName('Cowork') }),
          });
          trackDataSourceConnected(engine);
          // The chat continuation stays in English: it is addressed to the agent.
          onContinue?.({ text: `Connected ${providerLabel} connected — saved to the data vault.` });
        } catch (e) {
          patchForm(conversationId, { form_id: spec.form_id, _is_probing: false, form_error: e?.message || t('dataVault.oauth.failed') });
          setBusy(false);
        }
        return;
      }

      // Web fallback — server-side redirect flow.
      const serviceId = getOAuthMethod(spec, authMethod)?.oauth?.service_id;
      if (!serviceId) {
        setError(t('dataVault.oauth.noConfig', { engine }));
        setBusy(false);
        return;
      }
      try {
        const result = await startConnectorOAuth(serviceId, { extraFields: values || {} });
        if (!result?.authUrl || !result?.state) throw new Error(t('dataVault.oauth.startFailedServer', { provider: providerLabel }));
        window.open(result.authUrl, '_blank');
        patchForm(conversationId, { form_id: spec.form_id, _is_probing: true, status_text: t('dataVault.oauth.waiting', { provider: providerLabel }), form_error: null });
        startBrowserOAuthPoll(result.state, successTitle, spec.form_id, engine);
      } catch (e) {
        patchForm(conversationId, { form_id: spec.form_id, _is_probing: false, form_error: e?.message || t('dataVault.oauth.startFailed', { provider: providerLabel }) });
        setBusy(false);
      }
      return;
    }

    // OAuth submit — when the active method declares
    // `submit_action: "oauth_launch"`, run the PKCE browser flow
    // before handing off to the save path. We resolve client_id /
    // secret from the spec (Pattern A — hosted) or the user's
    // values (Pattern B — BYOK), call the main-process helper, and
    // augment the values with the resulting refresh_token + scope
    // so the vault sees a complete credentials payload.
    const activeMethodSpec = (() => {
      const id = authMethod;
      if (!id || !Array.isArray(spec.methods)) return null;
      return spec.methods.find((m) => m.id === id) || null;
    })();
    // Modify-flow synthetic method (`__edit_current__`) carries
    // `_underlying_method` — the saved record's real auth method id.
    // Server-side validation rejects unknown ids, so we always send
    // the underlying real id over the wire while keeping the
    // synthetic id locally for resolving the active spec entry.
    // `wireMethodId` falls through to `authMethod` for ordinary
    // (non-synthetic) methods so create-flow behaviour is unchanged.
    const wireMethodId = activeMethodSpec?._underlying_method || authMethod;
    const connectionName = replaceName || spec._existing_name || spec.name || '';
    if (activeMethodSpec?.submit_action === 'oauth_launch' && kind === 'primary') {
      const oauthMeta = activeMethodSpec.oauth || {};
      const clientId = oauthMeta.client_id || (values && values.client_id) || '';
      const clientSecret = oauthMeta.client_secret || (values && values.client_secret) || undefined;
      if (!clientId) {
        setError(t('dataVault.oauth.missingClientId'));
        return;
      }
      if (!oauthMeta.auth_url || !oauthMeta.token_url || !Array.isArray(oauthMeta.scopes)) {
        setError(t('dataVault.oauth.incompleteMeta'));
        return;
      }

      // ── Web shell: redirect-based OAuth ──────────────────────────
      // No Electron main process → no loopback PKCE. Drive the
      // server-side redirect flow instead: server mints the auth URL,
      // we open it, the provider redirects to the server callback
      // (which exchanges the code AND saves the vault record), and we
      // poll for the outcome. Requires a connector id — an LLM-emitted
      // form without one can't use this path (the server keys the
      // save on the connector id).
      if (host.isWeb) {
        const connectorId = spec._connector_id || null;
        if (!connectorId) {
          setError(PLATFORM_UI
            ? t('dataVault.oauth.noBrowserDesktop')
            : t('dataVault.oauth.noBrowser'));
          return;
        }
        setBusy(true);
        // Open the popup window SYNCHRONOUSLY, inside the click gesture,
        // BEFORE the async `startConnectorOAuth`. If we opened it after
        // the await, the broken user-gesture chain would trip popup
        // blockers. We point it at about:blank now and redirect it to
        // the real auth URL once the server returns it. Falls back to
        // host.openExternal if the browser still blocked the popup.
        let popup = null;
        try { popup = window.open('', '_blank'); } catch { popup = null; }
        try {
          const started = await startConnectorOAuth(connectorId, {
            method: wireMethodId || activeMethodSpec.id || null,
            name: spec._existing_name || '',
            clientId,
            clientSecret,
          });
          if (!started?.authUrl || !started?.state) {
            if (popup) { try { popup.close(); } catch {} }
            setError(t('dataVault.oauth.startFlowFailed'));
            setBusy(false);
            return;
          }
          // Send the (already-open) tab to the consent screen. The
          // callback sends it on to the web app's /oauth/finish page,
          // which finishes the sign-in. If the popup was blocked, fall back to the
          // host's opener (new tab or, in Electron, the OS browser).
          if (popup) {
            try { popup.location.href = started.authUrl; }
            catch { await host.openExternal(started.authUrl); }
          } else {
            await host.openExternal(started.authUrl);
          }

          // Poll until the server-side callback reports a terminal
          // state. ~3 min budget at 2s intervals; the server's pending
          // entry expires at 10 min so this never polls a dead state
          // forever.
          const POLL_MS = 2000;
          const MAX_POLLS = 90;
          let outcome = null;
          for (let i = 0; i < MAX_POLLS; i++) {
            await new Promise((r) => setTimeout(r, POLL_MS));
            let status;
            try {
              status = await pollConnectorOAuth(started.state);
            } catch {
              continue; // transient — keep polling
            }
            if (status?.status === 'success') { outcome = status; break; }
            if (status?.status === 'error') {
              setError(status.error || t('dataVault.oauth.failed'));
              setBusy(false);
              return;
            }
            if (status?.status === 'expired') {
              setError(t('dataVault.oauth.expired'));
              setBusy(false);
              return;
            }
            // 'pending' → keep waiting.
          }
          if (!outcome) {
            setError(t('dataVault.oauth.timeout'));
            setBusy(false);
            return;
          }
          // Bring the app tab back to the foreground now that sign-in
          // finished — mirrors desktop regaining window focus once its
          // own browser-tab OAuth flow completes. The popup
          // also closes itself from the web app's /oauth/finish page once
          // the finish saved the connection — this is just the faster path
          // for the case where `popup` is a live reference. It isn't
          // always: the popup-blocked fallback above routes through
          // host.openExternal() instead, which opens a new tab without
          // keeping a reference to it at all — that case (and the
          // browser_oauth_builtin path above, which never captures a
          // reference either) relies solely on the finish page to close
          // the tab.
          if (popup) { try { popup.close(); } catch {} }
          try { window.focus(); } catch {}
          // The finish page already persisted the connection — just
          // flip the form into its success branch + recap in chat.
          patchForm(conversationId, {
            form_id: spec.form_id,
            _is_success: true,
            title: t('dataVault.providerConnected', { provider: outcome.label || connectorId }),
            subtitle: t('dataVault.saved.can', { product: productName('Cowork') }),
          });
          trackDataSourceConnected(connectorId);
          onContinue?.({
            text: `Connected ${outcome.label || connectorId} — saved to the data vault.`,
          });
        } catch (e) {
          setError(e?.message || t('dataVault.oauth.failed'));
          setBusy(false);
        }
        return;
      }

      setBusy(true);
      try {
        const result = await host.oauthConnect({
          authUrl: oauthMeta.auth_url,
          tokenUrl: oauthMeta.token_url,
          clientId,
          clientSecret,
          scopes: oauthMeta.scopes,
          extraAuthParams: oauthMeta.extra_auth_params,
          redirectPort: oauthMeta.redirect_port,
        });
        if (!result || result.ok === false) {
          setError(result?.reason || t('dataVault.oauth.failed'));
          setBusy(false);
          return;
        }
        // Build the credentials payload. client_id / client_secret are kept
        // for BYOK flows — the engine needs them for refresh-token exchanges.
        const oauthValues = {
          ...(values || {}),
          client_id: clientId,
          ...(clientSecret ? { client_secret: clientSecret } : {}),
          refresh_token: result.refresh_token || '',
          access_token: result.access_token || '',
          scope: result.scope || (oauthMeta.scopes || []).join(' '),
          token_type: result.token_type || 'Bearer',
          user_label: userLabel,
        };
        // OAuth submits go through the connector-aware save endpoint —
        // not the legacy datasources path that validates against
        // Anton-core's built-in engine schemas (which would reject
        // a refresh_token-shaped payload). Falls back to the agent
        // path when the spec hasn't been stamped with a connector id
        // (e.g. an LLM-emitted form rather than a registry pick).
        const connectorId = spec._connector_id || null;
        if (connectorId) {
          try {
            const saved = await saveConnector(connectorId, {
              // `wireMethodId` resolves the synthetic
              // `__edit_current__` modify-flow method to the real
              // saved method id; for ordinary methods this is just
              // `authMethod` (unchanged from before).
              method: wireMethodId || activeMethodSpec.id || null,
              // Modify-flow stamps the existing connection name on
              // the spec so the save lands on the same vault row
              // (`(engine, name)` is the row key). Without this the
              // server falls back to `uuid.uuid4().hex[:8]` and we
              // end up with a sibling entry instead of an update.
              name: connectionName,
              values: oauthValues,
            });
            // Reconcile with the authoritative value — the server may
            // have de-duplicated it (e.g. appended " 2") or computed a
            // default when none was typed.
            if (saved.user_label) setUserLabel(saved.user_label);
            // Flip the form into its success branch so the user gets
            // a clear "connected" affordance + the standard
            // Close / View connectors actions.
            patchForm(conversationId, {
              form_id: spec.form_id,
              _is_success: true,
              title: t('dataVault.providerConnected', { provider: saved.label || connectorId }),
              subtitle: t('dataVault.saved.agent'),
            });
            trackDataSourceConnected(connectorId);
            // Surface a one-line confirmation in the chat too.
            onContinue?.({
              text: `Connected ${saved.label || connectorId} — saved to the data vault.`,
            });
          } catch (e) {
            setError(e?.message || t('dataVault.saveFailed'));
            setBusy(false);
          }
        } else if (onSubmit) {
          // Spec wasn't stamped with a connector id — fall back to
          // the legacy agent path with the augmented values. We
          // route via `wireMethodId` so modify-flow submissions
          // resolve to the saved method's real id, not the
          // synthetic `__edit_current__`.
          await onSubmit({
            formId: spec.form_id,
            formSpec: wireMethodId
              ? { ...spec, auth_method: wireMethodId, selected_method: wireMethodId }
              : spec,
            values: oauthValues,
            skipped: skipped || [],
            name: connectionName,
            method: wireMethodId || null,
          });
        }
      } catch (e) {
        setError(e?.message || t('dataVault.oauth.failed'));
        setBusy(false);
      }
      return;
    }

    setBusy(true);
    try {
      const submissionValues = { ...(values || {}) };
      /* The discovered picker and the manual Project ID box both feed
         `project_id`, so one of them has to win when both carry a value.
         A typed id wins: it is the one still visible on screen, and a user
         who picks a project and then types over it has corrected
         themselves. `posthog_project_choice` is a UI-only field and never
         reaches the wire either way. */
      if (spec._connector_id === 'posthog') {
        const typedProjectId = String(submissionValues.project_id || '').trim();
        if (!typedProjectId && submissionValues.posthog_project_choice) {
          submissionValues.project_id = submissionValues.posthog_project_choice;
        }
        delete submissionValues.posthog_project_choice;
      }
      // Cloud datasource: straight to the relay, never through the chat
      // submission stream. The credential belongs to auth and this form is
      // dedicated entry kept out of the conversation, so nothing about it is
      // narrated into a turn. The relay answers with the connection, and its
      // status decides what the user sees: auth creates one `pending` and
      // only the gateway's probe completion moves it to verified or failed.
      if (spec._cloud_datasource) {
        const payload = buildDatasourcePayload({
          spec,
          method: wireMethodId || spec.selected_method || null,
          values: submissionValues,
          // The label field is the name, on an edit too: the relay renames a
          // connection it is sent a new name for, so the stored name is only
          // the fallback for a label left empty.
          name: userLabel || connectionName,
        });
        const edit = spec._datasource_edit;
        // Saved in the person's cloud from the desktop (ENG-4938): the same
        // relay, reached through the cloud pass-through.
        const calls = spec._cloud_target
          ? cloudApi
          : { editDatasourceConnection, createDatasourceConnection };
        let connection;
        try {
          connection = edit
            ? await calls.editDatasourceConnection(edit.id, payload, edit.expectedRevision)
            : await calls.createDatasourceConnection(payload);
        } catch (e) {
          if (spec._cloud_target && isCloudAddressRefusal(e)) {
            patchForm(conversationId, { form_id: spec.form_id, _is_probing: false, status_text: '', form_error: t('dataVault.location.addressRefused'), _cloud_address_refused: true });
            setBusy(false);
            return;
          }
          if (spec._cloud_target && e?.cloudKind === 'signedOut') throw new Error(t('dataVault.location.signInFirst'), { cause: e });
          if (spec._cloud_target && e?.cloudKind === 'unreachable') throw new Error(t('dataVault.location.unreachable'), { cause: e });
          throw e;
        }
        const state = describeConnectionState(connection);
        // The cloud connects from MindsHub's servers, and its own check refused
        // the address: say so plainly and offer This computer.
        const addressRefused = spec._cloud_target && state.kind === 'failed' && isCloudAddressRefusal(connection);
        patchForm(conversationId, {
          // Without the form id the store treats this as a different form and
          // replaces the spec outright, which leaves a failed capture looking
          // at an empty form with its fields and values gone.
          form_id: spec.form_id,
          _is_probing: false,
          status_text: '',
          // `state.detail` is auth's own "validation failed", which is all it
          // stores; the hint is the only text that tells anyone what to change.
          form_error: state.kind === 'failed'
            ? (addressRefused ? t('dataVault.location.addressRefused') : (state.hint || state.detail || state.title))
            : '',
          _cloud_address_refused: addressRefused,
          // A failed connection is already stored, so submitting the corrected
          // form again has to edit that one. Creating a second would earn a
          // duplicate-name refusal and leave the first sitting there failed.
          ...(state.kind === 'failed' && connection?.id
            ? {
              _datasource_edit: { id: connection.id, expectedRevision: connection.revision },
              // The error card replaces the form, so returning to it starts
              // from an empty one. Saying so beats letting someone press
              // Connect on a blank password and read a second refusal.
              subtitle: t('dataVault.datasource.retryNote'),
            }
            : {}),
          ...(state.kind === 'verified'
            ? { _is_success: true, title: state.title, subtitle: t('dataVault.datasource.ready', { name: connection.name }) }
            : {}),
          ...(state.kind === 'pending'
            ? { _datasource_pending: true, title: state.title, subtitle: state.detail }
            : {}),
          _datasource_connection_id: connection?.id ?? null,
        });
        if (state.kind === 'verified') trackDataSourceConnected(spec._connector_id || spec.engine || 'datasource');
        // The connections page and the composer's per-conversation toggles
        // both hold their own copy of this list; this is how they learn.
        window.dispatchEvent(new CustomEvent('anton:connections-changed'));
        setBusy(false);
        return;
      }
      if (!connectionName) {
        // Advisory: a failed check must not stop the user connecting.
        let replaces = null;
        try {
          replaces = await fetchSubmissionReplaces({
            formId: spec.form_id,
            formSpec: wireMethodId ? { ...spec, auth_method: wireMethodId, selected_method: wireMethodId } : spec,
            values: { ...submissionValues, user_label: userLabel },
            skipped: skipped || [],
            method: wireMethodId || null,
          });
        } catch (e) {
          console.warn('Could not check whether this connection replaces a saved one', e);
        }
        if (replaces?.name) {
          setReplacePrompt({ ...replaces, action: { id, kind, values, skipped, authMethod } });
          return;
        }
      }
      // Endpoint-as-agent path: hand the submission off to the
      // host (App.jsx → handleSubmitDataVaultForm). It opens an SSE
      // stream against /v1/datavault/submissions and pipes the
      // events into the conversation as a fresh assistant turn.
      // The agent does the validation / save / patch decisions
      // server-side without round-tripping through the LLM.
      if (onSubmit) {
        await onSubmit({
          formId: spec.form_id,
          // Spread the chosen auth_method into the spec we send so
          // the server-side agent reads it from `spec.auth_method`
          // (its existing entry point) AND keeps
          // `spec.selected_method` for any logic that reads it
          // directly. Use `wireMethodId` so the synthetic modify
          // method (`__edit_current__`) resolves to the real saved
          // method id — server-side spec validation only knows the
          // real ones.
          formSpec: wireMethodId
            ? { ...spec, auth_method: wireMethodId, selected_method: wireMethodId }
            : spec,
          values: { ...submissionValues, user_label: userLabel },
          skipped: skipped || [],
          name: connectionName,
          method: wireMethodId || null,
        });
        // The stream itself is not awaited; it pumps events into ChatView
        // state directly. Only a submission the host holds back returns a
        // promise, and the panel stays busy until that one has started.
      } else {
        // Legacy fallback — used by any host that hasn't wired
        // onSubmit (older tests, embeds). Stages the values without
        // streaming and posts a recap message into chat.
        const result = await submitDataVaultForm({
          formId: spec.form_id,
          conversationId,
          formSpec: spec,
          values: { ...submissionValues, user_label: userLabel },
          skipped: skipped || [],
          name: connectionName,
          method: wireMethodId || null,
        });
        onContinue?.(buildContinuation({
          spec, action: id, kind,
          submissionId: result?.submission_id,
          skipped: skipped || [],
          fieldNames: Object.keys(values || {}),
        }));
      }
    } catch (e) {
      // The relay names this one, and only this one, as a conflict: the
      // connection moved on while this form was open, so the revision the
      // form carries is no longer the one to edit.
      setError(
        e?.code === 'stale_version'
          ? t('dataVault.staleVersion')
          : (e?.message || t('dataVault.submitFailed')),
      );
    } finally {
      setBusy(false);
    }
  };

  if (!spec) return null;

  // Applies the server's answer to a waiting test: the next question, the
  // preview to confirm, or a patch that ends it.
  const answerPendingTest = async (call, { saved = false } = {}) => {
    const pending = getPendingTest(conversationId);
    if (!pending || testBusy) return;
    setTestBusy(true);
    setTestError('');
    try {
      const answer = await call(pending);
      const next = pendingTestFromAnswer(pending.formId, answer);
      if (saved && answer?.saved_slug) {
        trackDataSourceConnected(spec?.engine || spec?._connector_id || 'custom');
        window.dispatchEvent(new CustomEvent('anton:connections-changed'));
      }
      // A new form or test replaced this one while the server answered.
      if (getPendingTest(conversationId) !== pending) {
        if (next) cancelPendingTestOnServer(next, TEST_ENDED);
        return;
      }
      if (next) {
        setPendingTest(conversationId, next);
        return;
      }
      clearPendingTest(conversationId);
      if (answer?.patch) patchForm(conversationId, answer.patch);
    } catch (err) {
      if (getPendingTest(conversationId) !== pending) return;
      if (err?.status === 404) {
        clearPendingTest(conversationId);
        patchForm(conversationId, { form_id: spec?.form_id, form_error: t('dataVault.connectionTest.notWaiting') });
      } else {
        setTestError(err?.message || t('dataVault.connectionTest.failed'));
      }
    } finally {
      setTestBusy(false);
    }
  };

  // The user can always dismiss the form panel — even after a
  // successful save where there's no useful action left, or while
  // a stuck/abandoned form is sitting there. Clears the form from
  // the conversation's store; the panel unmounts.
  const handleClose = () => {
    dropPendingTest(conversationId);
    // Host may own dismissal (e.g. returning the user to where they opened
    // the connect flow, ENG-1534); fall back to a plain form-clear.
    if (onClose) { onClose(conversationId); return; }
    if (conversationId) clearForm(conversationId);
  };

  // Resolve the active method spec so the breadcrumb header can show
  // its label. Falls back to `spec.selected_method` so a server-side
  // pre-pick still surfaces in the header.
  const resolvedActiveMethodId = activeMethodId || spec.selected_method || null;
  const activeMethodSpec = (Array.isArray(spec.methods) && resolvedActiveMethodId)
    ? (spec.methods.find((m) => m.id === resolvedActiveMethodId) || null)
    : null;
  const onBackToOptions = () => {
    if (!conversationId) return;
    setSelectedMethod(conversationId, null);
    // Modify-flow opens directly on the saved method by stamping
    // `selected_method` on the spec itself. Clearing the per-
    // conversation override above isn't enough — the form's resolver
    // falls back to `spec.selected_method` and stays on the same
    // method. Patch the spec to drop it so the picker actually
    // re-engages. No-op for create flows where `selected_method`
    // wasn't set in the first place.
    if (spec?.selected_method) {
      patchForm(conversationId, { form_id: spec.form_id, selected_method: null });
    }
  };

  return (
    // `key` flips when a NEW form_id arrives, so React remounts the
    // wrapper and the appearance animation fires fresh. Patches that
    // only update the existing form (status_text, fields…) keep the
    // same form_id → no remount → no re-animation.
    <div
      key={appearKey}
      // The <Modal> around it draws the card (border, radius, shadow).
      className="relative bg-surface"
      style={{
        // Highlight ring driven from outside (e.g. the chat's
        // connect-intro bubble on hover). Inset, so the modal's clipping
        // can't hide it.
        boxShadow: highlighted
          ? 'inset 0 0 0 2px var(--accent)'
          : 'none',
        transition: 'box-shadow var(--dur-hover) ease',
        animation: 'dvf-appear var(--dur-layout) var(--ease-out) both',
      }}
    >
      {/* Header bar — during the connect flow it's the
          "← Back to options · <method>" navigation (when a method is
          active) or a plain "Connect" label. On the SUCCESS screen the
          breadcrumb is dropped — the connection is done, there's nothing
          to go back to — leaving just the close button (ENG-1534). The X
          sits flush right in every case. While a connection test waits
          it reads "Connect", so no form text sits above Allow or Confirm. */}
      <div className="flex items-stretch border-b border-t-0 border-x-0 border-solid border-line min-h-[42px]">
        {spec._is_success ? (
          <div className="flex-1 min-w-0" />
        ) : activeMethodSpec && !pendingTest ? (
          <button
            type="button"
            onClick={onBackToOptions}
            disabled={busy}
            className="flex-1 min-w-0 flex items-center gap-2 px-[14px] py-0 bg-transparent border-0 text-left font-[family-name:var(--font-body)]"
            style={{
              cursor: busy ? 'not-allowed' : 'pointer',
              opacity: busy ? 0.6 : 1,
              transition: 'background var(--dur-hover) ease',
            }}
            onMouseOver={(e) => { if (!busy) e.currentTarget.style.background = 'var(--surface-2)'; }}
            onMouseOut={(e) => { e.currentTarget.style.background = 'transparent'; }}
          >
            <span className="text-accent text-[13px] font-semibold inline-flex items-center gap-1 shrink-0">
              <span aria-hidden>{'←'}</span>
              {t('dataVault.backToOptions')}
            </span>
            <span className="text-ink-4 text-sm overflow-hidden text-ellipsis whitespace-nowrap min-w-0 flex-1">
              · {activeMethodSpec.label || activeMethodSpec.id}
            </span>
          </button>
        ) : (
          <div className="flex-1 min-w-0 flex items-center px-[14px] py-0 font-[family-name:var(--font-body)] text-[13px] font-semibold text-ink tracking-[0] overflow-hidden text-ellipsis whitespace-nowrap">
            {t('connections.connect')}
          </div>
        )}
        <Tooltip content={t('dataVault.closeForm')}>
          <button
            type="button"
            onClick={handleClose}
            aria-label={t('dataVault.closeForm')}
            className="shrink-0 w-[38px] self-stretch bg-transparent border-0 text-ink-4 inline-grid place-items-center cursor-pointer"
            style={{ transition: 'color var(--dur-hover) ease, background var(--dur-hover) ease' }}
            onMouseOver={(e) => { e.currentTarget.style.color = 'var(--ink)'; e.currentTarget.style.background = 'var(--surface-2)'; }}
            onMouseOut={(e) => { e.currentTarget.style.color = 'var(--ink-4)'; e.currentTarget.style.background = 'transparent'; }}
          >
            {Ico.close ? Ico.close(14) : <span className="text-[16px] leading-none">×</span>}
          </button>
        </Tooltip>
      </div>

      <div className="pt-[10px] px-[14px] pb-[14px]">
        {pendingTest ? (
          <ConnectorTestPrompt
            pending={pendingTest}
            busy={testBusy}
            error={testError}
            onAllow={() => answerPendingTest((p) => allowConnectorTestHost(p.id))}
            onConfirm={() => answerPendingTest((p) => confirmConnectorTest(p.id), { saved: true })}
            onCancel={() => {
              dropPendingTest(conversationId, TEST_DECLINED);
              patchForm(conversationId, { form_id: spec.form_id, _awaiting_confirmation: false, _awaiting_private_approval: false, status_text: null });
            }}
          />
        ) : spec._is_probing ? (
          /* Probe running — replace the form with a spinner so the
             popup shows clear progress instead of appearing frozen. */
          <div className="flex flex-col items-center justify-center pt-8 px-5 pb-[36px] gap-3">
            <span
              aria-hidden
              className="block w-[22px] h-[22px] rounded-full"
              style={{
                border: '2.5px solid color-mix(in srgb, var(--accent) 25%, transparent)',
                borderTopColor: 'var(--accent)',
                animation: 'spin 720ms linear infinite',
              }}
            />
            <span className="text-ink-2 text-[13px] text-center">
              {spec.status_text || t('dataVault.testing')}
            </span>
          </div>
        ) : spec.form_error && !spec._is_error ? (
          /* Probe returned failure — show error card + Try again. */
          <div className="flex flex-col gap-3 pt-1 px-0 pb-[2px]">
            <Alert variant="danger" title={t('dataVault.connectionFailed')}>
              <div className="text-sm text-ink-2 leading-[1.55]">
                {spec.form_error}
              </div>
              {spec.subtitle && (
                <div className="text-sm text-ink-3 leading-[1.4] mt-[6px]">
                  {spec.subtitle}
                </div>
              )}
            </Alert>
            <Button
              variant="primary"
              onClick={() => {
                const fieldsPatch = {};
                if (Array.isArray(spec.fields)) {
                  for (const f of spec.fields) {
                    if (f?.name) fieldsPatch[f.name] = { status: null };
                  }
                }
                const methodsPatch = {};
                if (Array.isArray(spec.methods)) {
                  for (const m of spec.methods) {
                    if (!m?.id) continue;
                    const mf = {};
                    if (Array.isArray(m.fields)) {
                      for (const f of m.fields) {
                        if (f?.name) mf[f.name] = { status: null };
                      }
                    }
                    if (Object.keys(mf).length) methodsPatch[m.id] = { fields: mf };
                  }
                }
                patchForm(conversationId, {
                  form_id: spec.form_id,
                  form_error: null,
                  _is_probing: false,
                  status_text: null,
                  ...(Object.keys(fieldsPatch).length ? { fields: fieldsPatch } : {}),
                  ...(Object.keys(methodsPatch).length ? { methods: methodsPatch } : {}),
                });
              }}
              className="self-start"
            >
              {t('datasource.tryAgain')}
            </Button>
            {spec._cloud_address_refused && spec._location_choice && (
              <Button
                onClick={() => setForm(conversationId, specForLocation(spec._location_choice, CONNECTOR_LOCATION.LOCAL))}
                className="self-start"
              >
                {t('dataVault.location.useThisComputer')}
              </Button>
            )}
          </div>
        ) : (
          /* Normal / success / parse-error state — render the form as usual. */
          <>
            {showStatusToast && (
              <div
                key={spec.status_text}
                className="flex items-center gap-[10px] mb-3 pt-2 pr-[10px] pb-2 pl-3 rounded-card-row text-ink-2 text-sm"
                style={{
                  background: 'color-mix(in srgb, var(--accent) 10%, var(--surface))',
                  border: '1px solid color-mix(in srgb, var(--accent) 30%, transparent)',
                  animation: 'dvf-appear var(--dur-layout) var(--ease-out) both',
                }}
              >
                <span
                  aria-hidden
                  className="w-[11px] h-[11px] flex-[0_0_11px] rounded-full"
                  style={{
                    border: '2px solid color-mix(in srgb, var(--accent) 30%, transparent)',
                    borderTopColor: 'var(--accent)',
                    animation: 'spin 720ms linear infinite',
                  }}
                />
                <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap">
                  {spec.status_text}
                </span>
                <Tooltip content={t('share.dismiss')}>
                  <button
                    type="button"
                    onClick={() => setDismissedStatus(spec.status_text)}
                    aria-label={t('dataVault.dismissStatus')}
                    className="w-[20px] h-[20px] rounded-[5px] bg-transparent border-0 p-0 text-ink-4 inline-grid place-items-center cursor-pointer flex-[0_0_20px]"
                    style={{ transition: 'color var(--dur-hover) ease, background var(--dur-hover) ease' }}
                    onMouseOver={(e) => { e.currentTarget.style.color = 'var(--ink)'; e.currentTarget.style.background = 'var(--surface-2)'; }}
                    onMouseOut={(e) => { e.currentTarget.style.color = 'var(--ink-4)'; e.currentTarget.style.background = 'transparent'; }}
                  >
                    {Ico.close ? Ico.close(12) : <span className="text-base leading-none">×</span>}
                  </button>
                </Tooltip>
              </div>
            )}
            {spec._location_choice && !spec._location_choice.locked && !spec._is_success && !spec._datasource_edit && (
              <div className="mb-4">
                <LocationChoice
                  value={spec._location_choice.location}
                  onChange={(next) => setForm(conversationId, specForLocation(spec._location_choice, next))}
                  label={t('dataVault.location.label')}
                  localLabel={t('dataVault.location.local')}
                  localDescription={t('dataVault.location.localDescription')}
                  cloudLabel={t('dataVault.location.cloud')}
                  cloudDescription={t('dataVault.location.cloudDescription')}
                  cloudDisabledReason={spec._location_choice.disabledReasonKey ? t(`dataVault.location.${spec._location_choice.disabledReasonKey}`) : ''}
                  cloudHelp={t('dataVault.location.cloudHelp')}
                  cloudHelpLabel={t('dataVault.location.cloudHelpLabel')}
                  disabled={busy}
                />
              </div>
            )}
            <DataVaultForm
              spec={spec}
              busy={busy}
              onAction={handleAction}
              onUseBrowser={onUseBrowser}
              conversationId={conversationId}
              userLabel={!spec._is_success ? userLabel : undefined}
              onUserLabelChange={(label) => {
                setUserLabel(label);
                clearCloudDatasourceError();
              }}
              onFieldChange={clearCloudDatasourceError}
              onMethodChange={async (methodId) => {
                // 'mcp' (HubSpot, ENG-487) drives the identical zero-field
                // auto-start flow as browser_oauth_builtin — found in code
                // review: this gate wasn't widened alongside the primary
                // submit handler's, so selecting HubSpot's recommended hero
                // silently required an extra Submit click instead of the
                // one-click flow every other zero-field connector gets.
                if (methodId !== 'browser_oauth_builtin' && methodId !== 'mcp') return;
                // Methods with fields wait for Submit — handleAction takes over.
                const method = Array.isArray(spec?.methods) ? spec.methods.find((m) => m.id === methodId) : null;
                if (method?.fields?.length) return;
                // No fields — auto-start immediately on method selection.
                const engine = spec.engine || spec._connector_id || 'google_drive';
                const providerLabel = providerNameFromSpec(spec);
                const successTitle = t('dataVault.providerConnected', { provider: providerLabel });
                setBusy(true);
                setError('');

                if (host.isElectron) {
                  patchForm(conversationId, { form_id: spec.form_id, _is_probing: true, status_text: t('dataVault.oauth.waiting', { provider: providerLabel }), form_error: null });
                  try {
                    const result = await host.oauthConnect({ engine, name: '' });
                    if (!result || result.ok === false) throw new Error(result?.reason || t('dataVault.oauth.failed'));
                    setBusy(false);
                    try { await fetchDatasources(); } catch { /* best effort */ }
                    patchForm(conversationId, { form_id: spec.form_id, _is_probing: false, _is_success: true, title: successTitle, subtitle: t('dataVault.saved.now', { product: productName('Cowork') }) });
                    trackDataSourceConnected(engine);
                  } catch (e) {
                    patchForm(conversationId, { form_id: spec.form_id, _is_probing: false, form_error: e?.message || t('dataVault.oauth.failed') });
                    setBusy(false);
                  }
                  return;
                }

                // Web fallback — server-side redirect flow.
                const serviceId = method?.oauth?.service_id;
                if (!serviceId) {
                  setError(t('dataVault.oauth.noConfig', { engine }));
                  setBusy(false);
                  return;
                }
                try {
                  const result = await startConnectorOAuth(serviceId);
                  if (!result?.authUrl || !result?.state) throw new Error(t('dataVault.oauth.startFailedServer', { provider: providerLabel }));
                  window.open(result.authUrl, '_blank');
                  patchForm(conversationId, { form_id: spec.form_id, _is_probing: true, status_text: t('dataVault.oauth.waiting', { provider: providerLabel }), form_error: null });
                  startBrowserOAuthPoll(result.state, successTitle, spec.form_id, engine);
                } catch (e) {
                  patchForm(conversationId, { form_id: spec.form_id, _is_probing: false, form_error: e?.message || t('dataVault.oauth.startFailed', { provider: providerLabel }) });
                  setBusy(false);
                }
              }}
            />
            {replacePrompt && (
              <Alert variant="warning" title={t('dataVault.replace.title')} className="mt-2.5">
                <div className="text-sm text-ink-2 leading-[1.55]">
                  {replacePrompt.label
                    ? t('dataVault.replace.messageLabeled', { provider: providerNameFromSpec(spec), label: replacePrompt.label })
                    : t('dataVault.replace.message', { provider: providerNameFromSpec(spec) })}
                </div>
                <div className="flex gap-2 mt-2.5">
                  <Button
                    variant="primary"
                    disabled={busy}
                    onClick={() => handleAction({ ...replacePrompt.action, replaceName: replacePrompt.name })}
                  >
                    {t('dataVault.replace.confirm')}
                  </Button>
                  <Button variant="subtle" disabled={busy} onClick={() => setReplacePrompt(null)}>
                    {t('skillModal.cancel')}
                  </Button>
                </div>
              </Alert>
            )}
            {error && (
              <div ref={errorRef}>
                <Alert variant="danger" className="mt-2.5">{error}</Alert>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

// The continuation message we send back to the conversation. Only
// names — never values — so credentials don't end up in
// `_history.json`. Anton's tool reads values via the staging store.
function buildContinuation({ spec, action, kind, submissionId, skipped, fieldNames }) {
  const summary = [];
  if (kind === 'cancel') {
    summary.push('I cancelled the form for now.');
  } else {
    summary.push(`Submitted form \`${spec.form_id}\`.`);
    if (submissionId) summary.push(`submission_id: \`${submissionId}\``);
    if (fieldNames?.length) summary.push(`fields filled: ${fieldNames.join(', ')}`);
    if (skipped?.length) summary.push(`fields skipped: ${skipped.join(', ')}`);
  }
  return {
    text: summary.join(' · '),
    payload: {
      action,
      kind,
      form_id: spec.form_id,
      submission_id: submissionId,
      skipped: skipped || [],
      field_names: fieldNames || [],
    },
  };
}
