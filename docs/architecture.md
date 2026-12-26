# Architecture

Desktop and web share a React renderer. Both send project, conversation and task requests to [cowork-server](https://github.com/mindsdb/cowork-server) over HTTP. The host determines who owns that server and what the renderer can do.

| Boundary | Desktop | Web |
| --- | --- | --- |
| Server lifecycle | Electron main installs and starts a local Python process | A deployment runs the API. Vite starts a local API during development |
| Native operations | Preload exposes selected main-process capabilities | The web host supplies browser equivalents or omits the capability |
| Upgrades | A newer renderer can run on an older shell | The deployed client and server can roll out separately |

Use the host abstraction for platform behavior. Check capabilities before calling a new bridge method, including after a UI update. See the [IPC channel definitions](../src/shared/ipc-channels.ts) and [update compatibility rules](update-behavior.md).

## Loopback authentication

A process answering on localhost could belong to another account. Main verifies that it started the listener and that the health response proves possession of this launch's app secret before releasing credentials. A successful HTTP response alone proves neither.

[Server startup](../src/main/server-process.ts) holds renderer requests during verification. When the child exits, main drops the credentials. Preserve these boundaries when adding a route.

| Credential | Who can use it |
| --- | --- |
| Bearer token | Main and eligible renderer requests. Document preview frames, their descendants and requests without a frame are excluded |
| Window proof | Main and fetch or XHR from the main window's top frame. Navigations, downloads and subframes lack this proof |
| App secret | Main only, for protected operations such as access to MCP tokens |

The [request listener](../src/main/server-token-listener.ts) enforces renderer access. The [Vite proxy](web.md) has weaker guarantees. Use Electron to test actions that require a person's approval.

## When the port is busy

Main stops a previous sidecar only if it can verify ownership. On initial launch a packaged build can select a free port. Development needs a fixed port for Vite. See [running two checkouts](development.md#running-two-checkouts) before stopping another process.
