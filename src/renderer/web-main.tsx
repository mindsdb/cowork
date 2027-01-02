// Web entrypoint. Mounts the same gated <App /> as Electron.
//
// App.tsx runs the onboarding gates (Intro, Terms, Setup, Onboarding, cowork).
// Each gate's bridge call goes through `host.*`, which routes to ~/.anton/.env
// via FastAPI in web and via window.antontron in Electron. Setup auto-completes
// on web (the FastAPI host running this code IS the install).
//
// Auth: canonical web instances require a Keycloak login (onLoad
// 'login-required'), same as the MindsHub console (mindshub_frontend). An
// unauthenticated visitor is redirected to Keycloak before <App /> mounts; the
// resulting token rides as `Authorization: Bearer` on every /api call (see
// host.ts / cowork/api.js), which the ingress auth subrequest validates.
//
// TRANSITION EXCEPTION — legacy per-user hosts (cw-<id>.<env>.mindshub.ai):
// these predate the k8s multitenant deployment and are gated upstream (Worker /
// ingress) rather than by the SPA's own Keycloak login. They were never
// registered as Keycloak redirect URIs, and Keycloak (26.5) cannot
// subdomain-wildcard a dynamic per-user host, so the onLoad:'login-required'
// that #473 applied to ALL hosts (when it retired the isCloudHosted bypass)
// breaks them with "Invalid parameter: redirect_uri". Skip the Keycloak wrapper
// on cw-<id> hosts — restoring their pre-#473 behaviour — until they are
// migrated onto cowork.<env>.mindshub.ai, at which point delete this branch.
//
// Same as main.tsx:
//   - First-paint theme bootstrap (avoids palette flash).
//   - Tailwind + cowork tokens loaded in the same order.

import { StrictMode, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { ReactKeycloakProvider } from '@react-keycloak/web';
// Order matters: globals/skin/styles first, Tailwind utilities LAST so
// utilities win equal-specificity ties against legacy classes — matching
// the Electron bundle, where the App-subtree CSS imports execute before
// main.tsx's tailwind.css import. Before this reorder the web bundle had
// the opposite tie-resolution from Electron for every migrated component.
/* KaTeX's stylesheet for the math MarkdownContent renders (remark-math and
 * rehype-katex), before globals.css so its `.katex-display` tweaks win, as in
 * main.tsx. Without it the browser shows each formula's MathML copy as text. */
import 'katex/dist/katex.min.css';
import './cowork/styles/globals.css';
import './cowork/styles/skin-8bit.css';
import './styles.css';
import './cowork/styles/tailwind.css';
import App from './App';
import {
  pinWebOrganizationCacheIdentity,
  requireWebOrganizationCacheIdentity,
} from './cowork/lib/organizationCacheIdentity';
import { prepareForOrganizationReload } from './cowork/lib/organizationTransition';
import { noteAccountVisit } from './cowork/lib/accountVisit';
import { captureConsoleHandoff, holdAccountEntry } from './cowork/lib/consoleHandoff';
import { captureSettingsDeepLink } from './cowork/lib/settingsDeepLink';
import { captureSignupWelcome } from './cowork/lib/signupWelcome';
import { captureCustomMcpCompletion, isCustomMcpFinishPage } from './cowork/lib/customMcpFinish';
import CustomMcpFinishPage from './cowork/components/connector/CustomMcpFinishPage';
import { captureOAuthCompletion, isOAuthFinishPage } from './cowork/lib/oauthFinish';
import OAuthFinishPage from './cowork/components/connector/OAuthFinishPage';
import { keycloak, mobileSession, mobileShellAdapter } from './lib/keycloak';
import { keycloakInitOptions } from './lib/mobileAuth';
import { applyMobileShellDocument, mobileShell } from './lib/mobileShell';
import { startMobilePush } from './lib/mobilePush';
import { MobileShellRoot } from './MobileShellRoot';
import { isLegacyTenantHost } from './lib/legacyHost';
import { isSignInCallback, prepareSignInReturn, signInRedirectUri } from './lib/signInReturn';
import {
  captureSignUpRequest,
  finishSignUpRequest,
  restoreCarriedSignUpHandoff,
  signUpRequested,
} from './lib/signUpRequest';
import { loadSkin, seedBrandDefaults } from './lib/skins';
import { DEPLOYMENT_BRAND } from './lib/deploymentBrand';
import { applyBrandIcons } from './lib/navBranding';
import { WelcomeLoading, applyArcadePreset } from './WelcomeLoading';
import { whenI18nReady } from './lib/i18n';

(() => {
  applyBrandIcons(DEPLOYMENT_BRAND);
  // Before reading either preference, so a changed brand default applies now.
  seedBrandDefaults();
  let theme: 'light' | 'dark' = 'dark';
  try {
    const saved = window.localStorage.getItem('anton.theme');
    if (saved === 'light' || saved === 'dark') theme = saved;
  } catch {}
  document.body.dataset.theme = theme;
  document.body.dataset.skin = loadSkin();
  document.body.classList.add(theme === 'light' ? 'gf-theme-light' : 'gf-theme-dark');
  applyArcadePreset(document.body.dataset.skin);
  // Inside the mobile app (ENG-4023): data-shell on <html> and
  // viewport-fit=cover, so the safe-area padding applies. Browsers: untouched.
  if (mobileShell) applyMobileShellDocument(mobileShell);
})();

// Mobile app: listen for push taps before anything else, so a tap that
// launched the app is kept until the router exists (lib/mobilePush.ts).
if (mobileShell) startMobilePush();

// A website sign-up finished in a new tab (email verification) gets its
// attribution back before anything reads it.
restoreCarriedSignUpHandoff(isSignInCallback(window.location.hash));
// Before the redirect below drops the query string: a console link's
// ?from=console&mode=…&sample=…, or a website link's ?from=site&usecase=…, has
// to outlive the Keycloak round trip.
captureConsoleHandoff();
// A website sign-up button's ?signup=1.
captureSignUpRequest();
// Same for a link into Settings (?settings=appearance&section=branding).
captureSettingsDeepLink();
// And a brand-new account's landing (?welcome=1&from=desktop, ENG-4288).
captureSignupWelcome();
// And a sign-in's one-time id, carried in the fragment.
captureCustomMcpCompletion();
captureOAuthCompletion();

// Legacy per-user host (cw-<id>): canonical `cowork.*` and localhost dev are
// unaffected — see the TRANSITION EXCEPTION note above and lib/legacyHost.ts.
const legacyTenant = isLegacyTenantHost(window.location.hostname);
// Match App.tsx's development-only Code fixture bypass. Keeping this outside
// production builds gives visual QA a browser-renderable surface without ever
// weakening the canonical web app's Keycloak gate.
const codeFixture = import.meta.env.DEV && new URLSearchParams(window.location.search).has('codeFixture');
// Before choosing the page: a sign-in pop-up comes back from Keycloak on the
// root, and only the restored path says it is a finish page.
if (!legacyTenant && !codeFixture && !mobileShell) prepareSignInReturn();
// A sign-in pop-up shows only its completion page, never the app.
const page = isCustomMcpFinishPage() ? <CustomMcpFinishPage />
  : isOAuthFinishPage() ? <OAuthFinishPage /> : <App />;

const cleanRedirectUri = signInRedirectUri();
// In a browser, log in on load. In the mobile app, sign in from the app's own
// screen through the system browser sheet (MobileShellRoot, lib/mobileAuth.ts).
// A website sign-up first checks for a session without a prompt: Keycloak's
// sign-up page would end one (lib/signUpRequest.ts).
const signingUp = !legacyTenant && !codeFixture && !mobileShell && signUpRequested();
const initOptions = signingUp
  ? { ...keycloakInitOptions(cleanRedirectUri, null), onLoad: 'check-sso' as const }
  : keycloakInitOptions(cleanRedirectUri, mobileShellAdapter);

function onSignUpEvent(event: string) {
  if (event === 'onReady' || event === 'onInitError') finishSignUpRequest(keycloak, cleanRedirectUri);
}

// Holds the app back while the sign-up redirect leaves.
function SignUpGate({ children }: { children: ReactNode }) {
  return keycloak.authenticated ? <>{children}</> : <WelcomeLoading />;
}

if (!legacyTenant && !codeFixture) requireWebOrganizationCacheIdentity();

function bindOrganizationCacheTokens(tokens: { token?: string }) {
  // Before the pin below lets the app write this account's caches, which are
  // part of what says the account has been here before.
  noteAccountVisit(tokens.token);
  // After the visit is decided: only a first visit takes the account's entry.
  holdAccountEntry(tokens.token);
  if (pinWebOrganizationCacheIdentity(tokens.token) === 'changed') {
    prepareForOrganizationReload();
  }
}

const root = document.getElementById('root')!;

// Load the user's language before the first paint (bounded, never rejects).
void whenI18nReady().then(() => {
  createRoot(root).render(
    <StrictMode>
      {legacyTenant || codeFixture ? (
        // Access is gated upstream; render directly without a Keycloak login.
        page
      ) : mobileShell ? (
        <MobileShellRoot
          shell={mobileShell}
          authClient={keycloak}
          initOptions={initOptions}
          onTokens={bindOrganizationCacheTokens}
          session={mobileSession}
        >
          {page}
        </MobileShellRoot>
      ) : (
        // LoadingComponent holds the mount until keycloak.init() resolves. Without
        // it the provider renders App immediately, App's boot effect probes
        // /api/v1/health before `authenticated` is set, getAccessToken() returns
        // null so no Bearer is attached, the auth ingress 401s the probe, and
        // resolveBootTarget lands a signed-in user on the auth screen.
        <ReactKeycloakProvider
          authClient={keycloak}
          initOptions={initOptions}
          LoadingComponent={<WelcomeLoading />}
          onTokens={bindOrganizationCacheTokens}
          onEvent={signingUp ? onSignUpEvent : undefined}
        >
          {signingUp ? <SignUpGate>{page}</SignUpGate> : page}
        </ReactKeycloakProvider>
      )}
    </StrictMode>
  );
});
