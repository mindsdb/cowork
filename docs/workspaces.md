# Workspaces, organizations and sharing

## The MindsHub workspace selector

A bordered control at the bottom of the sidebar, docked with the account row, names the MindsHub workspace you are working in and opens a menu listing every workspace you can use with a check on the active one. A **MindsHub Workspace** is an org-internal container that owns MindsHub resources (API keys, artifacts, model entitlements) and lives in MindsHub. It is not the working folder this app also calls a workspace, which is why the stored key and the code are named `hubWorkspace` throughout. There is no create entry: workspaces are created in the console, and the last row deep-links there.

**One workspace draws nothing.** Everyone starts in `Default` on their own, and
a switch offering only the place you are already in asks a first-time reader to
work out what a workspace is for no benefit. The control appears once the
organization has a second one, which is the first moment "which workspace am I
in" has more than one answer. The count is taken on the rows the sidecar offers,
which already exclude archived workspaces except the one you are currently in.
So a live workspace beside an archived one counts as one and draws nothing, and
a live workspace beside the archived one you are in counts as two and does draw.
The second case is deliberate: the control is the only way out of a workspace
that was archived under you.

**It sits at the bottom rather than the top of the rail.** A workspace is a
container inside the organization, not what a reader starts a task from, and the
top of the rail is where the first task begins. It is not a group inside the
account menu either, which is where it shipped first. Two things were wrong with
that: the current workspace was invisible until you opened the menu, which is
the opposite of what a scope indicator is for, and the account menu is where the
organization selector lands, so two levels of one hierarchy would have nested
inside a menu about identity.

| State | Control |
|-------|---------|
| The gate is off | absent |
| The read has not come back yet | absent |
| MindsHub could not be reached | absent |
| Gate on and reachable, but the org has no workspace | absent |
| One workspace, with nowhere to move to | absent |
| One live workspace and an archived one you are not in | absent |
| One live workspace and the archived one you are in | shown, so you can leave it |
| Two or more, gate on | shown |

A read that has not settled is retried three times over about forty seconds and then left alone. The renderer can mount before the sidecar is listening, so one attempt per session made an ordinary cold-start blip hide the control until the app was relaunched. Two shapes count as unsettled: a thrown transport error or 5xx, and a 200 that says the gate is on but MindsHub could not be reached, which is how the sidecar reports a failed hop to MindsHub in band. A 404 is not retried, because a sidecar without the route will not grow one, and neither is a gate-off answer, because it is definite.

After a successful desktop organization switch, `useMindsOrgs` notifies
`useHubWorkspaces` to discard the old listing and read the new organization.
Late reads and workspace switches from the old organization cannot replace it.
If leaving an archived workspace hides the focused selector, focus moves to the
sidebar's Settings button. Focus already moved elsewhere stays there.

**The switch is a server-side Statsig gate, not a build flag.** MindsHub declares `authorization_ui` in its own `configs/statsig_gates.json`, evaluates it with its server SDK, and reports the verdict; cowork-server reads it and passes it on. So one gate governs the console and this app, and turning the surface off does not need an installer. That matters here specifically: `src/main/**` reaches users only through a new installer, so a `CODING_MODE_OPTIONS_ENABLED`-style preload flag could not be switched off in an incident. `COWORK_HUB_WORKSPACES_FORCE_ON=true` on the sidecar is an ON-only development override for walking the surface where no rule targets you.

**Picking a workspace changes what this app shows, not what a turn is billed to.**
Attribution rides the credential a turn presents, and neither credential carries a
workspace today.

## Which organization the session uses

The access token's `activate_organization` claim decides whose credits a turn
spends. On web it also partitions tasks, settings, and storage; desktop's local
database is not organization-filtered. The current server auth path resolves
that identity for each request. A turn already in flight keeps the scope it
started with; later requests use the refreshed credential's organization.

Packaged desktop sign-in still runs through the Electron bridge and main
process. Main owns the Keycloak session and hands its access token to the
sidecar at `/api/v1/runtime-credential/minds`. Its selection rules live in
[src/shared/minds-orgs.ts](../src/shared/minds-orgs.ts), and the Keycloak calls live
in [src/main/minds-auth.ts](../src/main/minds-auth.ts).

Three things decide it, in order:

1. **A pick the person made** — stored in `state.json` under
   `preferences.mindsOrganization`, keyed by the Keycloak subject so one
   machine signed into a second account does not inherit the first's choice.
   Only a pick is ever written: the onboarding picker and the account menu.
   Where a sign-in happens to land is not recorded, because the key is a single
   slot and an automatic write to it would replace whatever a person chose —
   possibly another account's, which no guard keyed on the stored value can
   even see.
2. **Company organizations rank ahead of the personal one**, which Keycloak
   names `personal_<userId>`. Within each group the order Keycloak returned is
   kept, so "the first company organization" means the same thing on every
   sign-in.
3. **The claim the token already carried**, which used to be the whole answer.
   That is how turns ended up billed wherever a console tab happened to be
   pointing.

`ensureActiveOrg` switches only when the answer differs from the claim, so an
account with one organization makes no extra round-trip.

Changing it later happens in the account menu's Organization group
(`components/UserMenu.jsx`, hook `hooks/useMindsOrgs.js`). It lives there
because an organization is who pays. A MindsHub workspace is a container inside
one, which is why its picker is its own control lower down the rail rather than
a group in this menu.

Desktop lists and switches through `mindshub:list-orgs` and
`mindshub:switch-org`. Main switches the Keycloak session, refreshes its token,
and hands that token to the sidecar before it reports success. A later failure
switches back, and main stores the preference only after the hand-over succeeds.

Web lists and switches directly against Keycloak through `public-client`;
cowork-server has no organization-switch write proxy. The selector has no
product or authorization feature flag, but it stays hidden until the
same-origin server reports organization-boundary protocol v1 as both enforced
and enabled. That compatibility handshake lets the transition-aware client
deploy before old browser bundles are rejected and the picker is exposed. The
menu shows switch rows only when the listing contains multiple organizations.
Names also come from the listing, including the generated label for a personal
organization; the token claim supplies only its id. An unsuccessful read times
out after ten seconds, keeps the rows hidden, and retries after 2, 8, and 30
seconds.

After Keycloak accepts the web switch `PUT`, Cowork forces
`keycloak.updateToken(-1)`. A confirmed switch, or any result where the `PUT`
may have committed, clears the settings and composer-draft caches and hard
reloads every open same-origin Cowork document. On canonical web, settings and
drafts are namespaced by the initial token's subject and organization as well
as the durable transition epoch. That keeps a close, external Keycloak switch,
and reopen from hydrating the former organization's data; the epoch also means
a late old-document write cannot overwrite or delete the current value. A
switch request that does not settle within ten seconds is treated as possibly
committed. Known refusal statuses 400, 401, 403, and 404 leave the current page
and organization in place.

Web Locks serializes switch attempts across tabs, and a local-storage marker
blocks ordinary token reads from the moment the `PUT` starts until refusal or
reload. Each document remembers the epoch in which its JavaScript heap started
and rechecks it after bfcache restore. A browser without exclusive Web Locks or
writable same-origin storage refuses before sending the `PUT`.

Mandatory reloads are budgeted. A tab that reloads three times inside ten
seconds did no work in between, which is a loop rather than a person changing
organization, so the fourth reload does not happen. That tab has already
cleared its tenant caches and it goes on refusing access tokens, so it fails
closed and visibly instead of reloading forever.

Every authenticated browser API request also carries `X-Cowork-Expected-Organization-Id`, pinned to the organization in which that document started. In MindsHub mode, cowork-server always enforces this boundary for browser JWT requests. A missing header from a pre-protocol bundle receives HTTP 426; a malformed header or one that differs from the gateway-resolved organization receives HTTP 409. Both responses require a reload. This closes the gap between the token check and actual request dispatch, and it also catches a Keycloak session change made from another origin. The client clears tenant state and reloads before consuming such a response.

Canonical-web attachment and project-file bytes use that same authenticated fetch path, then render, open, or download from a checked Blob URL; a native resource navigation cannot attach the expected-organization header. Project HTML preview URLs are the exception: the server mints a short-lived preview token bound to the requesting tenant scope, so a token requested in one organization returns no content after the principal changes. Private artifact `serveUrl` routes are unavailable in MindsHub mode and therefore are not part of the organization-switch protocol.

The initial four-stage rollout was superseded by
[cowork-server#524](https://github.com/mindsdb/cowork-server/pull/524), promoted
to `main` through [#489](https://github.com/mindsdb/cowork-server/pull/489) on
2026-09-13. It removed `COWORK_ORGANIZATION_BOUNDARY_MODE` and enabled the picker
in the dev, staging, and production overlays. There is no audit setting that
can reopen the boundary. The server still logs `organization boundary:` for
refused requests.

`COWORK_ORGANIZATION_SWITCH_ENABLED=false` remains the deployment control for hiding switch targets without weakening enforcement. The capability handshake still requires MindsHub mode and enforced identity before advertising switching. Verify every deployed replica and authenticated browser behavior when checking a rollout; an enabled source value alone does not prove the deployed state.

## Shared-resource permissions come from the server

Hosted Cowork never derives project, skill, project-memory, or instruction permissions from a role in the renderer. Each resource response carries its allowed actions, and a missing capability fails closed: the corresponding rename, edit, disable, or delete control stays unavailable until a fresh server response explicitly allows it. Packaged skills and the General project therefore remain immutable according to the same response contract. The packaged desktop app keeps its local-owner fallback because its files have no organization principal or server-owned capability record.

Attribution is display metadata, not authority. The UI may name the immutable
creator and current last editor, but only the capability fields decide whether a
control is enabled. Protected deletes wait for the server before removing
anything from local state; a refusal keeps the resource, selection, tasks,
drafts, and route in place. Successful protected mutations force a fresh read
generation, superseding any coalesced pre-mutation request so stale attribution
or capabilities cannot overwrite the response that just succeeded.

The server ships first. Because the hosted client fails closed on an absent
capability, a renderer that reaches hosted users before cowork-server#417 is
deployed reads every response as carrying no capabilities, and rename, delete,
edit, and disable go unavailable for everyone, creators and organization admins
included. Deploy cowork-server#417, confirm hosted responses carry
`capabilities`, and only then deploy the renderer.

A person can share their own skill with everyone, read-only, or stop sharing
it. The skill's page and its Edit form show that "Who can use it" control only
when the skill's `capabilities.canShare` is true; a change goes to
`PUT /api/v1/skills/{skill}/sharing` (the Edit form sends it after saving the
rest). Creating a skill (the Write form, Upload and the chat's skill card) asks
the same question, with Only me preselected, only when the skills list's
top-level `canShare` is true, and sends the answer as `shared`. The chat's
skill card creates a skill shared with everyone without the chat's project
scope, since a reader applies the creator's scope. Unlike the other capabilities, a missing `canShare` is false on
every build, desktop included. cowork-server grants it only where each person
keeps their own skills, so hosted Cowork, the desktop app and a deployment
whose skills everyone already shares never show it. Deploy cowork-server
first: against an older server the renderer shows no control and sends no
`shared` field.

The Connections page reads the same way. Each connection carries `managed` and
`shared`, and the page keys its Reconnect, Remove and read-only note on them; a
missing field keeps every control, and cowork-server's 403 enforces the rule
when a change is refused.

## MindsHub mode, single-tenant mode, single-user mode and MindsHub UI

Two separate switches decide what the app shows: how the cowork-server it talks to keeps tenants, and whether the web build carries MindsHub UI. Neither implies the other. The cloud build turns both on; the self-hosted VM runs single-tenant mode with MindsHub UI off.

| Name | Set where | How the app reads it | What changes |
|---|---|---|---|
| MindsHub mode | cowork-server `COWORK_TENANCY_MODE=org`: many organizations, many people | `/health`'s `org_mode`, read at boot (`host.checkConfigured`) into `src/renderer/lib/orgMode.ts` (`useOrgMode`). A web build that can't reach `/health` at boot takes itself for MindsHub mode (`App.tsx`). | Artifacts are addressed by project and id and shared through `PUT /api/v1/artifacts/workspace/{project}/{id}/access`; desktop's `/publish` routes (version history, Stop sharing, Update) are hidden; sharing inside the org can turn on (below). |
| Single-tenant mode | cowork-server `COWORK_TENANCY_MODE=local` with `COWORK_TRUST_IDENTITY_HEADERS=true`: one organization, many people, each with their own space | `org_mode` false | No sharing inside the org: an artifact is shared with people by email, and a skill offers "Who can use it" (Only me, or Everyone (read-only)) where its `capabilities.canShare`, or the skills list's `canShare` for a new skill, is true. |
| Single-user mode | cowork-server `COWORK_TENANCY_MODE=local` without trusted identity headers: the desktop app | `org_mode` false | No sharing inside the org; artifacts share by email. |
| MindsHub UI | the web build flag `VITE_PLATFORM_UI=true`, baked in by `src/renderer/vite.config.ts` and read as `PLATFORM_UI` (`src/renderer/lib/deployment.ts`). The cloud image sets it (`Dockerfile.frontend`, `.github/workflows/build-deploy.yml`). | `PLATFORM_UI` | MindsHub's model, provider and workspace controls, the organization menu and its landing (`lib/orgLanding.js`), and Public as a first share's starting choice. |

## Sharing inside the org

In MindsHub mode, when `GET /api/v1/skills/sharing-capabilities` answers `enabled: true`, skills and artifacts are shared with Only me, Everyone at ‹org›, or Specific teams and people. An artifact also takes people outside the org by email, a password, or a public link. The org's default team ("All members") is never listed: an audience that names it reads as Everyone at ‹org›.

- **Who may pick Everyone at ‹org›:** `canShareSkillsOrg` (`skills.share_org`) for a skill, `canShareArtifactsOrg` (`artifacts.share_org`) for an artifact. Without it the card is grayed with "Only admins can share with everyone in the organization" for a skill. Every built-in MindsHub role holds `artifacts.share_org`, so for an artifact only a custom role that withholds it grays the card, with "Your role can't share with everyone in the organization". MindsHub refuses an artifact save that newly sets everyone without `artifacts.share_org`, whichever client sends it. cowork-server answers that refusal with 403 `{"detail": "<the reason>", "code": "share_org_required"}` on `PUT .../access`, `POST /publish`, and `POST /publish/update`, and `PUT .../access` answers its own check of the same that way, before anything publishes. The app shows the reason once, as it is, with no "Sharing failed:" or "Update failed:" in front and no Try again, since asking again gets the same answer: under the Share panel's choices, and in a toast on the Artifacts page, whose card keeps its state (`publishRefusalMessage` in `components/artifact/publish/publishErrors.js`; the code is `SHARE_ORG_REQUIRED_CODE` in `lib/sharingContract.ts`).
- **When MindsHub couldn't be asked:** `permissionsKnown: false` means the `can…` flags say nothing, so a locked control reads "Couldn't reach MindsHub" instead of a permission lock, and the artifact Share panel and the Skills page offer Retry. `teamsKnown: false` means skills shared with the caller's teams are left out of the list; the Skills page says so, with Retry. Such an answer is never cached.
- **Always on:** a skill shared with everyone or with a team can be part of every task for everyone it reaches. The switch on a skill shared with everyone needs `canShareSkillsOrg`; on a team skill it needs edit rights (its owner, a member of one of its teams, or an admin). People named one by one always use a skill on demand.
- **Waiting on reads:** the artifact Share panel waits for the capabilities read and, in MindsHub mode, for the access route. An artifact card there doesn't say who a restricted artifact reaches: cowork-server answers its `orgAllowed`, `ownerOnly`, `allowedTeamIds`, and `allowedUserIds` as null, and `lib/sharingContract.ts`'s `readArtifactAudience` reads a null as unknown, never as an empty audience or "Only me". A failed read, or an access answer with nulls, offers Retry and saves nothing. Until the access route answers, the Share button and the panel title read "Share", never "Shared", a draft seeded from the card picks nothing and can't be saved, and the Artifacts list says "Restricted. Open Share to see who can open the link." The Skills page waits for the capabilities read too, and a failed read shows "Couldn't load the sharing settings." with Retry instead of the list.
- **The people directory:** `GET /api/v1/hub/people/` lists the org's members, the caller left out, up to MindsHub's cap; `truncated: true` says there are more. `?ids=` names stored people and `?emails=` finds members past the cap. Typing filters the loaded list and asks nothing. An address the list has is that person. One a list over a minute old, or a capped one, doesn't have reads "Add …", with no claim about the org. Adding it (Enter, Tab, a comma, or a click) holds it as "Checking…" while the app reads the whole list again (`GET /hub/people/`, for a list over a minute old) or asks MindsHub about the address (`?emails=`, past a capped list's end, also once a list read again comes back capped). Then it is added as that member, added as an outside email ("Outside ‹org›"), or reported "Not added: … (not in ‹org›)" where only people in the org may be named; a check that gets no answer leaves it in the input with its reason, and Enter checks again. Only an address a list under a minute old answers for (the list is complete, or MindsHub has answered for that address) reads "Invite … (outside ‹org›)" or "Only people in ‹org›" while it is typed. Addresses are checked with `lib/emailAddress.js`, the rule MindsHub's lookup applies; one cowork-server still refuses (400 `invalid_email`) is reported as not an email, and the rest of its batch is asked again. A stored id cowork-server refuses as no UUID (400 `invalid_id`) reads as an Unknown person and is never asked about again; the rest of its batch is asked again.
- **When MindsHub says no:** a people or teams read that MindsHub refused (403 or 400 `mindshub_refused`) or throttled (429 `mindshub_throttled`) says so in its own words, never as an outage. A refusal reads "MindsHub refused to list your organization's people" (the directory), "MindsHub refused to name some people." (stored people) or "MindsHub refused to list your teams.", with no Retry, since asking again gets the same answer; the next open asks again. A throttle reads "MindsHub is limiting requests. Try again in a minute.", with Retry where the field has one, and nothing asks again on a timer. An outage keeps its "Couldn't load …" line, and Retry where the field has one. `lib/sharingContract.ts`'s `readMindsHubFailure` reads the code, and `lib/orgSharing.js`'s `mindsHubFailureText` picks the line.
- **The organization's name:** "Everyone at ‹org›" reads the organization's name from the same two places as the account menu (`useSharingOrgName`, `sharingOrgName` in `lib/orgSharing.js`). The app's own organization list (`useMindsOrgs`' active organization) gives its display name. The browser reads that list only where `GET /api/v1/capabilities/organization-switch` answers enabled (`COWORK_ORGANIZATION_SWITCH_ENABLED`). Without the list, the access token's `activate_organization` claim gives the organization's Keycloak name, which can differ from its display name: it can be a slug, and for an organization MindsHub's staff created it is an id, `staff-org-<uuid>`. With no name known, it reads "Everyone in the organization": MindsHub UI off, the token not read yet, a personal organization (one named `personal_<the viewer's id>`), or a claim that names the organization only by an id: `staff-org-<uuid>`, or `personal_<uuid>` for someone else's personal organization. So where switching is off, the label of such an organization stays generic.

Which file owns what, under `src/renderer/cowork/`:

| File | Owns |
|---|---|
| `lib/sharingContract.ts` | The wire field names, one reader per answer field and one builder per request body, `LOAD_STATUS`, the bounds the app mirrors, and the refusal and lookup codes |
| `lib/orgSharing.js` | What the capabilities allow (`isOrgSharingOn`, `orgShareLockReason`, `skillAlwaysOnLock`), the audience choices and their copy (`AUDIENCE_CHOICE`, "Only me", "Specific teams and people"), the default team, and the Share or Shared state |
| `hooks/useOrgSharing.js` | The reads, once per organization: `useSharingCapabilities`, `useMindsHubTeams`, `useKnownPeople`, `useOrgDirectory`, and the organization's name (`useSharingOrgName`) |
| `api.js` | `fetchSkillSharingCapabilities`, `setSkillAccess`, `fetchMindsHubTeams`, `fetchMindsHubDirectory`, `fetchMindsHubPeopleByIds`, `fetchMindsHubPeopleByEmails` |
| `components/AudiencePanel.jsx`, `AudienceOption.jsx` | The cards both panels use (`onlyMeOption`, `everyoneOption`, `specificOption`) |
| `components/RecipientField.jsx`, `hooks/useRecipientTokens.js` | The teams, people and emails picker, and how a typed or pasted address resolves |
| `components/RecipientRows.jsx` | The read-only rows of who something is shared with |
| `components/LoadStatus.tsx` | Loading, a failed read, and the Retry notices |
| `components/SkillAudienceFields.jsx`, `SkillShareMenu.jsx`, `SkillModal.jsx`, `SkillDetail.jsx`, `views/SkillsView.jsx`, `views/useSkillSharing.js` | Skills |
| `components/artifact/publish/AccessChooser.jsx`, `PublishMenu.jsx`, `useArtifactShareState.js`, `usePublish.js`, `publishErrors.js`, `components/artifacts/ArtifactStatus.jsx` | Artifacts |

## Sharing wire names

Requests take snake_case and answers come back camelCase only; `lib/sharingContract.ts` reads no other spelling.

| Request field | Answer field | Means |
|---|---|---|
| `org_allowed` | `orgAllowed` | Everyone at ‹org› |
| `allowed_team_ids` | `allowedTeamIds` | Teams, by MindsHub team id |
| `allowed_user_ids` | `allowedUserIds` | People in the org, by MindsHub user id |
| `allowed_emails` (MindsHub mode), `emails` (desktop `POST /publish`) | `accessEmails` | People outside the org, artifacts only |
| `owner_only` | `ownerOnly` | Only me, artifacts only |
| `always_on` | `alwaysOn` | Part of every task, skills only |
| `notify: { user_ids, emails }` | none | The individuals a save adds whom MindsHub emails |

`GET /api/v1/skills/sharing-capabilities` answers `enabled`, `canShareSkillsOrg`, `canWriteSkillsOrg`, `canShareArtifactsOrg`, `permissionsKnown` and `teamsKnown`. It names no organization.

| Sharing limit | Value | Mirrors |
|---|---|---|
| `MAX_IDS_PER_LOOKUP`: ids per `GET /hub/people/?ids=` batch | 50 | MindsHub's `MAX_IDS_PER_LOOKUP` |
| `MAX_EMAILS_PER_LOOKUP`: addresses per `GET /hub/people/?emails=` batch | 50 | MindsHub's `MAX_EMAILS_PER_LOOKUP` |

The per-rule caps (`MAX_TEAMS_PER_RULE` and `MAX_PEOPLE_PER_RULE`, 100 teams and 100 people a rule names, and `MAX_NOTIFY_EMAILS`, 100 outside addresses a save may notify) belong to cowork-server and MindsHub. The app doesn't check them before a save; a save past one shows the server's refusal.

## Shared projects

On deployments with selective project sharing, a recipient sees shared projects in Projects with a read-only file view. Files are addressed by project UUID, so an owned project with the same name stays separate. Received projects show the last eight characters of that UUID on their cards and file views, with the full project ID in a tooltip, to distinguish equal names without revealing owner identities. Shared projects are excluded from task, schedule and move pickers, and send handlers reject them. HTML is shown as text; downloads use authenticated requests. The view rechecks access on focus and every 15 seconds, clearing its contents if access is revoked or a recheck gets no answer within 10 seconds. The server enforces these restrictions and must support `/shared-projects/{id}/files`; older deployments keep their existing project behavior.
