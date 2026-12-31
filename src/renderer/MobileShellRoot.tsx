// The web entry's root inside the mobile app (ENG-4023).
//
// A browser logs in on load by redirecting to Keycloak (web-main.tsx). The app
// can't: that would open the system browser sheet the moment it starts. So it
// initializes Keycloak without `onLoad`, and until the user is signed in shows
// a sign-in screen whose buttons open the sheet (lib/mobileAuth.ts). A session
// saved by an earlier launch is restored first, so a returning user goes
// straight in (lib/mobileSession.ts). A shell older than MIN_SHELL_VERSION
// gets an update screen and nothing else.

import { useEffect, useState, type ReactNode } from 'react';
import { ReactKeycloakProvider, useKeycloak } from '@react-keycloak/web';
import type Keycloak from 'keycloak-js';
import { ArcadeShell } from './pages/arcade/components';
import OrbitMorph from './cowork/components/ui/OrbitMorph';
import { productName } from './lib/deploymentBrand';
import { STOCK_PRODUCT_NAME } from '../shared/product-name';
import { MIN_SHELL_VERSION, shellNeedsUpdate, type MobileShell } from './lib/mobileShell';
import { WelcomeLoading } from './WelcomeLoading';
import { mobilePush, mobilePushSignedIn } from './lib/mobilePush';
import { MobilePushPrompt } from './MobilePushPrompt';
import type { RestoreResult } from './lib/mobileSession';

const SIGN_IN_FAILED = 'We could not sign you in. Please try again.';
// Only a UI hint survives Android terminating the WebView during browser sign-in.
const ANDROID_SIGN_IN_PENDING = 'cowork.androidSignInPending';
const INTERRUPTED_SIGN_IN = 'Sign-in was interrupted. Tap Sign in with MindsHub to continue.';

function markAndroidSignIn(pending: boolean) {
  try {
    if (pending) localStorage.setItem(ANDROID_SIGN_IN_PENDING, '1');
    else localStorage.removeItem(ANDROID_SIGN_IN_PENDING);
  } catch {
    // Authentication still works when browser storage is unavailable.
  }
}

export const MOBILE_AUTH_STARTUP_TIMEOUT_MS = 15_000;

interface SignInClient {
  login(): Promise<void>;
  register(): Promise<void>;
}

/** The app's sign-in screen: one button for sign-in, one link for sign-up. */
export function ShellSignIn({ auth, failed = false, android = false }: { auth: SignInClient; failed?: boolean; android?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(() => {
    if (failed) return 'Sign-in did not finish. Please try again.';
    if (!android) return null;
    try {
      return localStorage.getItem(ANDROID_SIGN_IN_PENDING) ? INTERRUPTED_SIGN_IN : null;
    } catch {
      return null;
    }
  });

  useEffect(() => {
    if (error === INTERRUPTED_SIGN_IN) markAndroidSignIn(false);
  }, [error]);

  // After a failed init the Keycloak client may be unusable (no endpoints
  // loaded), so "Try again" starts the page over; the callback is already
  // gone from the URL, so this lands back here, never in a loop.
  const run = async (action: 'login' | 'register') => {
    if (busy) return;
    if (failed) {
      window.location.reload();
      return;
    }
    setBusy(true);
    setError(null);
    if (android) markAndroidSignIn(true);
    try {
      // Resolves without signing in when the user closes the sheet: stay here.
      await auth[action]();
    } catch {
      setError(SIGN_IN_FAILED);
    } finally {
      if (android) markAndroidSignIn(false);
      setBusy(false);
    }
  };

  return (
    <ArcadeShell>
      <div className="arc-stack" style={{ gap: 'var(--space-4)' }} data-testid="shell-sign-in">
        <OrbitMorph state="idle" size={72} />
        <div className="arc-welcome-title">{productName(STOCK_PRODUCT_NAME)}</div>
        <div style={{ fontSize: 'var(--text-13)', lineHeight: 'var(--leading-normal)', color: 'var(--arc-muted)', textAlign: 'center', maxWidth: 420 }}>
          Check on your tasks, answer questions and approve next steps from anywhere.
        </div>
        {error && (
          <div role="alert" style={{ fontSize: 'var(--text-13)', lineHeight: 'var(--leading-normal)', color: 'var(--arc-red)', textAlign: 'center' }}>
            {error}
          </div>
        )}
        <button type="button" className="arc-btn" style={{ width: '100%' }} disabled={busy} onClick={() => run('login')}>
          {failed ? 'Try again' : 'Sign in with MindsHub'}
        </button>
        {!failed && (
          <div style={{ fontSize: 'var(--text-sm)', lineHeight: 'var(--leading-normal)', color: 'var(--arc-muted)', textAlign: 'center' }}>
            New to MindsHub?{' '}
            <button type="button" className="arc-link" disabled={busy} onClick={() => run('register')}>
              Create account
            </button>
          </div>
        )}
      </div>
    </ArcadeShell>
  );
}

/** Shown, and never dismissed, when the native shell is too old for this web build. */
export function ShellUpdateRequired({ platform }: { platform: MobileShell['platform'] }) {
  const store = platform === 'ios' ? 'the App Store' : 'Google Play';
  return (
    <ArcadeShell>
      <div className="arc-stack" style={{ gap: 'var(--space-4)' }} data-testid="shell-update-required">
        <div className="arc-welcome-title">Update {productName(STOCK_PRODUCT_NAME)}</div>
        <div style={{ fontSize: 'var(--text-13)', lineHeight: 'var(--leading-normal)', color: 'var(--arc-muted)', textAlign: 'center', maxWidth: 420 }}>
          This version of the app is no longer supported. Update {productName(STOCK_PRODUCT_NAME)} from {store} to continue.
        </div>
      </div>
    </ArcadeShell>
  );
}

function SignedInGate({ children, android }: { children: ReactNode; android: boolean }) {
  const { keycloak } = useKeycloak();
  const signedInAs = keycloak.authenticated ? keycloak.subject ?? null : null;
  // Push (lib/mobilePush.ts): register this phone for the signed-in user if
  // notifications are allowed; otherwise the soft prompt offers them later.
  useEffect(() => {
    if (signedInAs) {
      if (android) markAndroidSignIn(false);
      mobilePushSignedIn(signedInAs);
    }
  }, [android, signedInAs]);
  if (!keycloak.authenticated) return <ShellSignIn auth={keycloak} android={android} />;
  return (
    <>
      {children}
      <MobilePushPrompt controller={mobilePush()} />
    </>
  );
}

type KeycloakTokens = { token?: string; refreshToken?: string; idToken?: string };

/** Keeps the signed-in session across launches (lib/mobileSession.ts). */
export interface MobileShellSession {
  restore(): Promise<RestoreResult>;
  save(tokens: KeycloakTokens): Promise<void>;
  forget(): Promise<void>;
}

export interface MobileShellRootProps {
  shell: MobileShell;
  authClient: Keycloak;
  initOptions: Record<string, unknown>;
  onTokens?: (tokens: KeycloakTokens) => void;
  session?: MobileShellSession | null;
  children: ReactNode;
}

export function MobileShellRoot({ shell, authClient, initOptions, onTokens, session, children }: MobileShellRootProps) {
  // The provider never leaves its loading view when init() rejects (a failed
  // code exchange, Keycloak unreachable), so catch that here.
  const [initFailed, setInitFailed] = useState(false);
  const [initialized, setInitialized] = useState(false);
  const needsUpdate = shellNeedsUpdate(shell.version, MIN_SHELL_VERSION);
  const [restored, setRestored] = useState<RestoreResult | null>(session ? null : { kind: 'none' });

  // Bound the whole startup, including native storage and Keycloak's own
  // forced refresh after receiving restored tokens. That second request has
  // no AbortSignal, so the restore fetch's timeout cannot protect this view.
  // Keep the saved session for a reload; a late init cannot leave the retry
  // screen because initFailed remains set for this page's lifetime.
  useEffect(() => {
    if (needsUpdate || initialized || initFailed) return undefined;
    const timer = window.setTimeout(() => setInitFailed(true), MOBILE_AUTH_STARTUP_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [needsUpdate, initialized, initFailed]);

  useEffect(() => {
    if (!session || needsUpdate) return undefined;
    let current = true;
    session.restore()
      .catch((): RestoreResult => ({ kind: 'none' }))
      .then((result) => { if (current) setRestored(result); });
    return () => { current = false; };
  }, [session, needsUpdate]);

  if (needsUpdate) {
    return <ShellUpdateRequired platform={shell.platform} />;
  }
  // Keycloak unreachable with a session saved: offer a retry, which reloads
  // and restores again, rather than signing the user out.
  if (initFailed || restored?.kind === 'unavailable') return <ShellSignIn auth={authClient} failed />;
  if (!restored) return <WelcomeLoading phase="signingIn" />;

  const tokens = restored.kind === 'restored' ? restored.session : null;
  return (
    <ReactKeycloakProvider
      authClient={authClient}
      initOptions={tokens ? { ...initOptions, ...tokens } : initOptions}
      LoadingComponent={<WelcomeLoading phase="signingIn" />}
      onTokens={(next) => {
        onTokens?.(next);
        if (next.refreshToken) void session?.save(next);
      }}
      onEvent={(event) => {
        if (event === 'onReady') setInitialized(true);
        if (event === 'onInitError') setInitFailed(true);
        // Signed out, or Keycloak ended the session: nothing to restore.
        if (event === 'onAuthLogout') void session?.forget().catch(() => setInitFailed(true));
      }}
    >
      <SignedInGate android={shell.platform === 'android'}>{children}</SignedInGate>
    </ReactKeycloakProvider>
  );
}

export default MobileShellRoot;
