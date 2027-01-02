import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
// NOTE: the `import App` above pulls in the app's CSS first (App.tsx →
// styles.css, CoworkApp.tsx → globals.css), so despite appearing first
// here, Tailwind utilities actually land AFTER globals.css/styles.css
// in both the dev and production bundles — utilities WIN equal-specificity
// ties against legacy classes. Legacy rules that still beat utilities do
// so via higher selector specificity (e.g. `.menu .menu-item`), which is
// why some migrated components carry `!` important utilities (ENG-1017).
import './cowork/styles/tailwind.css';
// KaTeX stylesheet for math formula rendering (remark-math + rehype-katex
// in the Markdown stack). Bundled locally by Vite — cowork's CSP forbids
// CDN scripts, so the MathJax-from-CDN approach used by mindshub_frontend
// isn't an option here. Imported before globals.css so our spacing tweaks
// (see the `.katex-display` rules there) win on shared selectors.
import 'katex/dist/katex.min.css';
// Load cowork's token system globally — the arcade onboarding screens
// rely on it for the bundled fonts (JetBrains Mono) and the terminal
// page for its theme tokens. Antontron's own styles.css aliases its
// legacy var names to the new tokens.
import './cowork/styles/globals.css';
import './cowork/styles/skin-8bit.css';
import './styles.css';
import { loadSkin } from './lib/skins';
import { whenI18nReady } from './lib/i18n';
import { purgeOrganizationScopedState, purgeStaleAccountState } from './cowork/lib/accountLocalState';
import { accountSessionSync, isMac } from './platform/host';
import { allowPreviewListenerInThisWindow } from './lib/previewListener';
import { reset as resetOnboardingProgress } from './cowork/components/onboarding/onboardingStore';

// Drop the previous account's browser caches BEFORE React mounts.
//
// It cannot wait for an effect. `useDraft` seeds its state during render, from a
// key the home composer spells as the literal 'new' — the same key for every
// account — so an effect-time purge runs a frame after the previous account's
// unsent message is already on screen and in component state. The account id is
// resolved in preload, which re-runs on every reload, so a sign-out reload sees
// the new value rather than the one the window was created with.
const shellSession = accountSessionSync();
const purgedStaleAccount = purgeStaleAccountState(
  shellSession?.accountId ?? null,
  shellSession?.legacyState ?? 'keep',
);
// onboardingStore reads its own localStorage keys into a module-level
// variable at import time — which happens above, via `import App`'s
// dependency graph, before this purge ever runs. Removing the keys alone
// would leave that in-memory snapshot stale for the rest of the session, so
// the store's own reset (clears both the keys and the snapshot, and notifies
// subscribers) has to run too whenever the purge actually found something.
if (purgedStaleAccount) resetOnboardingProgress();
// And the previous ORGANIZATION's, for the same reason and at the same moment:
// one account works in several, and a switch changes the working context as
// completely as a sign-in does.
purgeOrganizationScopedState(shellSession?.organizationId ?? null);

// Electron-only entry. The bridge is exposed by preload.ts before this
// runs, so a missing `window.antontron` means we're loaded in a real
// browser hitting the dev server — most likely a developer who opened
// http://localhost:5173/ during `npm run dev`. Bail with a friendly
// pointer instead of silently falling through to the host-abstraction
// web fallbacks (which would render the SPA against Electron's FastAPI
// sidecar and look indistinguishable from the real web build).
if (typeof window !== 'undefined' && !window.antontron) {
  document.body.innerHTML = `
    <div style="
      font-family: 'Inter', system-ui, sans-serif;
      max-width: 560px;
      margin: 15vh auto;
      padding: 32px;
      color: #f3f5f7;
      background: #1a1a24;
      border: 1px solid #2a2a3a;
      border-radius: 12px;
      line-height: 1.55;
    ">
      <h1 style="margin: 0 0 12px; font-size: 22px; font-weight: 600;">
        This is the Electron entry
      </h1>
      <p style="margin: 0 0 16px; color: #b8b8c8;">
        You're loading <code>index.html</code> in a browser, but this entry
        depends on the Electron preload bridge. Use one of:
      </p>
      <ul style="margin: 0; padding-left: 20px; color: #b8b8c8;">
        <li><code style="color:#7aa7ff;">npm run dev</code> &mdash; launches Electron itself.</li>
        <li><code style="color:#7aa7ff;">npm run dev:web</code> &mdash; opens the browser SPA at <a style="color:#7aa7ff;" href="/index-web.html">/index-web.html</a>.</li>
      </ul>
    </div>`;
} else {
  // Apply the persisted theme + skin on first paint (before React
  // mounts) so onboarding doesn't flash the wrong palette.
  (() => {
    let theme: 'light' | 'dark' = 'dark';
    try {
      const saved = window.localStorage.getItem('anton.theme');
      if (saved === 'light' || saved === 'dark') theme = saved;
    } catch {}
    document.body.dataset.theme = theme;
    document.body.dataset.skin = loadSkin();
    document.body.classList.add(theme === 'light' ? 'gf-theme-light' : 'gf-theme-dark');
  })();

  // globals.css gives every scroll area the thin bar of .scroll-clean.
  if (!isMac()) document.documentElement.dataset.thinScrollbars = '';

  allowPreviewListenerInThisWindow();

  // Load the user's language before the first paint, so a Spanish or
  // Portuguese user never sees an English flash. Bounded and never rejects.
  void whenI18nReady().then(() => {
    createRoot(document.getElementById('root')!).render(
      <StrictMode>
        <App />
      </StrictMode>
    );
  });
}
