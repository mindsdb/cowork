import { useState, useEffect, useRef, useCallback } from 'react';
import SetupScreen from './pages/arcade/SetupScreen';
import OnboardingScreen from './pages/arcade/OnboardingScreen';
import CoworkApp from './CoworkApp';
import AccountOwnershipModal from './cowork/components/AccountOwnershipModal';
import RestartConfirmHost from './RestartConfirmHost';
import QuitConfirmHost from './QuitConfirmHost';
import FactoryStartGate from './cowork/factory/FactoryStartGate';
import Takeover from './cowork/components/ui/Takeover';
import { WelcomeLoading, applyArcadePreset } from './WelcomeLoading';
import { OrgSwitchTakeover } from './OrgSwitchTakeover';
import { carryOrgSwitch, endOrgSwitch } from './lib/orgSwitch';
import { host, type AccountOwnershipQuestion } from './platform/host';
import type { UpdateCoordinatorState } from '../shared/update-coordinator';
import { ShellTooOldNotice } from './ShellTooOldNotice';
import { ShellOsCappedNotice } from './ShellOsCappedNotice';
import type { ShellSupportVerdict } from '../shared/shell-support';
import { loadSkin, persistSkin } from './lib/skins';
import { syncSettingsToDb, syncModelsToDbWithRetry } from './lib/syncSettings';
import { resolveBootTarget, resolveRegistrationConsent } from './lib/bootTarget';
import { setOrgMode } from './lib/orgMode';
import { setLiveApps } from './lib/liveApps';
import { setDraftLinks } from './lib/draftLinks';
import { setArtifactWebsites } from './lib/artifactWebsites';
import { resolveDocsEnabled, setDocsEnabled } from './lib/docsEnabled';
import { trackBootScreenResolved, trackShellUpdatePhase, drainUpdateJournal } from './cowork/lib/analytics';
import { reportTitleRow } from './cowork/lib/titleRow';
import { FADE_MS, launchHold } from './lib/bootWelcome';
import { runPostAuthHandshake } from './lib/postAuth';
import type { BootPhase } from '../shared/boot-status';
import { PLATFORM_UI } from './lib/deployment';
import { checkServiceReady } from './lib/serviceReady';
import { useTranslation } from './lib/i18n';
import './styles.css';

// Onboarding flow:
//   loading (welcome orb) → auth (sign in / register / continue without) →
//   setup (install) → terminal. Agent + theme are not onboarding steps: these
//   pages show the saved look, which is changed inside the app.
type Page = 'loading' | 'auth' | 'setup' | 'setupError' | 'terminal';

// Per-browser terms-consent flag (web). Desktop also records consent in
// ~/.anton/.env (ANTON_TERMS_CONSENT), written when auth completes.
const TERMS_CONSENT_KEY = 'anton.termsConsent';

function hasCodeFixture(): boolean {
  return import.meta.env.DEV
    && typeof window !== 'undefined'
    && new URLSearchParams(window.location.search).has('codeFixture');
}

function hasLocalTermsConsent(): boolean {
  try {
    return typeof window !== 'undefined'
      && window.localStorage.getItem(TERMS_CONSENT_KEY) === 'true';
  } catch {
    return false;
  }
}

function rememberTermsConsent(): void {
  try { window.localStorage.setItem(TERMS_CONSENT_KEY, 'true'); } catch {}
}

export default function App() {
  const { t } = useTranslation('app');
  // Code fixtures are a development-only visual QA surface. Let them bypass
  // first-run/auth routing so interrupted, approval, failure, dense, and
  // responsive states stay deterministic even on a clean local profile.
  const [page, setPage] = useState<Page>(() => hasCodeFixture() ? 'terminal' : 'loading');
  // ENG-922: model lines handed up by OnboardingScreen when it deferred to the
  // setup/install screen (server wasn't up to take the DB write). Consumed once
  // by handlePostAuth after install. A ref (not state) — it drives a one-shot
  // side effect, not a render; it also must survive the auth→setup→install page
  // transitions without re-rendering.
  const deferredModelRef = useRef<string[] | null>(null);
  // Guards the setupError Retry button so a double-click can't fan out redundant
  // concurrent handshakes.
  const [retrying, setRetrying] = useState(false);
  const [serviceUnconfigured, setServiceUnconfigured] = useState(false);
  const enterService = useCallback(async () => {
    setRetrying(true);
    try {
      const result = await checkServiceReady(() => host.checkConfigured());
      const orgMode = result.orgMode ?? host.isWeb;
      setOrgMode(orgMode);
      setLiveApps(result.liveApps);
      setDraftLinks(result.draftLinks);
      setArtifactWebsites(result.artifactWebsites);
      setDocsEnabled(resolveDocsEnabled(result.docsEnabled, orgMode));
      setServiceUnconfigured(result.state === 'unconfigured');
      setPage(result.state === 'ready' ? 'terminal' : 'auth');
    } finally {
      setRetrying(false);
    }
  }, []);
  const [updateState, setUpdateState] = useState<UpdateCoordinatorState | null>(null);
  // Names the launch screen's status line. A boot-time update (an OTA, or the
  // boot install of a stranded shell update) outranks it.
  const [bootPhase, setBootPhase] = useState<BootPhase>(host.isWeb ? 'workspace' : 'starting');
  const [launchLeaving, setLaunchLeaving] = useState(false);
  // ENG-1047: is the installed shell inside the supported desktop window? The
  // UI hot-updates while the shell waits for a relaunch, so a newer UI on a
  // shell weeks old is routine — and until now silent. Resolved once per
  // launch from the bridge and the live manifest; null means show nothing.
  // Dismissal is this mount's state only, so the notice is back next launch.
  const [shellSupport, setShellSupport] = useState<ShellSupportVerdict | null>(null);
  const [tooOldDismissed, setTooOldDismissed] = useState(false);
  const [osCappedDismissed, setOsCappedDismissed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    host.getShellSupport()
      .then((verdict) => { if (!cancelled) setShellSupport(verdict); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);
  // No setters: the pages before the app show the saved look and offer no
  // control to change it.
  const [skin] = useState(loadSkin);
  const [theme] = useState<'light' | 'dark'>(() => {
    try {
      const saved = window.localStorage.getItem('anton.theme');
      if (saved === 'light' || saved === 'dark') return saved;
    } catch {}
    return document.body.dataset.theme === 'light' ? 'light' : 'dark';
  });

  // Keep body skin + onboarding shell preset + persistence in sync.
  useEffect(() => {
    document.body.dataset.skin = skin;
    persistSkin(skin);
    applyArcadePreset(skin);
  }, [skin]);

  // Apply + persist the light/dark theme (mirrors CoworkApp), then refresh
  // the arcade preset since the preset depends on the active theme.
  useEffect(() => {
    try { window.localStorage.setItem('anton.theme', theme); } catch {}
    document.body.classList.remove('gf-theme-dark', 'gf-theme-light');
    document.body.classList.add(theme === 'light' ? 'gf-theme-light' : 'gf-theme-dark');
    document.body.dataset.theme = theme;
    reportTitleRow();
    const gf = (window as unknown as { gravityField?: { setTheme?: (t: string) => void } }).gravityField;
    if (gf && typeof gf.setTheme === 'function') gf.setTheme(theme);
    applyArcadePreset(skin);
  }, [theme, skin]);

  // A page change can add or remove the title row, and a zoom resizes it.
  useEffect(() => {
    reportTitleRow();
    window.addEventListener('resize', reportTitleRow);
    return () => window.removeEventListener('resize', reportTitleRow);
  }, [page]);

  // Mounted for the app's lifetime so shell milestones reach PostHog from the
  // first screen, onboarding included.
  useEffect(() => {
    return host.watchUpdateState((state) => {
      setUpdateState(state);
      trackShellUpdatePhase(state.shell.snapshot);
    });
  }, []);

  useEffect(() => {
    if (hasCodeFixture()) return;
    async function init() {
      if (!PLATFORM_UI) {
        await enterService();
        return;
      }
      // Boot-routing decision lives in a pure, tested unit (resolveBootTarget).
      // readSettings() is best-effort there, so a hosted-web /settings/raw 403
      // (ENG-817) can't abort the gate and strand a configured instance on the
      // auth screen; config_ready (health) drives the real decision.
      // hasLocalTermsConsent() is internally try/caught (returns false on any
      // localStorage error), so calling it outside resolveBootTarget's guard is
      // safe — it can't throw and escape init() (ENG-848 review note).
      // ENG-2167: third consent source. On hosted web the first two can never
      // fire — readSettings degrades to {} and cowork-server has no
      // ANTON_TERMS_CONSENT — so localStorage was the only one left, and it is
      // per-browser. Registration already agreed the same Terms and Privacy
      // Policy. Resolved here rather than inside resolveBootTarget so that unit
      // stays free of module loading, and never throws (see its doc comment).
      // On desktop, checkConfigured waits for the local server to start.
      const decision = await resolveBootTarget(
        { ...host, checkConfigured: () => host.checkConfigured().finally(() => setBootPhase('workspace')) },
        hasLocalTermsConsent(),
        await resolveRegistrationConsent(host.isWeb, () => import('./lib/keycloak')),
      );
      const target: Page = decision.target;
      // Fail-safe for an unresolved mode: treat it as org in the web build. The
      // opposite default would render desktop-only artifact actions (Share,
      // Update, the iframe preview) in an org deployment whose /health blipped.
      const orgMode = decision.orgMode ?? host.isWeb;
      setOrgMode(orgMode);
      setLiveApps(decision.liveApps);
      setDraftLinks(decision.draftLinks);
      setArtifactWebsites(decision.artifactWebsites);
      // After the fail-safe above: an unreadable /health hides doc entries in
      // the web build and keeps them on desktop.
      setDocsEnabled(resolveDocsEnabled(decision.docsEnabled, orgMode));
      // ENG-921: record the resolved first screen + ground-truth server-install
      // state before sign-in, so first-run breakage between download and a
      // healthy server is measurable (app_installed only fires once the server
      // is healthy). Desktop-only and fire-and-forget — it never blocks boot.
      void trackBootScreenResolved(target);
      // The UI/server update outcomes of the launch that just reloaded into
      // this renderer. After the boot gate, so a boot-time apply is in it.
      void drainUpdateJournal();
      const { holdMs, fade } = launchHold(performance.now());
      if (holdMs) await new Promise((r) => setTimeout(r, holdMs));
      if (fade) {
        setLaunchLeaving(true);
        await new Promise((r) => setTimeout(r, FADE_MS));
      }
      setPage(target);
    }
    init();
  }, [enterService]);

  // Common final step for every path that leads to the chat UI:
  // push any credentials sitting in ~/.cowork/.env into the server DB so
  // config_ready is true on first mount. Called from both the already-installed
  // login path and the post-install path so the handshake is never skipped.
  const handlePostAuth = async () => {
    // Push .env credentials into the DB, then replay any deferred onboarding
    // model (see deferredModelRef). Decision extracted to runPostAuthHandshake
    // so the exhausted-retry transition — route to a retryable error instead of
    // silently entering the app config-not-ready — is unit-tested without
    // rendering App (ENG-922, #455 review).
    const res = await runPostAuthHandshake({
      readSettings: () => host.readSettings(),
      syncSettingsToDb,
      replayModels: (lines) => syncModelsToDbWithRetry(lines),
      deferredModelLines: deferredModelRef.current,
    });
    if (res.clearDeferred) deferredModelRef.current = null;
    setPage(res.next);
  };

  // After login (SSO or BYOK): consent is recorded and a provider is saved.
  // Ensure the backend is installed, then run the credential handshake.
  // `deferredModelLines` is present only when onboarding deferred to setup (the
  // fresh-install/server-not-up race, ENG-922); stashed for handlePostAuth to
  // replay once install finishes.
  const handleAuthComplete = async (deferredModelLines?: string[]) => {
    deferredModelRef.current = deferredModelLines ?? null;
    rememberTermsConsent();
    /* The sidecar deliberately keeps running here. `persistOnboarding` has
     * already written every setting to it over loopback and treats that DB
     * write as authoritative, so a fresh process would only read back what
     * this one already holds. Restarting would also throw away the MindsHub
     * credential, which lives in the sidecar's memory and nowhere else.
     * `syncMindsCredential` hands it to the replacement before `startServer`
     * resolves, so the restart buys a stop, a cold start and a re-push, and
     * changes nothing the user can see. */
    try {
      const status = await host.checkInstall();
      if (!status.antonInstalled || !status.serverDepsReady) {
        setPage('setup');
        return;
      }
    } catch {
      setPage('setup');
      return;
    }
    await handlePostAuth();
  };

  // After install: server is up — run the same credential handshake.
  const handleInstallComplete = async () => {
    await handlePostAuth();
  };

  // Who owns the data already on this machine, when nothing on disk can say.
  //
  // Mounted HERE, in the shell, rather than inside CoworkApp: an account that has
  // been resolved onto its own empty root has no credentials in that root, so
  // config_ready is false and boot routes to 'auth'. A dialog living on the
  // 'terminal' route would be unreachable in exactly the state that needs it.
  const [ownership, setOwnership] = useState<AccountOwnershipQuestion | null>(null);
  useEffect(() => {
    let cancelled = false;
    host.accountOwnershipPending()
      .then((question) => { if (!cancelled) setOwnership(question); })
      .catch(() => { });
    return () => { cancelled = true; };
  }, [page]);

  const [ownershipError, setOwnershipError] = useState<string | null>(null);
  const decideOwnership = useCallback(async (keepExisting: boolean) => {
    if (!ownership) return;
    const { ok, reason } = await host.decideAccountOwnership(ownership.accountId, keepExisting);
    if (!ok) {
      // The claim can fail to write or lose a race to another launch. Closing
      // the dialog here would leave the person on an empty app having just said
      // the history was theirs, with nothing said about why it is not.
      setOwnershipError(
        reason === 'account-changed'
          ? t('ownership.accountChanged')
          : t('ownership.claimFailed'),
      );
      return;
    }
    setOwnershipError(null);
    setOwnership(null);
    // Reload on BOTH answers. Taking the data restarted the sidecar onto it;
    // declining moved the sidecar off it. Either way everything already on
    // screen, and the conversation caches behind it, came from the other
    // database.
    carryOrgSwitch('workspace');
    window.location.reload();
  }, [ownership, t]);

  // A switch carried into a launch that lands on onboarding or an error has
  // nothing left to load; that screen says what happens next.
  useEffect(() => {
    if (page !== 'loading' && page !== 'terminal') endOrgSwitch();
  }, [page]);

  const isMac = host.isMac();
  const buttonsOverPage = host.hasWindowButtonOverlay();
  // Where a notice clears the window's buttons on the pages with no title row.
  const noticeTop = isMac ? 40 : buttonsOverPage ? 56 : 12;
  const isArcadePage = page !== 'terminal';
  // The two dead ends before the app: setup failed, or the hosted service isn't ready.
  const blocked = page === 'setupError' ? 'setupError'
    : page === 'auth' && !PLATFORM_UI ? (serviceUnconfigured ? 'serviceUnconfigured' : 'serviceUnavailable')
    : null;
  const retrySetup = async () => { setRetrying(true); try { await handlePostAuth(); } finally { setRetrying(false); } };

  return (
    <>
      {/* Drag overlay for the chromeless arcade pages (auth/setup). */}
      {(isMac || buttonsOverPage) && isArcadePage && <div className="titlebar-drag" />}

      {/* The restart confirmation behind every update Restart (ENG-3291). Mounted
          here for the same reason as the ownership dialog: it must reach a
          restart asked from any page, including onboarding. */}
      <RestartConfirmHost />
      <QuitConfirmHost />

      <FactoryStartGate />

      {ownership && (
        <AccountOwnershipModal
          open
          accountLabel={ownership.accountLabel}
          error={ownershipError}
          onDecide={decideOwnership}
          onDismiss={() => { setOwnershipError(null); setOwnership(null); }}
        />
      )}

      {page === 'loading' && <WelcomeLoading phase={bootPhase} update={updateState} leaving={launchLeaving} onSkipUpdate={() => { void host.skipLaunchUpdate(); }} />}
      {page === 'terminal' && <OrgSwitchTakeover mode="cover" />}

      {/* Too-old shell notice (ENG-1047). Mounted here, like the ownership
          dialog above, so it reaches the first screen after launch whether
          that is onboarding or the chat app. Hidden only while the welcome
          orb is up, and on web, stable and preview, where the verdict is
          never `too-old`. */}
      {page !== 'loading' && shellSupport?.status === 'too-old' && !tooOldDismissed && (
        <ShellTooOldNotice
          verdict={shellSupport}
          shellAuto={updateState?.shell.snapshot ?? null}
          onDismiss={() => setTooOldDismissed(true)}
          topOffset={noticeTop}
        />
      )}

      {page !== 'loading' && shellSupport?.status === 'os-capped' && !osCappedDismissed && (
        <ShellOsCappedNotice
          verdict={shellSupport}
          onDismiss={() => setOsCappedDismissed(true)}
          topOffset={noticeTop}
        />
      )}

      {page === 'auth' && PLATFORM_UI && <OnboardingScreen onComplete={handleAuthComplete} />}

      {page === 'setup' && <SetupScreen onComplete={handleInstallComplete} />}

      {blocked && (
        <Takeover
          title={t(`shell.${blocked}Title`)}
          status={t(`shell.${blocked}Body`)}
          actions={{ primary: {
            label: retrying ? t('shell.retrying') : t(blocked === 'setupError' ? 'shell.retry' : 'shell.tryAgain'),
            disabled: retrying,
            onClick: blocked === 'setupError' ? retrySetup : enterService,
          } }}
        />
      )}

      {page === 'terminal' && <CoworkApp />}
    </>
  );
}
