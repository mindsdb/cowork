import { diagnostic } from '../../../shared/diagnostics';
// Provider onboarding ("POWER UP"), arcade edition.
//
// The logic is a 1:1 port of the previous Onboarding page — same phase
// machine (choose / validating / minds-no-llm / success / error), same
// host calls, same .env lines, same backend sync — re-skinned as the
// stage where you plug a power source into the agent.

import { useState, useEffect, useMemo, useRef } from 'react';
import { host, type ServerDiagnostics } from '../../platform/host';
import { lastStartFailed } from '../../../shared/server-status';
import StartFailureScreen from './StartFailureScreen';
import { type MindsOrg, needsOrgPick, organizationLabel, rankMindsOrgs } from '../../../shared/minds-orgs';
import { fetchRecommendedModels } from '../../cowork/api';
import { recommendedModelOptions, type ProviderModel } from '../../cowork/lib/settingsTransform';
import { trackKeyProvisioningRefused } from '../../cowork/lib/analytics';
import { MINDS_API_BASE, MINDS_DOWNLOAD_URL, mindsRegisterUrl } from '../../lib/mindsUrls';
import { syncSettingsToDb, syncModelsToDb, modelLinesFrom } from '../../lib/syncSettings';
import { ArcadeShell, PixelMarquee } from './components';
import { PixelSprite } from './sprites';
import { LegalViewer } from './TermsScreen';
import { STOCK_PRODUCT_NAME } from '../../../shared/product-name';
import i18n, { sharedTranslator, useTranslation } from '../../lib/i18n';

type Provider = 'minds' | 'byok';
type ByokProvider = 'anthropic' | 'openai' | 'gemini' | 'openai-compatible';
// 'signup-wait': browser is on Keycloak's registration flow, possibly parked
// on email verification for minutes (ENG-917). 'signup-verify': that wait
// timed out — the account likely exists and is verified, one Sign-in click
// finishes; deliberately an info state, never an error.
type Phase = 'choose' | 'validating' | 'pick-org' | 'signup-wait' | 'signup-verify' | 'minds-no-llm' | 'success' | 'error';

const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/openai/';

const CUSTOM_MODEL = '__custom__';

// The onboarding model write lives in lib/syncSettings as `syncModelsToDb` — the
// only non-picker path allowed to set a model (ENG-739) — so both onboarding and
// the post-install replay (ENG-922) share one implementation.

export interface PersistDeps {
  /** .env write — best-effort in web (loopback-gated, ENG-817), throws on a real error. */
  saveSettings: (content: string) => Promise<boolean>;
  /** Authoritative DB write (PUT /settings/:key). Returns false if any key failed. */
  syncToDb: (lines: string[]) => Promise<boolean>;
  /** Best-effort model write here (result ignored on the success path — server
   *  is up); the return type is widened so syncModelsToDb's boolean fits. */
  syncModels: (lines: string[]) => Promise<unknown>;
}

export type PersistResult =
  | { ok: true }
  // dbSyncFailed marks specifically a `syncToDb` false, as opposed to a
  // thrown error — so callers can tell "the write was rejected/unreachable"
  // apart from a real .env/IPC failure (see resolveFinalizeOutcome).
  | { ok: false; error: string; dbSyncFailed?: true };

// Run the onboarding persist sequence and report whether the config actually
// landed. The .env write is best-effort (host.saveSettings tolerates the web
// loopback 403; ENG-817), but the DB write is AUTHORITATIVE — a `false` there
// means the settings did NOT persist, so onboarding must not advance to
// success over an unsaved config (raised in ENG-817 review). Exported pure so
// the success/failure decision is unit-tested without rendering the component.
export async function persistOnboarding(
  deps: PersistDeps,
  lines: string[],
): Promise<PersistResult> {
  const GENERIC = i18n.t('onboarding.errors.saveFailed', { ns: 'setup' });
  try {
    await deps.saveSettings(lines.join('\n'));
    const dbOk = await deps.syncToDb(lines);
    if (!dbOk) {
      return {
        ok: false,
        error: i18n.t('onboarding.errors.saveToServerFailed', { ns: 'setup' }),
        dbSyncFailed: true,
      };
    }
    // syncModels writes the model keys the bulk DB sync intentionally skips,
    // and only the ones onboarding chose: `lines` can carry other model lines
    // over from the existing .env (see modelLinesFrom).
    // Best-effort: the config has ALREADY persisted authoritatively (dbOk),
    // so a flaky model sync must NOT bounce the user to the error screen
    // over a saved config. Logged because a dropped model write does NOT
    // self-heal (model keys ride neither the bulk re-sync nor the startup
    // migration).
    try {
      await deps.syncModels(modelLinesFrom(lines));
    } catch (e) {
      diagnostic("renderer.pages.arcade.OnboardingScreen", "ERROR", "onboarding_best_effort_model_sync_failed", '[onboarding] best-effort model sync failed', e);
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error && e.message ? e.message : GENERIC };
  }
}

export type FinalizeOutcome =
  | { action: 'success' }
  | { action: 'defer' }
  | { action: 'start-failed'; diagnostics: ServerDiagnostics }
  | { action: 'error'; error: string };

// Decide what finalizeSettings should do with a persistOnboarding result. A
// `dbSyncFailed` result while the server isn't installed/ready yet is the
// EXPECTED shape of the onboarding/install race (the DB endpoint has no one
// to answer until the server finishes starting) — defer rather than error,
// so the caller proceeds to onComplete and lets handleAuthComplete's own
// checkInstall gate route to the setup screen (handlePostAuth retries this
// same sync once install finishes). A `dbSyncFailed` result on a ready install
// whose last server start failed (lastStartFailed, from main's `diagnostics`)
// has a cause the "could not save" error does not name, so the caller shows
// the start failure instead. Any other failure (a real .env/IPC error, or a DB
// sync that a RUNNING server refused) is a genuine, user-facing failure.
// Exported pure so the branch is unit-tested without an install IPC round-trip.
export function resolveFinalizeOutcome(
  res: PersistResult,
  installStatus: { antonInstalled: boolean; serverDepsReady: boolean } | null,
  diagnostics: ServerDiagnostics | null = null,
): FinalizeOutcome {
  if (res.ok) return { action: 'success' };
  const notReady = Boolean(installStatus) && (!installStatus!.antonInstalled || !installStatus!.serverDepsReady);
  if (res.dbSyncFailed && notReady) return { action: 'defer' };
  if (res.dbSyncFailed && diagnostics && lastStartFailed(diagnostics)) return { action: 'start-failed', diagnostics };
  return { action: 'error', error: res.error };
}

// The provider→validation-target and provider→env-vars mappings are
// identical whether BYOK runs directly (Stage 1) or as the LLM step after
// MindsHub (Stage 2). Shared here so the two call sites can't drift (they
// previously diverged on the openai-compatible "not-needed" fallback).
function resolveValidationTarget(
  bp: ByokProvider,
  customBaseUrl: string,
): { provider: string; baseUrl: string | undefined } {
  const provider = bp === 'anthropic' ? 'anthropic' : 'openai-compatible';
  const baseUrl =
    bp === 'openai' ? 'https://api.openai.com/v1'
    : bp === 'gemini' ? GEMINI_BASE_URL
    : bp === 'openai-compatible' ? customBaseUrl.trim()
    : undefined;
  return { provider, baseUrl };
}

function buildProviderEnv(
  bp: ByokProvider,
  key: string,
  customBaseUrl: string,
  model: string,
): Record<string, string> {
  const env: Record<string, string> = {};
  if (bp === 'anthropic') {
    env.ANTON_ANTHROPIC_API_KEY = key;
    env.ANTON_PLANNING_PROVIDER = 'anthropic';
    env.ANTON_CODING_PROVIDER = 'anthropic';
  } else if (bp === 'gemini') {
    env.ANTON_OPENAI_API_KEY = key;
    env.ANTON_OPENAI_BASE_URL = GEMINI_BASE_URL;
    env.ANTON_PLANNING_PROVIDER = 'openai-compatible';
    env.ANTON_CODING_PROVIDER = 'openai-compatible';
  } else if (bp === 'openai-compatible') {
    env.ANTON_OPENAI_API_KEY = key || 'not-needed';
    env.ANTON_OPENAI_BASE_URL = customBaseUrl.trim();
    env.ANTON_PLANNING_PROVIDER = 'openai-compatible';
    env.ANTON_CODING_PROVIDER = 'openai-compatible';
  } else {
    env.ANTON_OPENAI_API_KEY = key;
    env.ANTON_OPENAI_BASE_URL = 'https://api.openai.com/v1';
    env.ANTON_PLANNING_PROVIDER = 'openai-compatible';
    env.ANTON_CODING_PROVIDER = 'openai-compatible';
  }
  env.ANTON_PLANNING_MODEL = model;
  env.ANTON_CODING_MODEL = model;
  return env;
}

export default function OnboardingScreen({
  onComplete,
}: {
  /**
   * Advance out of onboarding. On the setup-deferral path (fresh install, server
   * not up yet) the caller receives the just-chosen `ANTON_*_MODEL` lines so the
   * post-install handshake can replay them once (ENG-922); omitted on every
   * other path.
   */
  onComplete: (deferredModelLines?: string[]) => void;
}) {
  const { t } = useTranslation('setup');
  const [provider, setProvider] = useState<Provider>('minds');
  const [byokProvider, setByokProvider] = useState<ByokProvider>('anthropic');
  // Seeded once the backend's recommended-model lists load (see effect below).
  const [selectedModel, setSelectedModel] = useState('');
  const [customModel, setCustomModel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [llmApiKey, setLlmApiKey] = useState('');
  const [mindsUrl] = useState(MINDS_API_BASE);
  const [customBaseUrl, setCustomBaseUrl] = useState('');
  const [phase, setPhase] = useState<Phase>('choose');
  const [errorMsg, setErrorMsg] = useState('');
  /* Set while the settings could not be saved because the backend did not
     start: main's diagnostics for the page that says so, and the settings
     lines to save once a server is up. */
  const [startFailure, setStartFailure] = useState<{ diagnostics: ServerDiagnostics; lines: string[] } | null>(null);
  const [skippedMinds, setSkippedMinds] = useState(false);
  // Which stage's layout to render. Decoupled from `phase` so the
  // validating spinner shows in the right place without inferring it
  // from whether the API-key field happens to be non-empty.
  const [step, setStep] = useState<'minds' | 'byok'>('minds');
  // Latches once onboarding finalizes so the web Keycloak auto-finalize
  // effect (which re-runs on `provider` toggles) can't double-save /
  // double-fire onComplete.
  const finalizedRef = useRef(false);
  // When the desktop-app link was last opened. host.openExternal is
  // window.open() on web, so an accidental double-click lands two tabs on the
  // download page. Deliberately NOT a one-shot latch like finalizedRef above:
  // this screen stays mounted after the click, so latching would leave the
  // link dead for anyone who closes the tab and comes back for it.
  const downloadOpenedAtRef = useRef(0);
  // Inline Terms/Privacy viewer for the "by continuing you agree" line.
  const [legalDoc, setLegalDoc] = useState<'terms' | 'privacy' | null>(null);
  // Which MindsHub organization the API key gets minted in. Only ever asked
  // when the account belongs to more than one company organization: with a
  // single one there is no choice to make, and the success screen names it
  // anyway. `orgChoices` empty means the question was never worth asking.
  const [orgChoices, setOrgChoices] = useState<MindsOrg[]>([]);
  const [pickedOrgId, setPickedOrgId] = useState('');
  // The organization the key actually landed in, which the ranking asks for
  // and the entitlement fallback can still move.
  const [mintedOrg, setMintedOrg] = useState<MindsOrg | null>(null);

  // ENG-912: a console-hosted (web) instance is pre-provisioned server-side
  // (config_ready:true, key seeded), but the browser can't read that key
  // (/settings/raw 403s, ENG-457) — so the provider/key-entry flow would ask a
  // ready user for a MindsHub key they were never given. Detect config_ready
  // (the ungated /health signal) and offer consent-only entry instead. `null`
  // = still checking; only meaningful in web (Electron uses the SSO flow, so it
  // starts false and takes the normal path).
  const [webConfigured, setWebConfigured] = useState<boolean | null>(host.isWeb ? null : false);
  // True once the keycloak auto-finalize path (authenticated standalone/localhost)
  // takes over. Tracked as STATE — not the finalizedRef ref — so the boot returns
  // below yield to it deterministically; a ref mutation doesn't re-render, which
  // let the provider form flash / the consent button go inert during
  // finalization (PR #445 review). Org deployments never take that path.
  const [autoFinalizing, setAutoFinalizing] = useState(false);
  // Server serves organizations (provider config is admin-owned there, so the
  // client must not write it). `null` = still checking.
  const [orgMode, setOrgMode] = useState<boolean | null>(host.isWeb ? null : false);
  useEffect(() => {
    if (!host.isWeb) return;
    let cancelled = false;
    host.checkConfigured()
      .then((r) => {
        if (cancelled) return;
        setWebConfigured(Boolean(r.configured));
        setOrgMode(Boolean(r.orgMode));
      })
      .catch(() => {
        if (cancelled) return;
        setWebConfigured(false); // unreachable → fall back to the full flow
        setOrgMode(false);
      });
    return () => { cancelled = true; };
  }, []);

  // Per-provider model lists, owned by cowork-server and fetched at runtime
  // (same source minds-cloud already uses) — no model names are hardcoded
  // here. Empty until the fetch resolves; the picker degrades to a free-text
  // input in that window (and if the backend is unreachable).
  const [recModels, setRecModels] = useState<Record<string, string[]>>({});
  // Catalog display labels by id. Without these the BYOK select derived every
  // name from the id, so it could disagree with the Settings picker for the
  // same model (ENG-1638).
  const [recLabels, setRecLabels] = useState<Record<string, string>>({});
  useEffect(() => {
    let cancelled = false;
    fetchRecommendedModels().then((rec) => {
      const map = (rec?.recommendedModels as Record<string, string[]> | undefined);
      if (!cancelled && map) setRecModels(map);
      const labels = (rec?.modelLabels as Record<string, string> | undefined);
      if (!cancelled && labels) setRecLabels(labels);
    });
    return () => { cancelled = true; };
  }, []);

  const ANTHROPIC_MODELS = useMemo(() => recommendedModelOptions(recModels, 'anthropic', recLabels), [recModels, recLabels]);
  const OPENAI_MODELS = useMemo(() => recommendedModelOptions(recModels, 'openai', recLabels), [recModels, recLabels]);
  const GEMINI_MODELS = useMemo(() => recommendedModelOptions(recModels, 'gemini', recLabels), [recModels, recLabels]);

  const models = byokProvider === 'anthropic'
    ? ANTHROPIC_MODELS
    : byokProvider === 'gemini'
      ? GEMINI_MODELS
      : byokProvider === 'openai'
        ? OPENAI_MODELS
        : [];

  // A provider's default model id: its first recommended entry, or the
  // free-text sentinel when the list is empty (so resolvedModel reads from
  // the custom field rather than a stale id).
  const firstModelId = (list: ProviderModel[]) => list[0]?.id ?? CUSTOM_MODEL;

  // Seed the model field once lists load (or after a provider switch left it
  // blank). Skips when the user has already picked something, including
  // Custom… — so we never clobber a manual choice.
  useEffect(() => {
    if (selectedModel) return;
    if (byokProvider === 'openai-compatible') return;
    if (models.length) setSelectedModel(firstModelId(models));
  }, [models, byokProvider, selectedModel]);

  const resolvedModel = selectedModel === CUSTOM_MODEL ? customModel.trim() : selectedModel;

  const canConnect =
    provider === 'minds'
      ? apiKey.trim().length > 0
      : byokProvider === 'openai-compatible'
        ? customBaseUrl.trim().length > 0 && resolvedModel.length > 0
        : apiKey.trim().length > 0 && resolvedModel.length > 0;

  const canConnectLlm =
    byokProvider === 'openai-compatible'
      ? customBaseUrl.trim().length > 0 && resolvedModel.length > 0
      : llmApiKey.trim().length > 0 && resolvedModel.length > 0;

  const handleSwitchByokProvider = (bp: ByokProvider) => {
    setByokProvider(bp);
    if (bp === 'anthropic') setSelectedModel(firstModelId(ANTHROPIC_MODELS));
    else if (bp === 'openai') setSelectedModel(firstModelId(OPENAI_MODELS));
    else if (bp === 'gemini') setSelectedModel(firstModelId(GEMINI_MODELS));
    else setSelectedModel(CUSTOM_MODEL);
    setCustomModel('');
    setCustomBaseUrl('');
    setLlmApiKey('');
    if (phase !== 'minds-no-llm') {
      setPhase('choose');
      setErrorMsg('');
      setApiKey('');
    } else {
      setErrorMsg('');
    }
  };

  // Persist the built settings lines and advance to success — but only if the
  // authoritative DB write succeeded. A failed DB sync while the server isn't
  // installed/ready yet is deferred (not errored) to onComplete, whose own
  // checkInstall gate correctly routes to the setup screen instead of
  // stranding the user on a "could not save" error mid-download (see
  // resolveFinalizeOutcome). A failed DB sync after a server start that failed
  // shows that failure (StartFailureScreen), which saves these lines again once
  // a server is up. Any other failure surfaces as a retryable error.
  // Shared by every finalize path so they can't drift.
  const finalizeSettings = async (lines: string[]) => {
    const res = await persistOnboarding(
      {
        saveSettings: (c) => host.saveSettings(c),
        syncToDb: syncSettingsToDb,
        syncModels: syncModelsToDb,
      },
      lines,
    );
    const installStatus = res.ok ? null : await host.checkInstall().catch(() => null);
    /* Read only for a save no server answered: nothing else can be explained
       by a failed start. */
    const diagnostics = !res.ok && res.dbSyncFailed ? await host.serverDiagnostics().catch(() => null) : null;
    const outcome = resolveFinalizeOutcome(res, installStatus, diagnostics);
    if (outcome.action === 'start-failed') {
      finalizedRef.current = false; // the save runs again once a server is up
      setStartFailure({ diagnostics: outcome.diagnostics, lines });
      return;
    }
    if (outcome.action === 'error') {
      finalizedRef.current = false; // allow a retry
      setPhase('error');
      setErrorMsg(outcome.error);
      return;
    }
    if (outcome.action === 'defer') {
      // Server isn't up yet — skip the "success" flash (misleading here) and
      // let onComplete's checkInstall gate show the setup/install screen.
      // persistOnboarding stopped at the failed DB sync, BEFORE syncModels, so
      // the chosen model never reached the DB and the post-install bulk .env
      // re-sync deliberately excludes model keys (ENG-739). Hand the just-chosen
      // model lines up so the post-install handshake replays them once —
      // otherwise a non-Anthropic BYOK user lands config-not-ready ("Select a
      // model"). In-memory choice, never a .env re-read (ENG-922).
      onComplete(modelLinesFrom(lines));
      return;
    }
    setPhase('success');
    setTimeout(onComplete, 2000);
  };

  const saveFinal = async (lines: string[]) => {
    if (finalizedRef.current) return; // guard double-finalize (see finalizedRef)
    finalizedRef.current = true;
    await finalizeSettings(lines);
  };

  /* A server came up from the start-failure page: save the settings the
     failed start left unsaved, through the same path as the first try. */
  const saveAfterStart = async () => {
    if (!startFailure) return;
    const { lines } = startFailure;
    setStartFailure(null);
    setErrorMsg('');
    setPhase('validating');
    await saveFinal(lines);
  };

  // Back to the form of the step the save was made from.
  const leaveStartFailure = () => {
    setStartFailure(null);
    setErrorMsg('');
    setPhase(step === 'byok' ? 'minds-no-llm' : 'choose');
  };

  const handleConnect = async () => {
    setPhase('validating');
    setErrorMsg('');

    if (provider === 'minds') {
      const mindsBase = mindsUrl.trim().replace(/\/+$/, '');
      const result = await host.validateProvider('minds', apiKey.trim(), mindsBase);
      if (!result.ok) {
        setPhase('error');
        setErrorMsg(result.error || t('onboarding.errors.invalidKey'));
        return;
      }

      // The key goes to the main process, which stores it in the OS keychain
      // and hands it to the sidecar at runtime. Writing it as an env line here
      // would put a long-lived bearer back in `~/.cowork/.env`, which is the
      // thing this whole path exists to stop.
      //
      // The web shell has no main process to route it to, so it keeps writing
      // the line: there the server holds the credential either way, and the
      // runtime hand-over is a desktop mechanism.
      const stored = await host.mindshubSetUserKey(apiKey.trim());
      if (stored.supported && !stored.ok) {
        setPhase('error');
        setErrorMsg(stored.reason || t('onboarding.errors.mindsKeySaveFailed'));
        return;
      }
      const mindsLines = [
        'ANTON_TERMS_CONSENT=true',
        `ANTON_MINDS_ENABLED=true`,
        ...(stored.supported ? [] : [`ANTON_MINDS_API_KEY=${apiKey.trim()}`]),
        `ANTON_MINDS_URL=${mindsBase}`,
      ];

      /* One probe, not two. The check above is already a small chat
       * completion against this same host on the free model, so it has proved
       * reachability, the key, and that inference answers. A second probe used
       * to re-send the same request on the recommended *paid* model, which an
       * empty wallet denies; that denial read as "MindsHub does not work" and
       * sent a brand-new user to bring-your-own-key with a valid MindsHub key
       * already saved. Whether the wallet can afford a paid model is not
       * something onboarding should decide. */
      // Set only the provider; the backend resolves the default
      // planning/coding model on load and reports it back to the UI
      // (apply_model_defaults), so we never write model names.
      const lines = [
        ...mindsLines,
        'ANTON_PLANNING_PROVIDER=minds-cloud',
        'ANTON_CODING_PROVIDER=minds-cloud',
      ];
      await saveFinal(lines);
    } else {
      const { provider: validationProvider, baseUrl: validationBaseUrl } =
        resolveValidationTarget(byokProvider, customBaseUrl);

      const result = await host.validateProvider(
        validationProvider,
        apiKey.trim(),
        validationBaseUrl || undefined,
        resolvedModel
      );

      if (!result.ok) {
        setPhase('error');
        setErrorMsg(result.error || t('onboarding.errors.validationFailed'));
        return;
      }

      const env = buildProviderEnv(byokProvider, apiKey.trim(), customBaseUrl, resolvedModel);
      const lines = ['ANTON_TERMS_CONSENT=true', ...Object.entries(env).map(([k, v]) => `${k}=${v}`)];
      await saveFinal(lines);
    }
  };

  const handleConnectLlm = async () => {
    setPhase('validating');
    setErrorMsg('');

    const { provider: validationProvider, baseUrl: validationBaseUrl } =
      resolveValidationTarget(byokProvider, customBaseUrl);
    const key = llmApiKey.trim() || (byokProvider === 'openai-compatible' ? 'not-needed' : '');

    // Validate against the backend when it's reachable. In the login-first
    // flow the cowork-server may not be installed yet (install runs after
    // auth), so a network failure here isn't a rejection — defer validation
    // and let the backend validate on first use.
    let result: { ok: boolean; error?: string } | null;
    try {
      result = await host.validateProvider(
        validationProvider,
        key,
        validationBaseUrl || undefined,
        resolvedModel
      );
    } catch {
      result = null; // server unreachable — proceed, validate later
    }

    if (result && !result.ok) {
      setPhase('minds-no-llm');
      setErrorMsg(result.error || t('onboarding.errors.validationFailed'));
      return;
    }

    // Merge the new LLM vars onto the existing settings (the MindsHub
    // keys saved in Stage 1 stay intact for publishing/connectors).
    const existing = await host.readSettings();
    const merged: Record<string, string> = {
      ...existing,
      ...buildProviderEnv(byokProvider, key, customBaseUrl, resolvedModel),
    };
    // Stale .env copies; see the memory note on ENV_TO_SETTING in syncSettings.
    delete merged.ANTON_MEMORY_MODE;
    delete merged.ANTON_EPISODIC_MEMORY;
    // Continuing past the auth screen records terms consent (the standalone
    // terms screen is gone — consent is implicit per the "by continuing" line).
    merged.ANTON_TERMS_CONSENT = 'true';

    if (finalizedRef.current) return;
    finalizedRef.current = true;
    const lines = Object.entries(merged).map(([k, v]) => `${k}=${v}`);
    await finalizeSettings(lines);
  };

  const handleMindsSSO = async () => {
    setPhase('validating');
    setErrorMsg('');
    const loginResult = await host.mindshubLogin();
    if (!loginResult.ok) {
      setPhase('error');
      const reason = String(loginResult.reason || '');
      const reloadKey = host.isMac() ? 'Cmd+R' : 'Ctrl+R';
      if (/timed out/i.test(reason)) {
        // The loopback callback never arrived — usually the sign-in
        // happened in a STALE browser tab from an earlier app launch
        // (the callback port changes every launch).
        setErrorMsg(t('onboarding.errors.signInTimedOut', { reloadKey }));
      } else if (/cancelled/i.test(reason)) {
        setErrorMsg(t('onboarding.errors.signInCancelled'));
      } else {
        setErrorMsg(reason || t('onboarding.errors.signInFailed'));
      }
      return;
    }
    await completeMindsAuth();
  };

  // Sign-up (ENG-917): the same loopback PKCE flow as sign-in, entered
  // through Keycloak's registration form. The browser leg legitimately
  // pauses on email verification — sometimes minutes — so the pending
  // state gets its own copy, and the eventual timeout degrades to a
  // "verified? just sign in" nudge instead of an error.
  const handleMindsSignup = async () => {
    setPhase('signup-wait');
    setErrorMsg('');
    const result = await host.mindshubSignup();
    if (!result.ok) {
      const reason = String(result.reason || '');
      if (/cancelled/i.test(reason)) {
        // Explicit cancel, or superseded by a Sign-in click (the flows are
        // single-flight in main). Whoever took over owns the phase — only
        // reset if the wait screen is still the one showing.
        setPhase((p) => (p === 'signup-wait' ? 'choose' : p));
        return;
      }
      if (/timed out/i.test(reason)) {
        setPhase('signup-verify');
        return;
      }
      setPhase('error');
      setErrorMsg(reason || t('onboarding.errors.signUpFailed'));
      return;
    }
    await completeMindsAuth();
  };

  // Post-auth completion shared by sign-in and sign-up: once Keycloak hands
  // back tokens the two flows are identical — provision the LLM key, route
  // free users to the paywall/BYOK, commit the env on success.
  // Between signing in and minting, ask which organization the key belongs to —
  // but only when the answer is not already obvious. One company organization
  // is a label rather than a choice, and an account with nothing but its own
  // personal organization sees the app exactly as it did before this existed.
  const completeMindsAuth = async () => {
    setPhase('validating'); // no-op for sign-in; moves sign-up off its wait screen
    const { orgs } = await host.mindshubListOrgs();
    // `canPickOrganization` is a shell check, not a feature flag: an older main
    // process drops the "a person chose this" flag and its entitlement fallback
    // overrides the answer, so asking would promise something that cannot be
    // kept. Those installs get the ranking, exactly as they did before the
    // picker existed, until the next installer (ENG-2199).
    if (needsOrgPick(orgs) && host.canPickOrganization()) {
      const ranked = rankMindsOrgs(orgs);
      setOrgChoices(ranked);
      // Ranked, so this is the first company organization — the answer the
      // ranking would have reached on its own.
      setPickedOrgId(ranked[0].id);
      setPhase('pick-org');
      return;
    }
    await mintMindsKey();
  };

  // `pick` is present only when a person answered the organization question on
  // the picker below. Without it the organization is whatever the ranking or the
  // stored preference resolves to, and main stays free to move the session to
  // one that can pay; with it, their answer is final (ENG-2199).
  const mintMindsKey = async (pick?: { organizationId: string; chosenByUser: boolean }) => {
    setPhase('validating');
    let finalizeResult: { ok: boolean; reason?: string; upgradeRequired?: boolean; organization?: MindsOrg };
    try {
      finalizeResult = await host.mindshubFinalize(pick?.organizationId, pick?.chosenByUser);
    } catch (e) {
      setPhase('error');
      setErrorMsg(t('onboarding.errors.mindsSetupFailed', { reason: (e instanceof Error ? e.message : '') || t('onboarding.errors.unexpected') }));
      return;
    }
    // No LLM credits — account authenticated but the app could not set MindsHub
    // up. Save terms consent and redirect to BYOK so the user can pick a
    // provider.
    //
    // Nothing produces this any more: the refusal it detected came from the
    // key mint, and the app no longer mints. A user with no entitlement now
    // signs in and meets the gateway's top-up card on their first message
    // instead. Kept because the branch costs nothing and the shape is still
    // declared across the bridge.
    if (finalizeResult.upgradeRequired) {
      // ENG-1533: on the commonest path — first run — a provisioning refusal
      // shows no paywall at all, it offers BYOK. That is why the refusal is its
      // own event with an `outcome` rather than a paywall trigger.
      trackKeyProvisioningRefused('byok_offered');
      // Best-effort in web (loopback-gated; consent also persists client-side
      // on completion). See host.saveSettings / ENG-817.
      await host.saveSettings('ANTON_TERMS_CONSENT=true');
      setStep('byok');
      setPhase('minds-no-llm');
      return;
    }
    if (!finalizeResult.ok) {
      setPhase('error');
      setErrorMsg(finalizeResult.reason || t('onboarding.errors.mindsSetupFailedRetry'));
      return;
    }
    // Provider only — the backend resolves the default model on load, and
    // finalize hands the credential straight to the sidecar rather than
    // returning one for us to write. There is deliberately no
    // ANTON_MINDS_API_KEY line here any more.
    const lines = [
      'ANTON_TERMS_CONSENT=true',
      'ANTON_MINDS_ENABLED=true',
      `ANTON_MINDS_URL=${MINDS_API_BASE}`,
      'ANTON_PLANNING_PROVIDER=minds-cloud',
      'ANTON_CODING_PROVIDER=minds-cloud',
    ];
    setMintedOrg(finalizeResult.organization ?? null);
    await saveFinal(lines);
  };

  // Web: ReactKeycloakProvider with onLoad:'login-required' redirected to
  // Keycloak before the app rendered; on remount keycloak.authenticated is
  // already true and the token keys were written by web-main.tsx. Here we
  // just write the config keys to complete onboarding. On Electron the
  // early return fires before the import, so keycloak-js never loads.
  useEffect(() => {
    if (!host.isWeb) return;
    if (provider !== 'minds') return;
    // Not in an org deployment: these lines are org-classified (admin-only), so
    // a member gets a 403 whose error phase then bypasses the consent-only
    // branch below. `!== false` — `null` means the check is still in flight.
    if (orgMode !== false) return;
    if (finalizedRef.current) return; // already completed — don't re-finalize
    let cancelled = false;
    import('../../lib/keycloak').then(({ keycloak }) => {
      if (cancelled || finalizedRef.current || !keycloak.authenticated) return;
      setAutoFinalizing(true); // drive the boot returns via state, not the ref
      // Provider only — the backend resolves the default model on load.
      saveFinal([
        'ANTON_TERMS_CONSENT=true',
        'ANTON_MINDS_ENABLED=true',
        `ANTON_MINDS_URL=${MINDS_API_BASE}`,
        'ANTON_PLANNING_PROVIDER=minds-cloud',
        'ANTON_CODING_PROVIDER=minds-cloud',
      ]);
    });
    return () => { cancelled = true; };
  }, [provider, orgMode]); // eslint-disable-line react-hooks/exhaustive-deps

  // The settings save found no server because its start failed.
  if (startFailure) {
    return (
      <StartFailureScreen
        diagnostics={startFailure.diagnostics}
        onStarted={saveAfterStart}
        onBack={leaveStartFailure}
      />
    );
  }

  // Full-screen Terms/Privacy reader (opened from the consent line).
  if (legalDoc) {
    return <LegalViewer doc={legalDoc} onClose={() => setLegalDoc(null)} />;
  }

  // ENG-912: web + already-configured → skip the provider/key flow (the key is
  // seeded server-side and unreadable here). Hold a minimal welcome while the
  // config_ready check is in flight OR the keycloak auto-finalize path is
  // completing, so neither the provider form nor the consent screen flashes.
  // success/error fall through to their own screens below.
  if (host.isWeb && (webConfigured === null || autoFinalizing) && phase !== 'success' && phase !== 'error') {
    return (
      <ArcadeShell title={t('onboarding.welcome.title')} subtitle={t('onboarding.welcome.subtitle')}>
        <div className="arc-stack arc-fade-in" style={{ gap: 16, padding: '12px 0' }}>
          <PixelSprite name="anton" size={72} bob title="Anton" />
        </div>
      </ArcadeShell>
    );
  }
  // Configured cloud instance: consent-only entry. The Terms/Privacy line is
  // kept so consent is still shown (never silently recorded); Continue records
  // it client-side (via onComplete → rememberTermsConsent) and enters the app.
  // Skipped when auto-finalizing — a keycloak-authenticated user's auto-finalize
  // effect handles consent + entry itself (loading above, then success below).
  if (host.isWeb && webConfigured && !autoFinalizing && phase !== 'success' && phase !== 'error') {
    return (
      <ArcadeShell title={STOCK_PRODUCT_NAME} subtitle={t('onboarding.ready.subtitle')}>
        <div className="arc-stack" style={{ gap: 18 }}>
          <PixelSprite name="anton" size={84} bob title="Anton" />
          <div style={{ fontSize: 13, lineHeight: 1.5, color: 'var(--arc-muted)', textAlign: 'center', maxWidth: 420 }}>
            {t('onboarding.ready.body')}
          </div>
          <button
            className="arc-btn"
            style={{ width: '100%' }}
            onClick={() => { if (finalizedRef.current) return; finalizedRef.current = true; onComplete(); }}
          >
            {t('onboarding.continue')}
          </button>
          {/* ENG-2311: the onboarding email sent minutes before this screen
              makes getting the desktop app step 1 of 5, and this page said
              nothing about it. An offer beside Continue, not ahead of it. */}
          {!host.isMobileShell && <div style={{ fontSize: 11.5, lineHeight: 1.5, color: 'var(--arc-muted)', textAlign: 'center', maxWidth: 420 }}>
            {t('onboarding.ready.desktop')}{' '}
            <button
              type="button"
              className="arc-link"
              onClick={() => {
                const now = Date.now();
                if (now - downloadOpenedAtRef.current < 1000) return; // swallow a double-click
                downloadOpenedAtRef.current = now;
                host.openExternal(MINDS_DOWNLOAD_URL);
              }}
            >
              {t('onboarding.ready.getDesktop')}
            </button>
          </div>}
          <div style={{ fontSize: 10.5, lineHeight: 1.5, letterSpacing: '0.04em', color: 'var(--arc-dim)', textAlign: 'center', maxWidth: 420 }}>
            {t('onboarding.agreePrefix')}{' '}
            <button type="button" className="arc-link" onClick={() => setLegalDoc('terms')}>{t('legal.terms')}</button>{' '}
            {t('onboarding.agreeAnd')}{' '}
            <button type="button" className="arc-link" onClick={() => setLegalDoc('privacy')}>{t('legal.privacy')}</button>.
          </div>
        </div>
      </ArcadeShell>
    );
  }

  // ── Pick an organization ───────────────────────────────────────────
  // Only reached when the account belongs to more than one company
  // organization. The key is minted into whichever is picked here, and that
  // is what pays for every turn afterwards, which is why the copy says so in
  // those words rather than naming the key.
  if (phase === 'pick-org') {
    return (
      <ArcadeShell title={t('onboarding.pickOrg.title')} subtitle={t('onboarding.pickOrg.subtitle')}>
        <div className="arc-stack arc-fade-in" style={{ gap: 18, width: 'min(420px, 100%)' }}>
          <div style={{ fontSize: 11.5, lineHeight: 1.65, letterSpacing: '0.03em', color: 'var(--arc-muted)', textAlign: 'center' }}>
            {t('onboarding.pickOrg.body')}
          </div>

          <div className="arc-panel" style={{ width: '100%', boxSizing: 'border-box', padding: '20px 22px', display: 'flex', flexDirection: 'column', gap: 12, textAlign: 'left' }}>
            {orgChoices.map((org) => (
              <label key={org.id} style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer' }}>
                <input
                  type="radio"
                  name="minds-organization"
                  value={org.id}
                  checked={pickedOrgId === org.id}
                  onChange={() => setPickedOrgId(org.id)}
                />
                <span style={{ fontSize: 12.5, letterSpacing: '0.03em' }} title={organizationLabel(org, sharedTranslator('app')) ?? undefined}>
                  {organizationLabel(org, sharedTranslator('app'))}
                </span>
              </label>
            ))}
          </div>

          <button
            type="button"
            className="arc-btn"
            disabled={!pickedOrgId}
            onClick={() => mintMindsKey({ organizationId: pickedOrgId, chosenByUser: true })}
          >
            {t('onboarding.continue')}
          </button>
        </div>
      </ArcadeShell>
    );
  }

  // ── Victory ────────────────────────────────────────────────────────
  if (phase === 'success') {
    return (
      <ArcadeShell title={t('onboarding.success.title')} subtitle={t('onboarding.success.subtitle')}>
        <div className="arc-stack arc-pop" style={{ gap: 18 }}>
          <PixelSprite name="anton" size={84} bob title="Anton" />
          <div style={{ fontSize: 22, fontWeight: 700, letterSpacing: '0.14em', color: 'var(--arc-green)' }}>
            {t('onboarding.success.heading')}
          </div>
          {mintedOrg && (
            <div style={{ fontSize: 11.5, letterSpacing: '0.06em', color: 'var(--arc-muted)', textAlign: 'center', maxWidth: 340 }}>
              {t('onboarding.success.workingIn')} <strong>{organizationLabel(mintedOrg, sharedTranslator('app'))}</strong>
            </div>
          )}
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 11.5, letterSpacing: '0.1em', color: 'var(--arc-muted)' }}>
            <PixelSprite name="coin" size={18} /> {t('onboarding.success.readyToGo')}
          </div>
        </div>
      </ArcadeShell>
    );
  }

  // ── Validating overlay content (shared) ────────────────────────────
  const validatingBlock = (
    <div className="arc-stack arc-fade-in" style={{ gap: 16, padding: '12px 0' }}>
      <PixelSprite name="bolt" size={44} title={t('onboarding.validating.spriteTitle')} />
      <PixelMarquee cells={20} style={{ width: 280 }} />
      <span style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.18em', color: 'var(--arc-muted)' }}>
        {t('onboarding.validating.label')}
      </span>
    </div>
  );

  // ── Sign-up pending overlay (ENG-917) ──────────────────────────────
  // Shown while the browser owns the registration flow. The email-verify
  // pause means this can sit for minutes — the copy sets that expectation,
  // and Cancel tears the loopback listener down via the main process.
  const signupWaitBlock = (
    <div className="arc-stack arc-fade-in" style={{ gap: 14, padding: '12px 0' }}>
      <PixelSprite name="bolt" size={44} title={t('onboarding.signupWait.spriteTitle')} />
      <PixelMarquee cells={20} style={{ width: 280 }} />
      <span style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.18em', color: 'var(--arc-muted)' }}>
        {t('onboarding.signupWait.heading')}
      </span>
      <span style={{ fontSize: 11, lineHeight: 1.6, letterSpacing: '0.04em', color: 'var(--arc-dim)', textAlign: 'center', maxWidth: 340 }}>
        {t('onboarding.signupWait.body')}
      </span>
      <button type="button" className="arc-link" onClick={() => host.oauthCancel()}>{t('onboarding.signupWait.cancel')}</button>
    </div>
  );

  // ── Stage 2: bring-your-own key ────────────────────────────────────
  // Driven by the explicit `step`, not by inferring from form contents.
  if (step === 'byok' && (phase === 'minds-no-llm' || phase === 'validating')) {
    const showLlmForm = phase === 'minds-no-llm';
    return (
      <ArcadeShell title={t('onboarding.byok.title')} subtitle={t('onboarding.byok.subtitle')}>
        <div className="arc-stack arc-fade-in" style={{ gap: 18, width: 'min(420px, 100%)' }}>
          {phase === 'validating' && validatingBlock}

          {showLlmForm && (
            <>
              <div style={{ fontSize: 11.5, lineHeight: 1.65, letterSpacing: '0.03em', color: 'var(--arc-muted)', textAlign: 'center' }}>
                {/* Two arms, not three. Reaching this screen means either
                    "Continue without an account" (skippedMinds) or a finalize that
                    came back upgradeRequired. The third arm used to cover a valid
                    key whose paid-model probe failed, and that probe is gone, so
                    the flag that told the two credit cases apart went with it. */}
                {skippedMinds
                  ? t('onboarding.byok.skippedIntro')
                  : t('onboarding.byok.noCreditsIntro')}
              </div>

              <button
                type="button"
                className="arc-link"
                style={{ alignSelf: 'flex-start' }}
                onClick={() => {
                  setProvider('minds');
                  setStep('minds');
                  setPhase('choose');
                  setSkippedMinds(false);
                  setErrorMsg('');
                  setLlmApiKey('');
                }}
              >{t('onboarding.byok.back')}</button>

              <div className="arc-panel" style={{ width: '100%', boxSizing: 'border-box', padding: '20px 22px', display: 'flex', flexDirection: 'column', gap: 18, textAlign: 'left' }}>
                <div>
                  <label className="arc-label">{t('onboarding.byok.selectProvider')}</label>
                  <div className="arc-seg-row">
                    <button type="button" className={`arc-seg ${byokProvider === 'anthropic' ? 'selected' : ''}`} onClick={() => handleSwitchByokProvider('anthropic')}>Anthropic</button>
                    <button type="button" className={`arc-seg ${byokProvider === 'openai' ? 'selected' : ''}`} onClick={() => handleSwitchByokProvider('openai')}>OpenAI</button>
                    <button type="button" className={`arc-seg ${byokProvider === 'gemini' ? 'selected' : ''}`} onClick={() => handleSwitchByokProvider('gemini')}>Gemini</button>
                    <button type="button" className={`arc-seg ${byokProvider === 'openai-compatible' ? 'selected' : ''}`} onClick={() => handleSwitchByokProvider('openai-compatible')}>{t('onboarding.byok.custom')}</button>
                  </div>
                </div>

                {byokProvider === 'openai-compatible' && (
                  <div>
                    <label className="arc-label">{t('onboarding.byok.baseUrl')}</label>
                    <input
                      type="text"
                      className="arc-input"
                      placeholder="http://localhost:11434/v1"
                      value={customBaseUrl}
                      onChange={(e) => { setCustomBaseUrl(e.target.value); setErrorMsg(''); }}
                    />
                    <div className="arc-hint">{t('onboarding.byok.baseUrlHint')}</div>
                  </div>
                )}

                <div>
                  <label className="arc-label">{t('onboarding.byok.model')}</label>
                  {models.length > 0 ? (
                    <>
                      <select
                        className="arc-select"
                        value={selectedModel}
                        onChange={(e) => { setSelectedModel(e.target.value); setErrorMsg(''); }}
                      >
                        {models.map((m: { id: string; label: string }) => (
                          <option key={m.id} value={m.id}>{m.label}</option>
                        ))}
                        <option value={CUSTOM_MODEL}>{t('onboarding.byok.customModel')}</option>
                      </select>
                      {selectedModel === CUSTOM_MODEL && (
                        <input
                          type="text"
                          className="arc-input"
                          style={{ marginTop: 8 }}
                          placeholder={t('onboarding.byok.modelIdPlaceholder')}
                          value={customModel}
                          onChange={(e) => setCustomModel(e.target.value)}
                          autoFocus
                        />
                      )}
                    </>
                  ) : (
                    <input
                      type="text"
                      className="arc-input"
                      placeholder={t('onboarding.byok.modelNamePlaceholder')}
                      value={customModel}
                      onChange={(e) => { setCustomModel(e.target.value); setErrorMsg(''); }}
                    />
                  )}
                </div>

                <div>
                  <label className="arc-label">
                    {byokProvider === 'anthropic' ? t('onboarding.byok.keyLabel.anthropic')
                      : byokProvider === 'gemini' ? t('onboarding.byok.keyLabel.gemini')
                      : byokProvider === 'openai-compatible' ? t('onboarding.byok.keyLabel.custom')
                      : t('onboarding.byok.keyLabel.openai')}
                  </label>
                  <input
                    type="password"
                    className="arc-input"
                    placeholder={byokProvider === 'anthropic' ? 'sk-ant-...'
                      : byokProvider === 'gemini' ? 'AIza...'
                      : byokProvider === 'openai-compatible' ? t('onboarding.byok.customKeyPlaceholder')
                      : 'sk-...'}
                    value={llmApiKey}
                    onChange={(e) => setLlmApiKey(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && canConnectLlm) handleConnectLlm();
                    }}
                  />
                </div>
              </div>

              {errorMsg && (
                <div className="arc-error" role="alert">
                  <span style={{ fontWeight: 700, flex: 'none' }}>✗</span>
                  <span>{errorMsg}</span>
                </div>
              )}

              <button className="arc-btn" disabled={!canConnectLlm} onClick={handleConnectLlm}>
                {t('onboarding.byok.connect')}
              </button>
            </>
          )}
        </div>
      </ArcadeShell>
    );
  }

  // ── Stage 1: MindsHub ──────────────────────────────────────────────
  // First-run framing (ENG-914): most people seeing this screen have never
  // used the app, so creating an account leads and signing in is one click
  // away — not the other way round.
  return (
    <ArcadeShell title={t('onboarding.minds.title')} subtitle={t('onboarding.minds.subtitle')}>
      <div className="arc-stack arc-fade-in" style={{ gap: 18, width: 'min(420px, 100%)' }}>
        <div className="arc-panel" style={{ width: '100%', boxSizing: 'border-box', padding: '22px 24px', display: 'flex', flexDirection: 'column', gap: 16, textAlign: 'left', borderColor: 'color-mix(in srgb, var(--arc-cyan) 35%, transparent)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <PixelSprite name="bolt" size={26} title="MindsHub" />
            <div>
              <div style={{ fontSize: 15, fontWeight: 700, letterSpacing: '0.12em', color: 'var(--arc-ink)' }}>MINDSHUB</div>
              <div style={{ fontSize: 10, letterSpacing: '0.1em', color: 'var(--arc-dim)', marginTop: 2 }}>{t('onboarding.minds.managedBy')}</div>
            </div>
          </div>

          <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 8 }}>
            {[t('onboarding.minds.benefits.routing'), t('onboarding.minds.benefits.connectors'), t('onboarding.minds.benefits.dashboards')].map((b) => (
              <li key={b} style={{ fontSize: 11.5, letterSpacing: '0.05em', color: 'var(--arc-muted)', display: 'flex', gap: 9 }}>
                <span style={{ color: 'var(--arc-green)', fontWeight: 700 }}>+</span> {b}
              </li>
            ))}
          </ul>

          {host.isElectron ? (
            <>
              <button
                className="arc-btn"
                style={{ width: '100%' }}
                disabled={phase === 'validating' || phase === 'signup-wait'}
                onClick={handleMindsSignup}
              >
                {phase === 'validating' ? t('onboarding.minds.oneMoment') : t('onboarding.minds.createAccount')}
              </button>
              {/* Stays clickable during signup-wait on purpose — the flows are
                  single-flight in main, so a Sign-in click supersedes a parked
                  sign-up (ENG-917). */}
              <button
                type="button"
                className="arc-btn-ghost arc-btn-ghost-stacked"
                style={{ width: '100%' }}
                disabled={phase === 'validating'}
                onClick={handleMindsSSO}
              >
                {t('onboarding.minds.signIn')}
              </button>
            </>
          ) : (
            <>
              <div>
                <label className="arc-label">{t('onboarding.minds.apiKeyLabel')}</label>
                <input
                  type="password"
                  className="arc-input"
                  placeholder="mdb_..."
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  disabled={phase === 'validating'}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && canConnect && phase !== 'validating') handleConnect();
                  }}
                />
              </div>
              <button
                className="arc-btn"
                style={{ width: '100%' }}
                disabled={!canConnect || phase === 'validating'}
                onClick={handleConnect}
              >
                {phase === 'validating' ? t('onboarding.minds.connecting') : t('onboarding.minds.connect')}
              </button>
              <div style={{ fontSize: 10.5, letterSpacing: '0.05em', color: 'var(--arc-dim)', textAlign: 'center' }}>
                {t('onboarding.minds.noAccount')}{' '}
                <button
                  type="button"
                  className="arc-link"
                  onClick={() => host.openExternal(mindsRegisterUrl(host.isElectron ? 'desktop' : 'web'))}
                >{t('onboarding.minds.createOne')}</button>
              </div>
            </>
          )}
        </div>

        {phase === 'validating' && validatingBlock}
        {phase === 'signup-wait' && signupWaitBlock}

        {phase === 'signup-verify' && (
          <div className="arc-panel" role="status" style={{ padding: '14px 18px', fontSize: 11.5, lineHeight: 1.7, letterSpacing: '0.04em', color: 'var(--arc-muted)', textAlign: 'center' }}>
            {t('onboarding.minds.verifyBefore')}{' '}
            <b style={{ color: 'var(--arc-ink)' }}>{t('onboarding.minds.signIn')}</b>{' '}
            {t('onboarding.minds.verifyAfter')}
          </div>
        )}

        {phase === 'error' && (
          <div className="arc-error" role="alert">
            <span style={{ fontWeight: 700, flex: 'none' }}>✗</span>
            <span>{errorMsg}</span>
          </div>
        )}

        {phase !== 'validating' && (
          <button
            type="button"
            className="arc-link"
            onClick={() => {
              // Leaving for BYOK abandons any parked sign-up — tear its
              // loopback listener down so a later email-link click can't
              // yank the user back into the MindsHub path.
              if (phase === 'signup-wait') host.oauthCancel();
              setProvider('byok');
              setStep('byok');
              setApiKey('');
              setErrorMsg('');
              setSkippedMinds(true);
              setPhase('minds-no-llm');
            }}
          >{t('onboarding.minds.continueWithout')}</button>
        )}

        {phase !== 'validating' && (
          <div style={{ fontSize: 10.5, lineHeight: 1.5, letterSpacing: '0.04em', color: 'var(--arc-dim)', textAlign: 'center', maxWidth: 420 }}>
            {t('onboarding.agreePrefix')}{' '}
            <button type="button" className="arc-link" onClick={() => setLegalDoc('terms')}>{t('legal.terms')}</button>{' '}
            {t('onboarding.agreeAnd')}{' '}
            <button type="button" className="arc-link" onClick={() => setLegalDoc('privacy')}>{t('legal.privacy')}</button>.
          </div>
        )}
      </div>
    </ArcadeShell>
  );
}
