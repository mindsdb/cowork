# Web build

The cowork SPA also runs as a plain web app, served by the same FastAPI
backend. The renderer is shell-agnostic — there is one source tree, one
component library, and two entrypoints.

## Run dev (web)

```bash
npm run dev:web
```

Web development defaults to MindsHub UI off. In this build, Settings hides LLM Providers and Model Router, the composer hides model and reasoning-effort controls, and questions send `model: null` without a `reasoning_effort` override. The server uses its configured models and role-specific efforts. To configure providers and models in the development UI, run `VITE_PLATFORM_UI=true npm run dev:web`.

This boots both servers:

1. The cowork-server FastAPI backend on `127.0.0.1:26866` (via `uv run cowork-server` from the sibling source directory). `scripts/start-server.mjs` hands it a fresh bearer token, window proof and app secret on stdin, as desktop main does, and keeps the pipe open, so the server exits with `dev:web` (see [Loopback authentication](architecture.md#loopback-authentication)). It takes the server as ready only when its `/api/v1/health/` answer reports `app_secret_protocol: 2` and proves it holds that app secret. Any other answer means something else holds the port, or the checkout predates the launch hand-off, and `dev:web` stops with an error that says so. It also stops as soon as the server it started exits.
2. Vite dev server on `localhost:5173`, with `BUILD_TARGET=web`, in the `dev:web` process itself. `scripts/dev-web-vite.mjs` hands Vite's config the bearer token and the window proof as an argument to Vite's `createServer`, so neither value enters an environment variable or the client bundle.

The dev server opens at `http://localhost:5173/` (a small Vite
middleware rewrites `/` → `/index-web.html` so the bare URL is
canonical). API calls hit the FastAPI sidecar via Vite's
`/api` proxy, which adds the bearer token and the window proof to a request
whose `Origin` (or, without one, whose `Host` and `Referer`) is Vite's own
page, and removes a window proof from any other request
(`src/renderer/dev-api-proxy.ts`). Press `Ctrl-C` once for a clean
shutdown — vite quiesces first, then the python child.

`dev:web` gives up the window proof's protection. Vite's proxy trusts a request's `Origin`, `Host` and `Referer` headers, and only a browser sets those honestly. Any local process, including an agent's, can send `Origin: http://localhost:5173` and get both values added. Test that an agent can't answer for the person in `npm run dev` or a packaged build.

## Build a production bundle

```bash
npm run build:web
```

Outputs to `dist/renderer-web/` (separate from `dist/renderer/` which is
the Electron build). Drop this directory behind any static-file server
and point its `/api` requests at a running cowork-server process.

## Browser tab icon

Settings > Appearance lets web users upload a browser tab icon independently
of the sidebar logo. PNG, ICO, SVG, and WEBP files must be smaller than 100 KB;
a square image of at least 32 × 32 pixels works best. Changes preview immediately
and persist through the settings API. Removing the override restores the page's
original icon, including a deployment's custom branding. Desktop does not show
this control, and the browser's home-screen icon is unchanged.

## Deployment brand

A web build with MindsHub UI off (`BUILD_TARGET=web` and `VITE_PLATFORM_UI` not `true`) reads an optional brand from its own origin when the page loads. One build then serves any number of deployments, and a deployment changes its brand by serving different files, with no rebuild. Hosted web and desktop never load a brand: their HTML has no reference to it.

| Path | What it is |
|---|---|
| `/brand/brand.js` | A classic script that only assigns `window.COWORK_DEPLOYMENT_BRAND = { ... };` |
| `/brand/brand.css` | A stylesheet, loaded after the app's own CSS |
| `/brand/<file>` | Any image the config names |

The build marks the stock title, favicon comment and icon links with `<!-- cowork-deployment-brand:start -->` and `<!-- cowork-deployment-brand:end -->`. A deployment server can replace that entire region with its escaped title and literal icon links before sending the page. The markers appear only in web builds with MindsHub UI off. Without a replacement, the stock content stays.

The blocking brand script and title line follow this region, before the app's
bundle, so the first render already has the brand. The script must never be
`async` or `defer`. The stylesheet goes last in `<head>`. Cowork ships empty
stock files in `src/renderer/public/brand/`, and `scripts/spa_wrapper.py`
and the frontend image's nginx (`scripts/nginx-frontend.conf`) serve them, so
a deployment that serves nothing of its own looks stock. A hosted deployment
that serves its own brand mounts its files over the image's `/brand/` folder.
nginx sends them with `Cache-Control: no-cache` and an ETag, and answers a
missing one with a 404.

`scripts/spa_wrapper.py` marks its HTML shell responses with `X-Cowork-Spa-Shell: 1`,
including `/`, `/index-web.html` and deep client routes. Assets, API responses
and redirects have no such header. A deployment proxy can use the header to
distinguish the shell from other HTML. The build rejects missing, duplicate or
reordered title and icon anchors, and markers already present in the source.

The hosted build adds the artifact domain (`https://*.mindshub.co`), where draft links and
published full-stack apps live, to the page's CSP meta tag as well.
That tag allows same-origin scripts, inline scripts, styles and images, so the
brand's script, its title line, its stylesheet and its images load there too.
Both changes are made at build time, and either order gives the same page.

Every field is optional. A field that breaks its rule is ignored, with one
console warning, and the rest still apply. Unknown keys are ignored, so the
format only ever gains optional fields.

| Field | Rule | Used for |
|---|---|---|
| `productName` | 1 to 64 characters after trimming | The tab title and the places that name the product |
| `skin` | `{ "id", "label" }`: an id of lowercase letters, digits and single hyphens, up to 32 characters; a label of 1 to 32 characters | A style listed first in Settings > Appearance > Style. `brand.css` styles `body[data-skin="<id>"]` |
| `theme` | `light` or `dark` | The theme a browser starts in |
| `skinLocked` | `true` or `false` | `true` keeps every browser on the default style: the brand's `skin` when its id is not a stock style's (`normal`, `8bit` or `custom`), or Normal otherwise. Settings shows the style without a picker, and the corner and top-bar buttons switch only light and dark. A browser's saved style is kept and comes back once the lock is off. The theme stays each person's choice |
| `logoUrl`, `iconUrl`, `appleTouchIconUrl` | `/brand/<file>`, with an optional `?v=<token>` | The sidebar logo, the tab icon and the home-screen icon |

A person's own Settings win over the brand: a sidebar title, logo or tab icon
set there is shown instead, and clearing the tab icon brings back the brand's.
The style is the one exception while the brand sets `skinLocked: true`.
If `brand.js` doesn't load, or doesn't set an object, the page shows stock
names, styles and icons with no style lock, and logs one console error naming
the file. A server that serves the brand should send `Cache-Control: no-cache`
with an ETag, so a changed brand shows after a reload.

## Platform abstraction

The cowork tree (`src/renderer/cowork/`) **never** touches
`window.antontron` directly. All host-bridge access goes through
`src/renderer/platform/host.ts`, which exposes:

| Method | Electron | Web |
|---|---|---|
| `getPlatform()` / `isMac()` | `'darwin' \| 'win32' \| 'linux'` | `'web'` / `false` |
| `getApiOrigin()` | `http://127.0.0.1:26866` | `window.location.origin` |
| `openExternal(url)` | Electron shell.openExternal | `window.open(url, '_blank')` |
| `openPath` / `showItemInFolder` / `trashItem` | OS shell | `{ ok: false, reason: 'unsupported' }` |
| `serverInfo` / `serverStart` / `serverStop` | IPC to main | static `{running: true, …}` |
| `oauthConnect(...)` | IPC PKCE loopback flow | inline error (redirect-based OAuth not yet wired) |

Affordances that depend on Electron-only bridge calls (server pill +
power button in the sidebar, "Open in OS" / "Show in Finder" /
"Move to Trash" buttons in the artifact views, the
`ServerOfflineHelpModal`) are hidden when `host.isWeb` is true.

## Web entry layout

```
src/renderer/
  index.html              # Electron entry (loads main.tsx)
  index-web.html          # Web entry (loads web-main.tsx)
  main.tsx                # Electron entry: App.tsx → CoworkApp (with onboarding gates)
  web-main.tsx            # Web entry: cowork SPA directly (no onboarding gates)
  platform/host.ts        # Shell abstraction (the only sanctioned bridge surface)
  cowork/                 # The shared SPA — never imports window.antontron
```

`vite.config.ts` branches on `BUILD_TARGET=web`: when set, `rollupOptions.input`
points at `index-web.html` and `outDir` becomes `dist/renderer-web/`. When
unset (the Electron path), behavior is byte-identical to before.
