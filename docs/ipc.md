# IPC reference

All channels defined in `src/shared/ipc-channels.ts`:

| Channel                                             | Direction | Purpose                                   |
| --------------------------------------------------- | --------- | ----------------------------------------- |
| `install:check`                                     | invoke    | Check if cowork-server is installed       |
| `install:start`                                     | invoke    | Run the installer                         |
| `install:log/progress/done/error`                   | send      | Installer status events                   |
| `install:cancel`                                    | invoke    | Cancel an in-progress install             |
| `install:cancelled`                                 | send      | Confirms install was cancelled            |
| `settings:read/save/check-configured/validate`      | invoke    | Settings & API key management             |
| `terms:accept`                                      | invoke    | Record terms acceptance                   |
| `usage-events:get/set`                              | invoke    | The "Send agent usage events" switch in desktop Settings |
| `ui:update-check`                                   | invoke    | Check for OTA UI updates                  |
| `ui:update-apply`                                   | invoke    | Download and apply a pending UI update    |
| `ui:update-status`                                  | send      | Update status events (available/reloading)|
| `server:restart`                                    | invoke    | Restart the FastAPI sidecar               |
| `server:update-status`                              | send      | Server OTA update progress (PyPI check)   |
| `server:data-store-start-fresh`                     | invoke    | After the sidecar would not open its local data store: rename the store's files aside, then start the sidecar. Answers `{ ok: true, setAside }` or `{ ok: false, reason }` |
| `server:data-store-upgrade`                         | invoke    | After the sidecar stopped on a data store with no version record: start it once so that it upgrades the store in place. Answers like `server:start` |
| `auth:get-access-token`                             | invoke    | Retrieve current access token             |
| `auth:logout`                                       | invoke    | Clear auth session                        |
| `oauth:cancel`                                      | invoke    | Cancel an in-progress PKCE OAuth flow     |
| `mindshub:login`                                    | invoke    | Start MindsHub OAuth login                |
| `mindshub:refresh`                                  | invoke    | Refresh MindsHub token                    |
| `mindshub:finalize`                                 | invoke    | Pick the organization and hand the credential to the sidecar |
| `mindshub:get-cached-token`                         | invoke    | Read cached MindsHub token                |
| `mindshub:list-orgs`                                | invoke    | Organizations this account belongs to     |
| `mindshub:switch-org`                               | invoke    | Change organization and refresh the session credential |
| `app:ready`                                         | send      | App finished initializing                 |
| `app:get-platform/ui-version/open-external`         | invoke    | Platform info, open URLs                  |
| `shell:show-item-in-folder`                         | invoke    | OS shell operations                       |
| `app:quit`                                          | invoke    | Quit the app, as its menu does            |
| `browser:ready`                                     | invoke    | The UI shows the in-app browser; main may register it with the sidecar |
| `browser:show/hide/set-bounds`                      | invoke    | Show a task's in-app browser over the pane's stage, park it while the stage is covered or under 200 px, or stop showing it; show and set-bounds answer whether it draws |
| `browser:navigate/activate-tab`                     | invoke    | The person's back, forward, reload and tab switch |
| `browser:take-over/hand-back`                       | invoke    | The person takes the browser, or hands it back with Done |
| `browser:answer-login/answer-download/clear-data`   | invoke    | Answer a site's sign-in prompt or a waiting download; Sign out of all sites |
| `browser:state`                                     | send      | A task's in-app browser changed (page, tabs, control) |
| `browser:registered`                                | send      | The local server took the in-app browser's registration, so the UI asks `/browse/status` again |

## Provider validation is answered in main, not proxied to the sidecar

`settings:validate` is handled entirely in the main process. The IPC handler is in
`src/main/app.ts` and the validators it calls (`validateMinds`,
`validateOpenAICompatible`, `validateAnthropic`) live in
`src/main/provider-validation.ts`. It never reaches the Python sidecar. The same
logic also lives in the sidecar (`cowork-server/cowork/services/providers.py`), and
that copy answers `POST /api/v1/settings/validate-provider`, which is the path the
**web** build takes because it has no main process.

So a change to how a provider is validated has to land in both places. The two
have drifted before: a fix that moved the MindsHub probe onto the free model
landed in the sidecar and left main probing a paid one, and probing a paid model
means an account with an empty wallet is told its working key is invalid.

The rule both copies follow: probe `mindshub_air`, whose usage draws the free included allowance rather than the wallet, so the result reports reachability and key validity instead of billing state. For `openai-compatible` and `anthropic` a model the caller asked for explicitly is sent as asked; `provider: 'minds'` always sends the probe model and ignores `model` on both copies.

Which copy a given build actually runs is decided by the onboarding screen, not by
the platform alone. The MindsHub card renders a pasted-key form on web and
Keycloak sign-in buttons on Electron (`OnboardingScreen.tsx`), and the pasted-key
form is the only caller that passes `provider: 'minds'`. Since `host.validateProvider`
reaches this IPC channel only under Electron, **main's `validateMinds` has no live
caller**: on desktop the MindsHub path goes through `mindshub:finalize`, which
provisions a key and probes no model. The validators a packaged build does run are
the openai-compatible and anthropic ones, from the BYOK step. Main's MindsHub probe
is kept in step with the sidecar anyway, because the drift is what caused this bug
and a future caller should not have to rediscover it.

Rollout is not symmetric between the two. On `prod` the renderer bundle
hot-updates at boot, while the Electron shell (so everything under `src/main/**`)
downloads its own update in the background (`shellAutoUpdateEnabledFor` in
`src/main/shell-auto-update-rollout.ts`, on by default for `prod` and `stable`)
and only changes on the next relaunch — so each new UI first runs on the previous
shell until the user quits. On `stable` only the shell moves: UI OTA is prod-only
(`otaUiEnabled` in `src/main/update-logic.ts`). Either way a main-process change
lands a relaunch later than a sidecar change, and how far a prod shell may fall
behind before the UI says so is the "Supported desktop window" in
[docs/update-behavior.md](update-behavior.md). See
[Shell updates](ota.md#shell-updates-auto-update--installer).
