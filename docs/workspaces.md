# Workspaces, organizations and sharing

## Which organization pays for a turn?

The credential determines billing. For a signed-in session, check the token's `activate_organization` claim. Desktop prefers the user's explicit organization choice for that Keycloak subject, then the first company organization ahead of a personal one, then the token's existing claim. Persist only explicit choices so a login cannot overwrite another account's selection.

On web, a switch can succeed even if the response times out. After a confirmed or uncertain switch, refresh the identity, invalidate settings and drafts, and reload same-origin tabs. Keep caches scoped to the subject, organization and switch epoch to prevent stale writes.

Browser requests pin `X-Cowork-Expected-Organization-Id` to the organization at page load. In org mode, a missing header produces HTTP 426 and an invalid or mismatched one produces 409. Discard tenant state and reload before consuming data. Hiding the switcher with `COWORK_ORGANIZATION_SWITCH_ENABLED=false` leaves enforcement in place.

## The MindsHub workspace selector

A workspace filters what the app shows within an organization. Changing it leaves billing unchanged. If the selector is missing, check that the account has multiple workspaces and that the server exposes the `authorization_ui` gate through `/api/v1/hub/workspaces/`. For local testing, `COWORK_HUB_WORKSPACES_FORCE_ON=true` on the sidecar can force the gate on.

## Sharing and permissions

| Server configuration | Identity model |
| --- | --- |
| `COWORK_TENANCY_MODE=org` | Multiple organizations with server-controlled sharing |
| `local` with trusted identity headers | One organization with separate users |
| `local` without trusted headers | Single user, as on desktop |

The web build flag `VITE_PLATFORM_UI` controls presentation. The server grants access. For hosted resources, read the returned capabilities and deny missing actions. An owner label or an admin role alone cannot authorize a change. Deploy server support for new capabilities before requiring them in the UI. Desktop's local-owner fallback applies only to local resources.

Received projects are read-only. Address them by UUID because names can collide. Keep them out of task, schedule and move pickers. Recheck access on focus and clear the view if authorization expires or cannot be verified.
