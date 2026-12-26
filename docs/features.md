# Tasks and the shared browser

## Recovering a Code mode task

Reopen an interrupted task and send a follow-up to continue in its saved workspace. If a portable Git task stopped before creating a workspace, **Reopen task** can offer **Start fresh copy** on a compatible worker. This starts a new checkout. Plan tasks stay local.

On Windows, worktrees require [Git for Windows](https://git-scm.com/downloads/win). After installing it, choose **Check again**. For a custom installation, add Git to PATH and restart. To use a single folder without Git, choose **Set up Local**. Unversioned folders start read-only. Enabling writes allows direct edits without Git rollback.

## Shared browser

Sign-ins can persist across tasks and organizations for the same account. Switching organizations does not sign a person out of websites. Page reads can reach the model provider.

| | Web | Desktop |
| --- | --- | --- |
| Where browsing happens | MindsDB's cloud. Viewer input, including passwords, passes through Cloudflare and the browser service | On the user's connection. Agent code running as that user can access local sign-ins |
| Isolation | Same-origin viewer URL in a sandboxed frame | Sandboxed native views with an account-specific profile, separate from the app session |
| If unavailable | Check account entitlement, organization policy and router availability | Check that the shell supports the [browser contract](../src/shared/browser-contract.ts) and the UI has signaled readiness |

### Maintaining the trust boundary

- Web viewer links are single-use. Request a fresh link on reconnect and verify the session and URL. Check messages against the frame's window because its sandbox gives it a null origin.
- For a web operation awaiting approval, confirm that the server accepted the same session and pending step before answering the chat card. A refusal leaves the question open.
- Desktop registers the [browser bridge](../src/main/browser-bridge.ts) only with the [verified sidecar](architecture.md#loopback-authentication). Keep its per-launch key out of web content. Account and organization changes close task tabs and invalidate the bridge key.
- A web sign-out timeout leaves the outcome unknown. Retry **Sign out of all sites** to confirm. Clearing saved logins leaves saved tabs intact.
