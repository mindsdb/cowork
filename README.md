# MindsHub Cowork frontend

[![Ask DeepWiki](https://deepwiki.com/badge.svg)](https://deepwiki.com/mindsdb/cowork)

MindsHub Cowork is MindsDB’s AI coworker for desktop and web. This repository contains the Electron shell and the React app that runs in both clients. The [FastAPI backend](https://github.com/mindsdb/cowork-server) manages projects, conversations and agent tasks. The two repositories release independently.

[Download the desktop app](https://downloads.mindshub.ai) for macOS, Windows or Linux. On first launch, the desktop app installs and starts its own local backend.

## Run locally

Install Git, Node.js 22 (the version used in CI), npm, and [uv](https://docs.astral.sh/uv/). Both development modes run the backend from source.

Clone the two repositories side by side. If you already have both, start in the frontend directory and skip to the install step.

```sh
git clone https://github.com/mindsdb/cowork-server.git
git clone https://github.com/mindsdb/cowork.git
cd cowork
```

If the backend lives elsewhere, set `COWORK_SERVER_DIR` to its absolute path. The Minds monorepo layout also supports `../backend/core_api`.

Install the frontend dependencies and fetch the Electron binary.

```sh
npm install
npx install-electron --no
```

Choose one development mode. Both start the local API on port 26866 and Vite on port 5173.

| Target | Command | What opens |
| --- | --- | --- |
| Desktop | `npm run dev` | Electron with hot reload |
| Web | `npm run dev:web` | [localhost:5173](http://localhost:5173/) in your browser |

Web development hides provider and model controls by default. To enable them, run `VITE_PLATFORM_UI=true npm run dev:web`. See the [web guide](docs/web.md) for proxy behavior and authentication limits.

For optional settings, copy [`.env.example`](.env.example) to `.env`. If startup fails, see [Troubleshooting](docs/troubleshooting.md).

## Common commands

Run these from the frontend directory.

| Command | Purpose |
| --- | --- |
| `npm run lint` | Check code and accessibility rules |
| `npm run typecheck` | Check TypeScript across the app and tests |
| `npm test` | Run the unit tests |
| `npm run build` | Build the Electron main process and renderer |
| `npm start` | Launch the local desktop build after building |
| `npm run build:web` | Build the production web bundle |

## Documentation

### Development

- [Local development](docs/development.md) covers debugging, accessibility checks, packaged app testing and environment variables.
- [Architecture](docs/architecture.md) describes the source tree, tech stack and local API authentication.
- [IPC reference](docs/ipc.md) lists the messages exchanged by the Electron renderer and main process.
- [Web build](docs/web.md) covers the development proxy, deployment branding and platform differences.
- [Internationalization](docs/i18n/README.md) explains how to work with translations.

### Product behavior

- [Minds integration and credentials](docs/mindshub.md)
- [Workspaces, organizations, permissions and sharing](docs/workspaces.md)
- [Model availability, usage limits and provider settings](docs/models.md)
- [Code mode tasks, figure sources, the shared browser and live apps](docs/features.md)

### Deployment and support

- [Environments, build channels and server dependencies](docs/environments.md)
- [Desktop builds and releases](docs/desktop-releases.md) · [Linux packages](docs/linux-deb-package.md) · [macOS signing](docs/macos-dmg-sign-notarize.md)
- [CI/CD, test runners and installer distribution](docs/ci.md)
- [Over-the-air updates](docs/ota.md) · [Update behavior](docs/update-behavior.md)
- [Troubleshooting](docs/troubleshooting.md) · [Structured logging](docs/structured-logging.md) · [Diagnostics payload](docs/diagnostics-payload.md)
