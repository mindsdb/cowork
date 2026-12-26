# Web deployment

`npm run build:web` writes the SPA to `dist/renderer-web/`. Serve this directory with a fallback to the HTML shell for client routes. Forward `/api` to cowork-server. The [Python wrapper](../scripts/spa_wrapper.py) marks shell responses with `X-Cowork-Spa-Shell: 1` so a proxy can distinguish them from assets, redirects and API responses.

## Development proxy

`npm run dev:web` starts the API and Vite together. Vite adds the local bearer token and window proof to proxied API requests based on browser headers. Another local process can forge those headers. Test approval boundaries in [Electron](architecture.md#loopback-authentication).

## Deployment brand

`VITE_PLATFORM_UI=true` selects the hosted interface at build time. With it off, the same web bundle can serve several brands. See [runtime model controls](models.md#operator-managed-web-deployments) for operator settings.

Serve these files from the app's origin. Only trusted deployment administrators should control them because the script runs with the app's privileges.

| Path | What it is |
|---|---|
| `/brand/brand.js` | A classic script that only assigns `window.COWORK_DEPLOYMENT_BRAND = { ... };` |
| `/brand/brand.css` | A stylesheet, loaded after the app's own CSS |
| `/brand/<file>` | Any image the config names |

Load the brand script synchronously before the app bundle and the stylesheet last in the page head. Keep the stock files for an unbranded deployment. Return 404 for missing brand assets so a script request cannot receive the HTML shell.

| Field | Rule | Used for |
|---|---|---|
| `productName` | 1 to 64 characters after trimming | The tab title and the places that name the product |
| `skin` | `{ "id", "label" }`: an id of lowercase letters, digits and single hyphens, up to 32 characters; a label of 1 to 32 characters | A style listed first in Settings > Appearance > Style. `brand.css` styles `body[data-skin="<id>"]` |
| `theme` | `light` or `dark` | The theme a browser starts in |
| `skinLocked` | `true` or `false` | `true` keeps every browser on the default style: the brand's `skin` when its id is not a stock style's (`normal`, `8bit` or `custom`), or Normal otherwise. Settings shows the style without a picker, and the corner and top-bar buttons switch only light and dark. A browser's saved style is kept and comes back once the lock is off. The theme stays each person's choice |
| `logoUrl`, `iconUrl`, `appleTouchIconUrl` | `/brand/<file>`, with an optional `?v=<token>` | The sidebar logo, the tab icon and the home-screen icon |

A user's saved appearance choices take precedence unless the deployment locks the skin. Removing a custom tab icon restores the deployment default.
