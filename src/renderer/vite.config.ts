import { createLogger, defineConfig, loadEnv } from 'vite';
import react, { reactCompilerPreset } from '@vitejs/plugin-react';
import babel from '@rolldown/plugin-babel';
import path from 'path';
import { readFileSync, existsSync } from 'fs';
import { execSync } from 'child_process';
import { isSpaNavigation } from './web-spa-fallback';
import { devApiProxyHook } from './dev-api-proxy';
import { platformUiEnabled } from '../shared/ui-capabilities';
import { devServerPort } from '../shared/server-port';
import { withDeploymentBrand } from '../shared/deployment-brand';
import { withDraftLinkFrameSources } from '../shared/draft-link-origins';
import { orgBrandImageOrigins, withOrgBrandImageSources } from '../shared/org-brand-image-origins';
import { galleryImageOrigins, withGalleryImageSources } from '../shared/gallery-image-origins';
import { withLibraryMermaidHash } from './cowork/factory/library/mermaid/windowPolicy';

const pkg = JSON.parse(readFileSync(path.resolve(__dirname, '../../package.json'), 'utf-8'));

// App display version resolution (baked into __APP_VERSION__ at build time):
//
//   1. VITE_APP_VERSION env var — set by CI for prod builds. prod-build-deploy.yml
//      creates a CalVer tag (e.g. v2.26.7.1.1) and passes it to build-installers.yml
//      as app_version, which lands here via the build step's env.
//      Result: clean version like "2.26.7.1.1".
//
//   2. git describe --tags — used by staging and dev builds (no explicit
//      version passed). Requires fetch-depth: 0 in CI so tags are available.
//      On a tagged commit: clean version. On an untagged commit (typical for
//      staging): includes distance and short SHA, e.g. "2.26.6.30.1-3-g1a2b3c4".
//
//   3. package.json — last resort when git tags aren't available (e.g. Docker
//      builds or repos without tags). Currently "2.0.7" (stale, not maintained).
const explicitAppVersion = (process.env.VITE_APP_VERSION || '').trim();
let appVersion = explicitAppVersion.replace(/^v/, '') || pkg.version;
if (!explicitAppVersion) {
  try {
    appVersion = execSync('git describe --tags --match "v[0-9]*"', { cwd: __dirname, encoding: 'utf-8' }).trim().replace(/^v/, '');
  } catch { /* no tags or not a git repo — falls back to package.json */ }
}

// Bake the git commit hash into the bundle so it's available at runtime
// for diagnostics. Falls back gracefully outside a git repo.
let gitHash = '';
try {
  gitHash = execSync('git rev-parse --short HEAD', { cwd: __dirname, encoding: 'utf-8' }).trim();
} catch { /* not a git repo or git not available */ }

// Two build targets share this config:
//   - electron (default): outputs to dist/renderer/, entry index.html → main.tsx,
//     packaged by electron-builder.
//   - web (BUILD_TARGET=web): outputs to dist/renderer-web/, entry index-web.html
//     → web-main.tsx, served by the FastAPI host when ANTON_SERVE_SPA=1.
const IS_WEB = process.env.BUILD_TARGET === 'web';
const WEB_ENTRY = 'index-web.html';

const SERVER_PORT = devServerPort(process.env);
const VITE_PORT = Number(process.env.VITE_RENDERER_PORT || 5173);

/* Under `npm run dev:web` only, the /api proxy adds the server's bearer token
   and window proof to requests from Vite's own pages. dev-web hands them to
   this config as a plugin's `api`, never in an environment variable, so
   neither value reaches the client bundle (dev-api-proxy.ts). */
const devApiProxy = devApiProxyHook(VITE_PORT);

// `npm run dev` boots vite before Electron spawns the sidecar, so downgrade the expected startup ECONNREFUSED proxy noise to a calm line.
const logger = createLogger();
const logError = logger.error;
logger.error = (msg, options) => {
  const err = options?.error as NodeJS.ErrnoException | undefined;
  if (err?.code === 'ECONNREFUSED' && msg.includes('http proxy error')) {
    logger.info(`/api proxy: cowork-server not listening on :${SERVER_PORT} yet`, { timestamp: true });
    return;
  }
  logError(msg, options);
};

// History-API fallback for the web dev server: rewrite client-side navigations
// to the web entry so `/`, `/c/:id`, `/projects`, `/connect`, … all boot the
// SPA. The rewrite decision lives in `isSpaNavigation` (web-spa-fallback.ts) so
// it's unit-tested; see there for the `Accept: text/html` rationale and why we
// don't treat a dotted last segment as a file (ENG-1233).
const webSpaFallback = {
  name: 'cowork-web-spa-fallback',
  configureServer(server: any) {
    server.middlewares.use((req: any, _res: any, next: any) => {
      if (isSpaNavigation(req)) req.url = `/${WEB_ENTRY}`;
      next();
    });
  },
};

// A build-time change to the web entry's page. Only that page has the anchors
// these transforms look for; the dev server also serves other pages. 'post'
// runs the transform on the page as shipped.
function webEntryTransform(name: string, transform: (html: string) => string) {
  return {
    name,
    transformIndexHtml: {
      order: 'post' as const,
      handler: (html: string, ctx: { filename: string }) =>
        path.basename(ctx.filename) === WEB_ENTRY ? transform(html) : html,
    },
  };
}

// Every web build loads a deployment brand at run time
// (shared/deployment-brand.ts), with the platform UI on or off. The tags go in
// at build time, so desktop pages stay byte-identical and never request the
// brand.
const deploymentBrand = webEntryTransform('cowork-deployment-brand', withDeploymentBrand);

// A web build with the platform UI on is the hosted build, whose preview frame
// loads signed draft links and published full-stack apps, so its page's CSP
// must let a frame load the artifact domain (shared/draft-link-origins.ts).
// It goes in at build time: one hosted build serves every environment, and the
// self-hosted and white-label pages built from the same template must not name
// it. The hosted build runs the
// brand transform too. The brand transform adds tags around the title and
// icons and before </head>; this one rewrites only the CSP meta tag. Neither
// adds anything the other checks for, so either order gives the same page
// (shared/deployment-brand.test.ts).
const draftLinkFrameSources = webEntryTransform('cowork-draft-link-frame-sources', withDraftLinkFrameSources);

// The hosted build also shows an org's logo and icon, served by
// auth, so its page's img-src names the auth hosts
// (shared/org-brand-image-origins.ts). Same reasoning as the draft hosts:
// build time, hosted only. It rewrites only img-src, which neither transform
// above touches.
// Per environment: VITE_BRAND_ENV is the image's build-environment.
function brandEnvFor(mode: string) {
  return process.env.VITE_BRAND_ENV
    || loadEnv(mode, path.resolve(__dirname, '../..'), 'VITE_').VITE_BRAND_ENV;
}

function orgBrandImageSourcesFor(mode: string) {
  const origins = orgBrandImageOrigins(brandEnvFor(mode));
  return webEntryTransform('cowork-org-brand-image-sources', (html) => withOrgBrandImageSources(html, origins));
}

// The Use Case Gallery shows the console's example pictures, so the hosted
// page's img-src also names this environment's console (images only; the
// gallery frames none of its pages). Same build-time, hosted-only reasoning.
function galleryImageSourcesFor(mode: string) {
  const origins = galleryImageOrigins(brandEnvFor(mode));
  return webEntryTransform('cowork-gallery-image-sources', (html) => withGalleryImageSources(html, origins));
}

// The build's platform switch: on for desktop, and for web only when
// VITE_PLATFORM_UI is exactly "true" (shared/ui-capabilities.ts).
function platformUiFor(mode: string): boolean {
  return platformUiEnabled(
    process.env.BUILD_TARGET,
    loadEnv(mode, path.resolve(__dirname, '../..'), 'VITE_').VITE_PLATFORM_UI,
  );
}

const desktopDevApiHost = process.env.MINDS_API_HOST?.trim();

export default defineConfig(({ mode, command }) => ({
  plugins: [
    // React Compiler (React 19) — auto-memoizes components and handlers at
    // build time, cutting cascade re-renders (e.g. one Sidebar state change
    // re-rendered 68 components before, 12 after). Components it can't
    // prove safe are skipped, so it degrades gracefully.
    // plugin-react v6 (oxc) dropped the `babel` option; the compiler now
    // rides @rolldown/plugin-babel with the exported preset.
    react(),
    babel({ presets: [reactCompilerPreset()] }),
    ...(!IS_WEB ? [{ name: 'library-mermaid-window-policy', transformIndexHtml: withLibraryMermaidHash }] : []),
    ...(IS_WEB ? [webSpaFallback, deploymentBrand] : []),
    ...(IS_WEB && platformUiFor(mode) ? [draftLinkFrameSources, orgBrandImageSourcesFor(mode), galleryImageSourcesFor(mode)] : []),
    devApiProxy.plugin,
  ],
  customLogger: logger,
  define: {
    // In `npm run dev`, Vite and Electron main start separately in the same shell.
    // Show the renderer the API origin main selects for its sidecar.
    ...(command === 'serve' && !IS_WEB && desktopDevApiHost
      ? { 'import.meta.env.VITE_MINDS_API_URL': JSON.stringify(new URL(desktopDevApiHost).origin) }
      : {}),
    __PLATFORM_UI__: JSON.stringify(platformUiFor(mode)),
    __WEB_BUILD__: JSON.stringify(IS_WEB),
    __APP_VERSION__: JSON.stringify(appVersion),
    __GIT_HASH__: JSON.stringify(gitHash),
    __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
  },
  root: __dirname,
  envDir: path.resolve(__dirname, '../..'),
  // Electron loads over file:// so it needs a relative base; the web SPA is
  // served over http and now has deep client-side routes (`/c/:id`), where a
  // relative base would resolve assets against the route path and 404. Absolute
  // root is the correct SPA base (ENG-1233).
  base: IS_WEB ? '/' : './',
  build: {
    outDir: path.resolve(
      __dirname,
      IS_WEB ? '../../dist/renderer-web' : '../../dist/renderer',
    ),
    emptyOutDir: true,
    // The desktop build has three pages: the app (index.html), the "Talk to
    // your Mac" widget (computer-widget.html), which main opens in a window
    // of its own beside the app's, and a floating widget from the voice call
    // (artifact-widget.html, ENG-5836).
    rollupOptions: IS_WEB
      ? { input: path.resolve(__dirname, WEB_ENTRY) }
      : { input: { index: path.resolve(__dirname, 'index.html'), 'computer-widget': path.resolve(__dirname, 'computer-widget.html'), 'artifact-widget': path.resolve(__dirname, 'artifact-widget.html') } },
  },
  server: {
    port: VITE_PORT,
    strictPort: true,
    proxy: {
      // changeOrigin: true is what Vite gives the plain string form.
      '/api': {
        target: `http://127.0.0.1:${SERVER_PORT}`,
        changeOrigin: true,
        // The realtime WebSocket. The ticket in the query string authorizes it;
        // any credentials on the upgrade are not needed.
        ws: true,
        /* cowork-server answers a path without its trailing slash, such as
           POST /api/v1/responses, with a 307 to an absolute URL on its own
           port. Rewritten back to Vite's host, the browser follows it through
           this proxy, which adds the bearer and the proof, instead of going
           straight to the server without them. */
        autoRewrite: true,
        configure: devApiProxy.configure,
      },
    },
  },
  resolve: {
    alias: {
      '@shared': path.resolve(__dirname, '../shared'),
    },
  },
}));
