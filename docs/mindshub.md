# MindsHub credentials

Desktop keeps connection settings such as the selected mind and datasource in the app's configuration. Keep the credential out of `.env`, settings tables and logs.

## Credential lifecycle

1. Sign-in supplies an access token. A user-supplied key in the OS keychain takes precedence. The [token store](../src/main/token-store.ts) manages the separate refresh token.
2. After [verifying the sidecar](architecture.md#loopback-authentication), main sends the credential to `PUT /api/v1/runtime-credential/minds`. The sidecar holds it in memory. Every successful start, including a rollback, needs a fresh [handoff](../src/main/minds-credential.ts) before callers check readiness.
3. Sign-in and token refresh also update a running sidecar. After wake, pending turns may wait for refresh. Keep Stop available while the [resume gate](../src/main/minds-resume-gate.ts) waits.
4. Sign-out clears credentials and restarts the sidecar to discard provider objects. The next sign-in waits for that restart.

If a signed-in user sees a provider prompt after an update, check the handoff and `config_ready` before asking them to replace a key. A standalone server has no desktop handoff. Configure its own `ANTON_MINDS_API_KEY` if needed.

## Routing and validation

The renderer uses cowork-server's hub routes. Desktop reserves `Authorization` for its loopback bearer token. Usage and workspace requests carry the hub credential in `X-MindsHub-Authorization`. Team and people lookups rely on the gateway principal.

Desktop validates provider keys in main. Web uses `POST /api/v1/settings/validate-provider`. Keep both validators consistent. A paid model probe can reject a valid key when the balance is empty, so use the free MindsHub probe for credential checks.
