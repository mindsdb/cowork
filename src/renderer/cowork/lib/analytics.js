import { diagnostic } from '../../../shared/diagnostics';
// Desktop PostHog analytics: fire-and-forget event capture via the Capture API
// directly (no posthog-js dependency).
//
// Identity model (ENG-537): events fire under a stable anonymous device id
// before sign-in, then merge into the Keycloak-`sub`-keyed account on first
// login via a PostHog `$identify` alias, so the install -> signup -> paying
// funnel stays complete for users who install before authenticating. Account
// attributes (email, org, tier, is_internal) ride `$set` on every authenticated
// event so desktop-only users, who never open the web console, still carry
// joinable identity.
//
// Internal traffic (ENG-385 / ENG-672): CI/QA sessions are dropped entirely; a
// signed-in mindsdb.com email or Keycloak `staff` role is tagged is_internal so
// it can be filtered out of the funnel. Before identity resolves the flag is
// unknown and omitted, never sent as false, so anonymous traffic does not read
// as external.
//
// Every product event this module emits is registered in EVENTS below.

import { host, onMindsHubCredentialChanged } from '../../platform/host';
import { decodeJwtPayload } from './jwtClaims';
import { startCreditsFlow } from './creditsFlow';
import { subscribeOrganizationChanges } from './organizationChanges';
import { subscribeUsagePlanTier, usagePlanTier } from './usagePlanTier';
import { ANALYTICS_MERGED_SUB_KEY, isFirstVisit, firstVisitRecorded } from './accountVisit';
import { posthogKeyForBuildKind } from '../../../shared/analytics-project';
import { DESKTOP_DOWNLOAD_FROM } from './desktopOffer';
import { coworkStartSurface } from '../../lib/startSurface';

// The single register of product events, so every event and its own properties
// are visible at a glance. capture() additionally stamps surface, app_version,
// device_id, build_kind and aid (desktop, once known), and (once identity resolves)
// is_internal + a `$set` person update on all of them. `$identify` is a PostHog protocol event, not a product event,
// so it lives inline in the merge rather than here.
const EVENTS = {
  DATA_SOURCE_CONNECTED:    'data_source_connected',    // { source_type }
  ARTIFACT_BUILT:           'artifact_built',           // { artifact_type, artifact_id (cowork artifact uuid; absent from builds before it was added) }
  ARTIFACT_PUBLISHED:       'artifact_published',       // { artifact_id, visibility }
  ARTIFACT_STATS_OPENED:    'artifact_stats_opened',    // { artifact_id (cowork artifact uuid, bare hex; not the id artifact_published sends, which prefers report_id), access_mode: 'public'|'password'|'restricted'|null, has_views }
  // The sharing events below all carry { artifact_id (cowork artifact uuid,
  // as artifact_stats_opened), artifact_type, entry, report_id,
  // sso_organization_id, acting_organization_id }. report_id is the published
  // page's id: the save's answer when there is one, else the card's
  // (cowork-server's `reportId`); '' when the artifact has no live page, or its
  // server predates the card field. acting_organization_id is the organization
  // the action ran under (actingOrganizationId); sso_organization_id is the
  // signed-in session's, which on Desktop can differ.
  // `entry` is where the person acted: 'viewer'|'viewer_delete'|'list'|'list_delete'|'utilities'|'chat'|'chat_card'|'rail'|'rail_delete'|'other'.
  // 'chat_card' is the Share dialog opened by Share on the chat's artifact card,
  // and every save, copy and pull-back made in that panel; 'chat' is the card's
  // own Download.
  // Deleting a shared artifact reports a pull-back on both surfaces: on Desktop
  // after the client's own unpublish, on Web after the delete succeeds, since
  // the server's delete takes the page down or fails.
  // Audiences are categories and counts only, never an email, name or password.
  ARTIFACT_SHARE_OPENED:    'artifact_share_opened',    // { is_shared: true|false|null (null while Web still reads who has access) } — the Share dialog opened
  // Every successful save that changes who can open the artifact, while it
  // reached someone besides its owner before or after: a first share
  // (was_shared false → is_shared true), a change (true → true) or a pull-back
  // (true → false, Stop sharing included). Saving the same access again, or a
  // save that leaves it reaching only its owner, sends nothing. was_shared is
  // null when the panel didn't know the audience before the save.
  ARTIFACT_ACCESS_CHANGED:  'artifact_access_changed',  // { was_shared, is_shared, was_audience, audience: 'unpublished'|'public'|'website'|'password'|'only_me'|'organization'|'specific'|'unknown', org_wide, team_count, people_count, notified }
  ARTIFACT_ACCESS_CHANGE_FAILED: 'artifact_access_change_failed', // { reason: publishFailure's list or 'left_live', http_status: HTTP status | null (status is text project-wide in PostHog) } — never counted as a share; 'left_live' is a Stop sharing or delete whose page the server could not take down, so nobody lost access
  ARTIFACT_LINK_COPIED:     'artifact_link_copied',     // { access: the audience it was set to (artifact_access_changed's values), copied_from: 'panel'|'viewer_header' } — only when the copy succeeded
  ARTIFACT_SHARE_PANEL_SHOWN: 'artifact_share_panel_shown', // { panel: 'choose_audience'|'current_access'|'first_share' } — once per open, when the Share dialog knows which it shows
  ARTIFACT_COPY_WARNING_ANSWERED: 'artifact_copy_warning_answered', // { choice: 'choose_who'|'copy_for_myself'|'dismissed', copied_from: 'viewer_header' } — the warning before copying a link only its owner can open
  ARTIFACT_DOWNLOADED:      'artifact_downloaded',      // { kind: 'file'|'export', format? ('pdf'|'docx'|'html', exports only) } — only when the file was saved
  AGENT_SESSION_STARTED:    'agent_session_started',    // { entry_source?: 'console'|'site', example_id?, entry_placement?, entry_use_case?, entry_start?, entry_landing?, entry_campaign?, entry_content? } — only on the first task within 30 min of a console or website handoff
  COMPOSER_READY:           'composer_ready',           // { entry_source: 'console'|'site', example_id, prefilled, composer_blocked, entry_placement?, entry_use_case?, entry_start?, entry_landing?, entry_campaign?, entry_content?, entry_via?, first_visit? } — a console or website handoff reached Home; entry_via: 'link' when the website link brought the use case, 'account' when the account's sign-up entry did (a browser the link never reached); composer_blocked when the provider panel stood in for the composer
  ONBOARDING_ROW_CLICKED:   'onboarding_row_clicked',   // { step_id } — a checklist row was clicked (a finished row is inert and sends nothing)
  ONBOARDING_STEP_COMPLETED:'onboarding_step_completed',// { step_id, via: 'checklist'|'composer' } — once per step per browser
  EXAMPLE_PICKED:           'example_picked',           // { example_id, list: 'examples'|<task mode id>|'gallery' } — an example was placed in Home's composer; from the gallery, one the list marks start 'send' is then sent at once
  // The Use Case Gallery column beside Home. Its own names, apart
  // from the console Gallery's gallery_* events, so neither funnel counts the other.
  HOME_GALLERY_SHOWN:       'home_gallery_shown',       // { how: 'first_run'|'restored'|'button'|'checklist'|'mode'|'auto'|'preview', first_visit, from_link } — the column opened; first_visit = during the person's first visit (no task yet), from_link = the opening a website link made (use_case_start_picked's from_link) ('first_run': by itself on a new account's first visit; 'restored': by itself, as the person last left it, ENG-5349) (not sent when it was already open); 'preview' is a replayed first run (?gallery=first-run, never production)
  HOME_GALLERY_CLOSED:      'home_gallery_closed',      // { how: 'button'|'escape'|'started'|'own_work'|'own_task' } — it folded away; 'started' = an example was started from it, 'own_work' = Use my own file, 'own_task' = the person started a task of their own while it was open
  HOME_GALLERY_EXAMPLE_OPENED: 'home_gallery_example_opened', // { example_id, from: 'start_here'|'list'|'search'|'step'|'link' } — 'link': a website link opened the column on it, not a click
  HOME_GALLERY_EXAMPLE_STARTED: 'home_gallery_example_started', // { example_id, sends_at_once } — Try this example (start 'send': sent at once) or Start from this example (composer filled, nothing sent)
  HOME_GALLERY_USE_CASE_OPENED: 'home_gallery_use_case_opened', // { use_case, from: 'list'|'search' } — a use case picked from the list at the top of the column's first view, which opens the column on it and selects it in the box
  HOME_GALLERY_SEARCHED:    'home_gallery_searched',    // { query_length, results } — once a typed search settles; never the text
  HOME_GALLERY_UNAVAILABLE: 'home_gallery_unavailable', // { reason: 'network'|'http'|'invalid'|'empty' } — the console's list did not load
  USE_CASE_START_PICKED:    'use_case_start_picked',    // { use_case, start, from_link, where: 'gallery'|'home' } — a way to begin a use case was picked (Slides: 'make'|'improve'|'document'; Reports: 'analyze'|'automate'|'dashboard'; Email: 'prospecting'|'marketing'|'follow-ups'; both its examples, from links only); from_link = it came picked from a website link, not a click; 'home' = on Home on a phone, where the gallery is not shown
  // A finished task on Home (lib/finishedTasks, ENG-5106), a task that
  // finished since the person last had it open. The names are kept from the
  // Continue card it replaced, so its dashboards carry on. `state` is how the
  // task ended; `age_days` whole days since its last activity;
  // `conversation_id` the task, the key a turn sent after a click joins on.
  // Never the task's title or text.
  HOME_CONTINUE_SHOWN:      'home_continue_shown',      // { conversation_id, state: 'artifact'|'answer'|'question'|'stopped'|'failed', age_days } — once per task per app run
  HOME_CONTINUE_CLICKED:    'home_continue_clicked',    // { conversation_id, action: 'open', state } — opened from its row
  NEW_TASK_MESSAGE_SENT:    'new_task_message_sent',    // { start_kind: 'own_work'|'example'|'onboarding_step'|'free_text', example_id?, via: 'checklist'|'console_link'|'site_link'|'composer'|'app'|'gallery', attachments, has_link, chars, added_chars?, task_mode?, mode_line?: 'appended'|'replaced_example'|'example', example_placed?, entry_placement?, entry_use_case?, entry_start?, entry_landing?, entry_campaign?, entry_content? } — the first message of a new task; never carries its text
  FIRST_QUERY:              'first_query',              // {}  once per user (ENG-501)
  FIRST_RESPONSE:           'first_response',           // { outcome: 'success'|'error', reason } once per user (ENG-736)
  // SERIES DISCONTINUITY, read this before trending token_cap_hit. The series
  // steps from TWO blocking conditions to THREE here, and this is the first
  // change to label any of them:
  //
  //   before ENG-1537   token_limit only — a drained wallet (ENG-385)
  //   ENG-1537 onward   + included_allowance_exhausted, a spent free
  //                     allowance. Counted, but carrying no `reason`
  //   this change       + model_access_denied, the legacy per-model credit
  //                     denial (ENG-1533). All three now carry `reason`
  //
  // So the count steps up twice, both times for reasons that have nothing to do
  // with user behaviour. A trend line crossing either step is not like-for-like.
  //
  // Every event emitted BEFORE this change carries NO `reason` at all, so a
  // query filtering on `reason` silently drops all of them — no error, just a
  // shorter series. What those unlabelled events MEAN depends on which project
  // you are querying and where in it they land. BOTH projects have an
  // unlabelled mixed window; only the dates differ:
  //
  //   staging     before 2026-08-14 22:10 UTC  all `token_limit`. Safe to relabel
  //               after it                     MIXED — ENG-1537 merged to staging (#648)
  //   production  before 2026-08-17 00:03 UTC  all `token_limit`. Safe to relabel
  //               after it                     MIXED — the same gate reached main in
  //                                            the weekly release (#625)
  //
  // Those bounds are UTC on purpose. The PostHog project renders in
  // America/Los_Angeles, where both merges fall on the previous day — 14 Aug
  // 15:10 and 16 Aug 17:03. A rule written as "up to 17 Aug" would mark prod's
  // 16 Aug evening events safe to relabel when they are already mixed.
  //
  // A mixed-window event is `token_limit` OR `included_allowance_exhausted`
  // with nothing on it to say which, and the two are not separable after the
  // fact. Do NOT relabel those as `token_limit` — it overstates drained
  // wallets. Each mixed window closes where a build carrying this change
  // reaches that project; from there on every event carries `reason`.
  //
  // Those are the dates the code landed, not clean cutovers in the data: a
  // desktop install keeps emitting the shape it was built with until it
  // updates, so each boundary is smeared across the rollout. `app_version` is
  // stamped on every event and is the exact per-event discriminator when a
  // date split is too coarse to trust.
  //
  // Whoever next revises these dates: read the file at `ref=main`. The weekly
  // release squash-merges staging into main, so a branch compare reports
  // content main already has as diverged and will tell you prod is missing a
  // condition it has been emitting for weeks.
  //
  // ENG-2206, 10 Sep 2026 — `sso_organization_id` and `sso_plan_tier` ride THIS
  // event and no other. They are stamped in capture(), beside is_internal, but
  // behind an `event === EVENTS.TOKEN_CAP_HIT` guard: putting them on every
  // product event was considered there and rejected as widening the change
  // beyond the rejection boundary. Additive, so no existing query changes
  // meaning, and both are absent on pre-login events and on any event from a
  // build older than this one.
  //
  // That paragraph read "ride EVERY event this module emits" until 16 Sep 2026,
  // and was wrong from the day it was written. Corrected rather than deleted
  // because it had already been read as a spec: a post-release telemetry check
  // was briefed to watch total event volume for this change, which the code
  // could never have moved — only token_cap_hit carries the properties.
  // They are the signed-in session's org and tier. **They are not the subject a
  // limit bound to** — a user-supplied `mdb_` key overrides the session token,
  // and limits are org-scoped with per-org overrides rather than tier-scoped.
  // Segment on them; do not count organisations-per-limit with them. The `sso_`
  // prefix exists to stop the unprefixed name reading as authoritative, and
  // ENG-2206 remains open for a subject carried on the gateway denial itself.
  // ENG-4186 adds two more reasons, both from paid plans and both labelled
  // from their first event, so nothing here is unlabelled: a plan window used
  // up with an empty wallet (`window_allowance_exhausted`) and a model outside
  // the plan with an empty wallet (`model_not_in_tier`). The series steps up
  // again where a build carrying them meets an org on a plan.
  TOKEN_CAP_HIT:            'token_cap_hit',            // { reason: 'token_limit'|'included_allowance_exhausted'|'model_access_denied'|'window_allowance_exhausted'|'model_not_in_tier' } credit-block impression (ENG-385, widened ENG-1533 + ENG-1537 + ENG-4186)
  UPGRADE_CLICKED:          'upgrade_clicked',          // { placement: 'allowance_card'|'balance_card'|'window_card'|'model_card'|'model_picker'|'usage_bar'|'usage_settings'|'usage_panel'|'code_composer'|'compare'|'home'|'account_row'|'user_menu'|'unknown' (UPGRADE_PLACEMENTS in lib/startSurface.ts, or 'unknown' when the caller named none), start_surface: 'cowork_<placement>' (absent for 'unknown' or a placement outside UPGRADE_PLACEMENTS), tier: 'plus'|'pro', from_tier: 'free'|'plus' } a plan upgrade was clicked. `placement` is the card or control that offered it; `surface` stays the client type, as on every event. Opens the console billing page with the same start_surface, but is NOT also a billing_opened: the two series stay disjoint, so the funnels add up
  USAGE_PANEL_OPENED:       'usage_panel_opened',       // { mode: 'limits'|'balance'|'error', tier: 'free'|'plus'|'pro', tone: 'ok'|'warn'|'danger'|'quiet' ('quiet': the balance couldn't be checked), balance_pays: bool, reason: 'outside_plan'|'limit_spent'|'no_allowance' (absent when the allowance pays), from: 'rail'|'sidebar' } the usage gauge's panel was opened. Once per open
  USAGE_PANEL_ACTION:       'usage_panel_action',       // { action: 'manage_usage'|'upgrade'|'add_funds'|'retry'|'view_usage', tier: 'free'|'plus'|'pro' (absent when unknown), from: 'panel'|'composer_banner' } a usage action was clicked: in the gauge's panel, or the composer banner's View usage, which opens Settings > Usage and no longer sends billing_opened. An upgrade also sends upgrade_clicked with placement 'usage_panel'; Add funds also sends billing_opened with trigger 'usage_panel'
  BILLING_OPENED:           'billing_opened',           // { trigger: 'token_limit'|'included_allowance_exhausted'|'window_allowance_exhausted'|'model_not_in_tier'|'balance_use_off'|'free_serving_paused'|'budget_exceeded'|'model_access_denied'|'model_disabled'|'key_provisioning_refused'|'connect_provider'|'no_credits_notice'|'allowance_used_notice'|'free_air_paused_notice'|'budget_notice'|'locked_model_hint'|'locked_model_row'|'voice_call'|'usage_notice'|'usage_alert'|'usage_settings'|'usage_panel'|'nav' } every route to the billing page; 'nav', 'usage_settings', 'budget_exceeded' and 'budget_notice' are NOT upgrade intent (credits do not lift a budget).
  KEY_PROVISIONING_REFUSED: 'key_provisioning_refused', // { outcome: 'byok_offered'|'billing_opened'|'unhandled' } (ENG-1533)
  ORGANIZATION_CHANGED:     'organization_changed',     // { from_kind: 'personal'|'company', to_kind: 'personal'|'company', cause: 'menu'|'landing'|'outside_app' } this device found the account in a different organization than it last saw. 'outside_app' = nothing in this app instance asked for it: another tab, window, app or the server moved it
  APP_INSTALLED:            'app_installed',            // {}  desktop, once per install
  BOOT_SCREEN_RESOLVED:     'boot_screen_resolved',     // { target, anton_installed, server_deps_ready, build_kind, shell_version, ui_version, server_version } desktop, per launch (ENG-921). One row per layer's running version, so adoption per layer needs no join
  SHELL_UPDATE_PHASE:       'shell_update_phase',       // { phase: 'available'|'ready-to-install'|'installing'|'failed'|'relaunched' (see trackShellUpdatePhase), channel, mode, trigger, install_source, current_version, target_version, error_code, recoverable } desktop shell auto-update, once per milestone per app run
  // One UI or server update outcome, journaled by main while the window
  // reloaded and reported by the next renderer to boot (see drainUpdateJournal).
  // `phase`: applied (live and healthy) | rolled-back (health check failed,
  // previous version restored; a UI rollback also quarantines the bundle) |
  // failed (nothing changed, or the rollback failed; `error_code` says which) |
  // repaired (a reinstall that was not a version move: stream repair, venv
  // rebuild) | skipped (an offered UI this pass did not download: behind a
  // failed server update, or withdrawn by the time it ran). `from`/`to` are that layer's versions. `trigger` is which check
  // applied it. Sent with `journal_id` as the event uuid (PostHog dedupes a
  // resend) and the outcome's time as the event time (day counts are by
  // when it happened, not when it was reported).
  UPDATE_PHASE:             'update_phase',             // { channel: 'ui'|'server', phase, from, to, error_code, trigger: 'boot'|'periodic'|'manual', duration_ms, build_kind, component, repair, journal_id, journaled_at } desktop, one per outcome, arrives one launch late
  // Every failed turn, not just the first (first_response is once-per-user).
  // `code` is the wire code (anton_error when nothing more specific was
  // classified); `model`/`provider_label` only ride along when the failure
  // event names one (the model-403/404 and provider-auth families).
  CHAT_TURN_FAILED:         'chat_turn_failed',         // { conversation_id?, code, model?, provider_label?, request_id? }
  // Code Mode. Named apart from the chat events rather than folded into them so
  // "who uses Code Mode" is one event filter, not an inference from app version
  // or model. A Code Mode route onto a shared event (billing_opened) carries
  // `workspace_mode: 'code'` instead.
  CODE_VIEW_OPENED:         'code_view_opened',         // {}  first switch into the Code workspace per launch
  CODE_TASK_STARTED:        'code_task_started',        // { task_id, origin: 'new'|'fork', engine_id, model, reasoning_effort?, permission_mode, task_mode, workspace_kind, in_project, computer_is_local, attachment_count, source_context_count }
  CODE_TASK_START_FAILED:   'code_task_start_failed',   // { origin, engine_id?, model?, in_project?, code, status? }
  // Compare Models. Model ids, counts and costs only: never a prompt or title.
  COMPARE_VIEW_OPENED:      'compare_view_opened',      // {}  first open of Compare Models per launch
  COMPARISON_STARTED:       'comparison_started',       // { comparison_id, model_a, model_b, effort_a?, effort_b?, from_project, file_count, example_id? }
  COMPARISON_FOLLOW_UP_SENT:'comparison_follow_up_sent',// { comparison_id, target: 'both'|'a'|'b', turn_index }
  COMPARISON_VERDICT_RECORDED:'comparison_verdict_recorded', // { comparison_id, turn_index, winner, winner_model?, other_model?, changed, ...cost }
  COMPARISON_CONTINUED:     'comparison_continued',     // { comparison_id, side, model, other_model, turns, carried_all, chose_winner?, ...cost }
  // ...cost: cost_a_usd?, cost_b_usd?, cost_total_usd?, cost_partial, cost_stale?, tokens_a?, tokens_b?, cheaper_side?: 'a'|'b'|'same' (complete figures only)
  // Cowork's own screens. Categories and counts only: never a project or
  // schedule name, a prompt, a file name or a setting's value.
  PROJECTS_VIEW_OPENED:     'projects_view_opened',     // {}  first open of Projects per launch
  SCHEDULED_VIEW_OPENED:    'scheduled_view_opened',    // {}  first open of Scheduled tasks, or of one task's page, per launch
  ARTIFACTS_VIEW_OPENED:    'artifacts_view_opened',    // {}  first open of Artifacts per launch
  PROJECT_CREATED:          'project_created',          // { from: 'projects_page'|'composer'|'move'|'voice_call'|'code_view', file_count, has_instructions, own_folder } — on the server's create response; never the app's own default project
  SCHEDULE_CREATED:         'schedule_created',         // { from: 'scheduled_page'|'answer', cadence } — on the server's create response
  SETTINGS_OPENED:          'settings_opened',          // { section: the nav id shown, or 'list' on mobile's section list, from: 'nav'|'link'|'server_help'|'usage'|'other' } — every open
  SETTINGS_SECTION_VIEWED:  'settings_section_viewed',  // { section }  a move to another section while Settings is open
  SETTING_CHANGED:          'setting_changed',          // { section, setting } — one per setting the person changed, after the save where there is one to wait for; the setting's name only, never its value. The language picker, outside any section, sends section 'language'
  TASK_OPENED:              'task_opened',              // { from: 'sidebar'|'home'|'tasks_page'|'project'|'search'|'artifact'|'schedule_run'|'notification'|'voice_call' } — an existing chat the person chose to open
  // A message sent while a turn runs (ENG-4194). Never carries its text.
  ADDON_ADDED:              'addon_added',              // { decided_by: 'jev'|'user', via: 'send'|'queue' } — joined the running task
  ADDON_QUEUED:             'addon_queued',             // { reason } — queued as the next task: the server's reason, or 'attachments'|'no_conversation'|'no_live_stream'|'turn_ending'|'not_found'|'unsupported'|'timeout'|'error'|'unknown'
  ADDON_OVERRIDDEN:         'addon_overridden',         // { direction: 'to_queue'|'to_task', outcome, decided_by? } — the person moved a message against where it landed; decided_by 'jev' on to_queue is the accuracy signal
  // Next steps under a finished answer (lib/nextSteps). Step and result kinds
  // only, never message text. `steps` lists what was offered, in order;
  // `position` is the clicked step's 0-based place in that list. An
  // artifact's card holds Preview and Share and is not part of this row: its
  // Share is counted by artifact_share_opened with entry 'chat_card'.
  NEXT_STEPS_SHOWN:         'next_steps_shown',         // { result_kind: 'example'|'file'|'artifact'|'table'|'research'|'other', steps: ('own_data'|'another_file'|'make_page'|'schedule'|'keep_updated'|'another_topic'|'for_what_i_sell'|'for_my_product'|'save_drafts'|'with_my_email'|'new_leads')[] } — once per answer per app run
  NEXT_STEP_CLICKED:        'next_step_clicked',        // { step, result_kind, position } — step as in next_steps_shown; an email step with no email connected opens Connect Gmail instead of sending
  // The web build's offers of the desktop app, opened only when the person
  // picks an entry for something the browser can't do (lib/desktopOffer).
  // feature: 'code_mode'|'local_folder'|'connector'; entry: 'mobile_drawer'|
  // 'new_project'|'chat_context'|'connector_directory'|'connector_note', and
  // 'sidebar_switch' until the web sidebar's Cowork / Code tabs were dropped
  // (ENG-5349; the web's Code offer is New task's switch now).
  // connector_id only for connectors. offer says what the dialog's main button
  // did: 'download', or for a connector a member can stand in for,
  // 'connect_custom'|'build_custom'.
  DESKTOP_OFFER_SHOWN:      'desktop_offer_shown',      // { feature, entry, connector_id?, offer }
  DESKTOP_OFFER_DOWNLOAD_CLICKED: 'desktop_offer_download_clicked', // { feature, entry, connector_id?, from } — from is the download link's from= tag
  // The account menu's developer links (ENG-4288). Sign-in lands in Cowork now,
  // so these are how a developer who came for the API still reaches it; the
  // count is the measure of whether that path is being found.
  MENU_API_KEYS_CLICKED:    'menu_api_keys_clicked',    // {}  user menu -> console API keys page
  MENU_API_DOCS_CLICKED:    'menu_api_docs_clicked',    // {}  user menu -> docs.mindshub.ai
  SIGNUP_LANDED:            'signup_landed',            // { from: 'desktop'|'web' }  a new account reached Cowork web Home from one of Cowork's sign-up links
};

const ORG_STAMPED_EVENTS = new Set([
  EVENTS.COMPOSER_READY,
  EVENTS.SIGNUP_LANDED,
  EVENTS.USAGE_PANEL_OPENED,
  EVENTS.USAGE_PANEL_ACTION,
  EVENTS.ARTIFACT_SHARE_OPENED,
  EVENTS.ARTIFACT_ACCESS_CHANGED,
  EVENTS.ARTIFACT_ACCESS_CHANGE_FAILED,
  EVENTS.ARTIFACT_LINK_COPIED,
  EVENTS.ARTIFACT_SHARE_PANEL_SHOWN,
  EVENTS.ARTIFACT_COPY_WARNING_ANSWERED,
  EVENTS.ARTIFACT_DOWNLOADED,
]);

const POSTHOG_HOST = 'https://us.i.posthog.com';
const POSTHOG_KEY =
  typeof import.meta !== 'undefined'
    ? import.meta.env.VITE_POSTHOG_MINDSHUB_MAIN_PROJECT_TOKEN || ''
    : '';

const SURFACE = host.isElectron ? 'desktop' : 'web';
// `$lib` is derived from the surface so web-SPA events read as `cowork-web` and
// desktop events as `cowork-desktop`, keeping the shared PostHog project's
// $lib/surface breakdown honest (ENG-1163). It is a client-type label, not an
// environment label; whether an event is *sent* is gated separately below.
const LIB = `cowork-${SURFACE}`;

// Only production builds (`vite build`: packaged desktop, OTA bundle, web SPA)
// emit. The Vite dev server used by `npm run dev` / `npm run dev:web` runs as
// MODE=development, so local dev never pollutes the funnel even when a real
// token sits in a machine-local .env (ENG-1163). Set `?analytics_debug=1` (or
// VITE_ANALYTICS_DEBUG=true) to send from a dev build on purpose. Deployed
// non-prod web is a production build and stays out of the funnel via the CI
// cohort flag instead (isCi()).
const IS_PROD_BUILD =
  typeof import.meta !== 'undefined' && import.meta.env?.MODE === 'production';

// Running UI-bundle version, baked in at build time as __APP_VERSION__ (Vite
// `define`). For OTA clients this is the bundle actually running, not the
// installer shell. `typeof`-guarded so it degrades to undefined outside a real
// build (then dropped by JSON.stringify). Attached to every event as
// `app_version`, and to the person as `last_seen_app_version`. `$set` is
// last-writer-wins, so a straggling event from an older install can overwrite
// it; for "current version" use the latest event's app_version instead.
const APP_VERSION =
  typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : undefined;

// The desktop shell's build kind, which decides the project an event goes to:
// installers bake the production token whatever their kind, so a staging or
// preview install has to re-route itself (posthogKeyForBuildKind). The shell's
// answer is cached, including "no kind" from a shell too old to report one.
// A failed read is not an answer: the events waiting on it are held while the
// shell is asked again, so a staging install's event isn't sent to production
// on one bad read. Only when every retry fails does an event fall back to
// production, so a production install never loses one; the next event asks
// again.
const BUILD_KIND_RETRY_DELAYS_MS = [250, 1000, 3000];
let cachedBuildKind; // undefined until the shell has answered
let buildKindLookup = null; // the read in progress, shared by every waiting event
function shellBuildKind() {
  if (SURFACE !== 'desktop') return Promise.resolve(null);
  if (cachedBuildKind !== undefined) return Promise.resolve(cachedBuildKind);
  if (!buildKindLookup) {
    buildKindLookup = (async () => {
      for (let attempt = 0; ; attempt += 1) {
        try {
          const info = await host.getVersionInfo();
          cachedBuildKind = info?.buildKind || null;
          return cachedBuildKind;
        } catch {
          if (attempt >= BUILD_KIND_RETRY_DELAYS_MS.length) return null;
          await new Promise((resolve) => setTimeout(resolve, BUILD_KIND_RETRY_DELAYS_MS[attempt]));
        }
      }
    })().finally(() => {
      buildKindLookup = null;
    });
  }
  return buildKindLookup;
}

// ── Session flags ──────────────────────────────────────────────────
// CI-hygiene and debug-logging each resolve to a boolean once (from a build-time
// env var OR a per-session `?query`), then memoize. These are session-level and
// are NOT cleared by resetDeviceIdentity; only per-identity state is.
function memoizedFlag(read) {
  let cached = null;
  return () => {
    if (cached !== null) return cached;
    try {
      cached = Boolean(read());
    } catch {
      cached = false;
    }
    return cached;
  };
}

function queryFlag(param) {
  if (typeof window === 'undefined' || !window.location?.search) return false;
  return new URLSearchParams(window.location.search).get(param) === '1';
}

// CI/QA traffic shouldn't pollute the funnel: a build opts out via
// VITE_POSTHOG_MINDSHUB_MAIN_CI, a session via `?ci=1` (mirrors the web hub).
const isCi = memoizedFlag(
  () =>
    (typeof import.meta !== 'undefined' &&
      import.meta.env?.VITE_POSTHOG_MINDSHUB_MAIN_CI === 'true') ||
    queryFlag('ci')
);

// Verbose per-event logging for local diagnosis. Off unless
// VITE_ANALYTICS_DEBUG=true or `?analytics_debug=1`, so production stays silent.
const isDebug = memoizedFlag(
  () =>
    (typeof import.meta !== 'undefined' &&
      import.meta.env?.VITE_ANALYTICS_DEBUG === 'true') ||
    queryFlag('analytics_debug')
);

function dlog(...args) {
  if (isDebug()) diagnostic("renderer.cowork.lib.analytics", "INFO", "analytics", '[analytics]', ...args);
}

// ── Identity state ─────────────────────────────────────────────────
// All per-identity mutable state lives in one object so resetDeviceIdentity can
// clear it wholesale and a reader sees the full surface in one place:
//   isInternal   — null (unknown) until identity resolves, then boolean (ENG-672)
//   personProps  — account attributes for `$set` (ENG-537)
//   deviceId     — stable anonymous id, distinct_id before sign-in
//   distinctId   — the Keycloak `sub`, cached to avoid decoding the JWT per event
//   cacheExpiry  — epoch ms after which distinctId must be re-resolved
const identity = {
  isInternal: null,
  personProps: {},
  deviceId: null,
  distinctId: null,
  cacheExpiry: 0,
};
// An in-place organization switch (a desktop shell that switches without
// reloading the document) re-reads the token on the next event, so the
// organization the events name is the one switched to.
subscribeOrganizationChanges(() => { identity.cacheExpiry = 0; });
// A plan the usage read names (a subscribe, a cancel, the first read after
// launch) re-reads the identity on the next event too, so the plan tier it
// stamps follows at once rather than after the cache expires.
subscribeUsagePlanTier(() => { identity.cacheExpiry = 0; });

// The organization a Desktop's MindsHub work runs under, read from the sidecar.
// A key the person pasted wins over their sign-in, and it can belong to another
// organization than the one they are signed in to, so the session's
// organization is not always the one that acted. Only answers the sidecar named
// are kept; anything else is asked again at the next event.
const credentialOrg = { id: undefined, expiry: 0, generation: 0 };
function forgetCredentialOrganization() {
  credentialOrg.id = undefined;
  credentialOrg.expiry = 0;
  credentialOrg.generation += 1;
}
subscribeOrganizationChanges(forgetCredentialOrganization);
// A pasted or removed key reaches the renderer only as this signal. Attached on
// first use rather than at import, so a module that never sends a sharing event
// never subscribes.
let credentialListenerAttached = false;
function listenForCredentialChanges() {
  if (credentialListenerAttached) return;
  credentialListenerAttached = true;
  try {
    onMindsHubCredentialChanged(forgetCredentialOrganization);
  } catch { /* no bridge: nothing changes the credential under us */ }
}

const CREDENTIAL_ORG_TIMEOUT_MS = 3000;

async function credentialOrganizationId() {
  listenForCredentialChanges();
  if (Date.now() < credentialOrg.expiry) return credentialOrg.id;
  const generation = credentialOrg.generation;
  try {
    const res = await fetch(`${host.getApiOrigin()}/api/v1/runtime-credential/minds/organization`, {
      signal: AbortSignal.timeout(CREDENTIAL_ORG_TIMEOUT_MS),
    });
    if (!res.ok) return undefined;
    const body = await res.json();
    const id = typeof body?.organizationId === 'string' && body.organizationId ? body.organizationId : undefined;
    if (id && generation === credentialOrg.generation) {
      credentialOrg.id = id;
      credentialOrg.expiry = Date.now() + 5 * 60 * 1000;
    }
    return id;
  } catch {
    return undefined;
  }
}

// The organization the person acted in. On Web that is the session's: every
// request carries the session token. On Desktop it is the held credential's,
// and absent when the sidecar cannot say (an older sidecar, MindsHub
// unreachable, or no MindsHub credential at all).
function actingOrganizationId() {
  if (host.isElectron) return credentialOrganizationId();
  return Promise.resolve(identity.personProps.organization_id);
}
// Guard against the merge firing twice before the async localStorage marker is
// written, keyed by project and account: a merge sent to production while the
// shell was unreachable must not stop the one its events' project needs.
// Entries are cleared on failure so a later event can still retry.
const mergeInFlight = new Set();

const INTERNAL_EMAIL_DOMAIN = '@mindsdb.com';

// Internal iff a mindsdb.com email OR the Keycloak `staff` role is present.
// Pure and role-case-insensitive; returns a boolean, leaving the
// unresolved-identity case to the caller. Exported for direct unit testing.
export function resolveIsInternal(email, roles) {
  if (typeof email === 'string' && email.toLowerCase().endsWith(INTERNAL_EMAIL_DOMAIN)) return true;
  if (Array.isArray(roles) && roles.some((r) => String(r).toLowerCase() === 'staff')) return true;
  return false;
}

// Stable anonymous device id (localStorage), used as the distinct_id before
// sign-in so installs/opens are captured, then merged into the account via a
// `$identify` alias on login. Mirrors the web console's client uuid.
const DEVICE_ID_KEY = 'cowork_device_id';
function getDeviceId() {
  if (identity.deviceId) return identity.deviceId;
  const mint = () =>
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `dev-${Date.now()}-${Math.round(Math.random() * 1e9)}`;
  try {
    let id = window.localStorage.getItem(DEVICE_ID_KEY);
    if (!id) {
      id = mint();
      window.localStorage.setItem(DEVICE_ID_KEY, id);
    }
    identity.deviceId = id;
  } catch {
    // localStorage unavailable: volatile per-session id so events still send
    // (they just won't merge across restarts).
    identity.deviceId = mint();
  }
  return identity.deviceId;
}

// Resolve the plan tier, mirroring the web console's useHasFullAccess for the
// Keycloak realm roles. An account can carry several tier roles at once (a paid
// user keeps the `free` role too), so a paid/staff role must win over `free`.
// The usage read's plan is the subscription itself, so it wins over the roles,
// which know no Plus and read a legacy `pro-hub` holder as pro. Precedence:
// staff > team > the usage read's plan > pro/pro-hub > free. Returns undefined
// when roles are absent, so the property is omitted rather than guessed.
function resolvePlanTier(roles) {
  if (!Array.isArray(roles)) return undefined;
  const set = new Set(roles.map((r) => String(r).toLowerCase()));
  if (set.has('staff')) return 'staff';
  if (set.has('team')) return 'team';
  const planTier = usagePlanTier();
  if (planTier) return planTier;
  if (set.has('pro') || set.has('pro-hub')) return 'pro';
  return 'free';
}

// The person attributes attached to an identified event/merge via `$set`, plus
// the deterministic device_id join key and current app version. Single source
// for both capture() and mergeAnonIntoAccount(). Undefined values are dropped
// by JSON.stringify.
function personSet() {
  return { ...identity.personProps, device_id: getDeviceId(), last_seen_app_version: APP_VERSION };
}

// anton's analytics install id, learned from the sidecar's /health (ENG-1689).
//
// Signed-in desktop events carry both the account ID and this installation ID.
// The installation ID lets queries link agent events to the account even when
// those events carry only the installation ID, including older cost rows.
//
// The app cannot compute it: it is a truncated SHA-256 of the machine's MAC,
// produced inside anton's Python process and never written to disk on desktop
// (ENG-440's installation-id.ts documents exactly this, and deliberately mints
// an unrelated random id for its own purposes). Re-deriving it in Node would
// mean reproducing `uuid.getnode()`'s platform probe order, which
// `os.networkInterfaces()` does not match on a multi-NIC machine — and the
// failure is silent, since a mismatched key looks present and joins nothing.
let antonInstallId = null;

// PROPERTY ONLY — never an alias, and never a distinct_id. ENG-713 was an
// over-merge incident where distinct people collapsed into one PostHog person;
// `aid` is machine-grain, so aliasing on it would merge every user of a shared
// machine into a single identity and be unrecoverable. As a property it is
// inert: it joins in a query and changes no identity.
//
// Desktop only. The server withholds it in org mode (there it fingerprints the
// server, not the user), so this is belt-and-braces on a value that should
// already be empty on web.
// Shape-checked rather than merely truthy. The case this exists for:
// `get_installation_id` returns the literal "unknown" when it cannot
// fingerprint the machine, and anton stamps that same string on its own events
// — so it would JOIN across every unfingerprintable machine and merge them into
// one identity. The server filters it; this is the second gate, because the
// failure is silent and unrecoverable once queries are built on it. A shape
// check also catches a future sentinel without needing to know its name.
//
// **Hex, but deliberately NOT a fixed width.** The producer is
// `get_installation_id` in `anton/analytics.py` (mindsdb/anton), which today
// yields 16 lowercase hex from three paths — `sha256(...).hexdigest()[:16]`,
// `uuid4().hex[:16]`, and a persisted file read `[:16]`. Pinning 16 here would
// re-encode that width in a third repo with no shared source, and if anton ever
// widened it this gate would drop 100% of ids and every join would silently
// return zero rows (#707 review).
//
// Pinning the width also buys nothing: both sides of the join come from the
// SAME anton function, so a width change stays self-consistent and the join
// keeps working. The width is anton's business. What this gate must reject is a
// value that is not an id at all — which "unknown" fails on hex alone.
const AID_SHAPE = /^[0-9a-f]{8,64}$/;

export function setAntonInstallId(id) {
  if (SURFACE !== 'desktop') return;
  const next = typeof id === 'string' ? id.trim() : '';
  if (next && !AID_SHAPE.test(next)) {
    // Loud rather than silent: if anton's format ever moves outside hex, the
    // symptom is every join returning zero rows, which looks like "no data"
    // rather than "the key was thrown away". This line is how that gets found.
    dlog('rejecting non-hex anton install id', next);
  }
  antonInstallId = AID_SHAPE.test(next) ? next : null;
}

// Drop every cached per-identity value back to unknown.
//
// Three call sites in getDistinctId reach this: no token, a token with no sub,
// and a throw while resolving. All three mean "the identity we cached is no
// longer established", and every value derived from it has to go — not just the
// one somebody remembered. `isInternal` was cleared alone until ENG-2206 put
// `organization_id` and `plan_tier` on the event, at which point a stale
// personProps replayed a prior session's org onto an anonymous event, which is
// ENG-672's bug in a new field. One function so the next value added to
// personProps is cleared by construction rather than by memory.
function forgetIdentity() {
  identity.isInternal = null;
  identity.personProps = {};
}

async function getDistinctId() {
  if (identity.distinctId && Date.now() < identity.cacheExpiry) return identity.distinctId;
  try {
    const token = await host.getAccessToken();
    // Identity is unresolved, or has become invalid (e.g. a revoked/expired
    // refresh token, which does not route through resetDeviceIdentity). Drop the
    // cached flag back to unknown so a later anonymous-keyed event omits it
    // rather than replaying a prior session's value (ENG-672).
    if (!token) {
      forgetIdentity();
      return null;
    }
    const payload = decodeJwtPayload(token);
    if (!payload?.sub) {
      forgetIdentity();
      return null;
    }
    const email = typeof payload.email === 'string' ? payload.email.toLowerCase() : '';
    const roles = payload.realm_access?.roles;
    identity.isInternal = resolveIsInternal(email, roles);
    identity.distinctId = payload.sub;
    // Account attributes for `$set`. Active org is the `activate_organization`
    // claim; tier comes from resolvePlanTier (the usage read's plan, else the
    // realm roles). is_internal rides `$set` too, so the internal/external
    // split is a stable person property and pre-login events inherit it via
    // the merge.
    const activeOrg = payload.activate_organization;
    const planTier = resolvePlanTier(roles);
    identity.personProps = {
      email: email || undefined,
      name: typeof payload.name === 'string' ? payload.name : undefined,
      organization_id: typeof activeOrg?.id === 'string' ? activeOrg.id : undefined,
      organization_name: typeof activeOrg?.name === 'string' ? activeOrg.name : undefined,
      plan_tier: planTier,
      is_free_tier: planTier === undefined ? undefined : planTier === 'free',
      is_internal: identity.isInternal,
    };
    dlog('identity resolved', { distinct_id: identity.distinctId, ...identity.personProps });
    // Fold any pre-login anonymous activity on this device into the account.
    mergeAnonIntoAccount(identity.distinctId);
    // Cache for 5 minutes; tokens refresh on a longer cycle.
    identity.cacheExpiry = Date.now() + 5 * 60 * 1000;
    return identity.distinctId;
  } catch {
    // Any failure resolving identity leaves it unknown (see the token guards
    // above for why a stale value must not linger).
    forgetIdentity();
    return null;
  }
}

// Single POST path to the PostHog Capture API. Never throws; resolves true only
// when the POST actually succeeded (2xx). Both capture() and the `$identify`
// merge go through here so the request shape and error handling stay in one
// place. `keepalive` lets an event fired just before quit/navigation flush.
// `envelope` lets a caller fix the event's identity and time instead of the
// send's. PostHog dedupes on `uuid`, so a resend with the same one is one
// event, and buckets by `timestamp`, so a late send lands on the day the
// thing happened.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function postCapture(event, distinctId, properties, envelope = {}, apiKey = POSTHOG_KEY) {
  const at = envelope.timestamp ? new Date(envelope.timestamp) : null;
  const body = JSON.stringify({
    api_key: apiKey,
    event,
    distinct_id: distinctId,
    properties: { ...properties, $lib: LIB },
    timestamp: at && !Number.isNaN(at.getTime()) ? at.toISOString() : new Date().toISOString(),
    ...(typeof envelope.uuid === 'string' && UUID_RE.test(envelope.uuid) ? { uuid: envelope.uuid } : {}),
  });
  return fetch(`${POSTHOG_HOST}/capture/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
    keepalive: true,
  })
    .then((res) => {
      dlog('POST', event, '->', res.status);
      return res.ok;
    })
    .catch((err) => {
      dlog('POST', event, 'failed', err);
      return false;
    });
}

// Once per (device -> account), tell PostHog to merge the anonymous device
// person into the identified account person, so pre-login events (notably
// app_installed) follow the user in. PostHog's server-side merge is an
// `$identify` event carrying `$anon_distinct_id`. Idempotent via a localStorage
// marker so it fires once per account, not on every event.
const IDENTITY_MERGED_KEY = ANALYTICS_MERGED_SUB_KEY;
// The merge happens in the project the events go to, so its marker is kept per
// project: an install that merged into production before it was routed
// elsewhere still merges once where its events now land. Production keeps the
// original key, so no production install merges again.
function identityMergedKey(apiKey) {
  return apiKey === POSTHOG_KEY ? IDENTITY_MERGED_KEY : `${IDENTITY_MERGED_KEY}:${apiKey}`;
}
function mergeAnonIntoAccount(sub) {
  if (!POSTHOG_KEY || isCi() || !sub) return;
  const deviceId = getDeviceId();
  // Nothing to merge if there's no distinct device id to alias from.
  if (!deviceId || deviceId === sub) return;
  shellBuildKind().then((buildKind) => {
    const apiKey = posthogKeyForBuildKind(buildKind, POSTHOG_KEY);
    const flight = `${apiKey}:${sub}`;
    if (mergeInFlight.has(flight)) return;
    const markerKey = identityMergedKey(apiKey);
    try {
      if (window.localStorage.getItem(markerKey) === sub) return;
    } catch {
      // localStorage unavailable: fall through and attempt the merge anyway.
    }
    mergeInFlight.add(flight);
    dlog('$identify merge', { distinct_id: sub, $anon_distinct_id: deviceId });
    postCapture('$identify', sub, {
      $anon_distinct_id: deviceId,
      // Carry device_id onto the person too (via personSet), so the deterministic
      // join key survives even if PostHog declines the person-merge.
      $set: personSet(),
      surface: SURFACE,
      is_internal: identity.isInternal,
    }, {}, apiKey).then((ok) => {
      if (ok) {
        try {
          window.localStorage.setItem(markerKey, sub);
        } catch {
          /* best effort: a re-merge next session is harmless */
        }
      } else {
        mergeInFlight.delete(flight); // non-ok or network error: let a later event retry
      }
    });
  });
}

/**
 * Fire-and-forget capture of one product event. Never throws, never blocks.
 * @param {string} event one of the EVENTS values.
 * @param {object} [properties] event-specific props (see EVENTS for the shape).
 * @param {{ uuid?: string, timestamp?: string }} [envelope] a stable event id
 *   and the time the event happened, for events sent later than they occur.
 * @returns {Promise<boolean>} true only when the POST actually succeeded, so
 *   one-shot callers (trackAppInstalled, trackFirstQuery) can gate on delivery.
 */
function capture(event, properties = {}, envelope = {}) {
  if (!POSTHOG_KEY) {
    dlog('skip', event, '— no POSTHOG_KEY (VITE_POSTHOG_MINDSHUB_MAIN_PROJECT_TOKEN unset)');
    return Promise.resolve(false);
  }
  if (isCi()) {
    dlog('skip', event, '— CI session');
    return Promise.resolve(false);
  }
  // Suppress dev-server traffic (npm run dev / dev:web) so local sessions with a
  // token in .env don't reach the funnel; opt in with ?analytics_debug=1.
  if (!IS_PROD_BUILD && !isDebug()) {
    dlog('skip', event, '— non-production build (set ?analytics_debug=1 to send)');
    return Promise.resolve(false);
  }
  return getDistinctId()
    .then(async (distinctId) => {
      // Before sign-in, fall back to the anonymous device id so pre-login events
      // are captured instead of dropped; they merge into the account on first
      // sign-in (see mergeAnonIntoAccount).
      const deviceId = getDeviceId();
      const captureId = distinctId || deviceId;
      if (!captureId) {
        dlog('skip', event, '— no identity and no device id');
        return false;
      }
      const buildKind = await shellBuildKind();
      const eventProps = {
        // Omitted while unknown. An event that reports its own build_kind
        // keeps it, null included: update_phase journals the kind it ran
        // under, and boot_screen_resolved sends null when the shell has none.
        ...(buildKind ? { build_kind: buildKind } : {}),
        ...properties,
        surface: SURFACE,
        app_version: APP_VERSION,
        // Stable per-install id on every event (pre- and post-login) so
        // install -> account joins deterministically even without the merge.
        device_id: deviceId,
      };
      // The anton join key. Stamped on pre-login events too: those merge into
      // the account on first sign-in, so an install's early turns stay
      // attributable rather than being stranded on the anonymous side.
      if (antonInstallId) eventProps.aid = antonInstallId;
      // Only stamp is_internal once identity has resolved it; before then it is
      // unknown, and sending false would tag anonymous traffic as external
      // (ENG-672). The person-level `$set` carries it for the account.
      if (identity.isInternal !== null) eventProps.is_internal = identity.isInternal;
      // The signed-in SESSION's organisation and tier on a limit-rejection event,
      // as well as in the person `$set` (ENG-2206). Keep these specific to the
      // event the ticket measures; adding them to every product event would widen
      // this instrumentation change beyond the rejection boundary.
      //
      // The `sso_` prefix is load-bearing and is why these are not called
      // `organization_id` and `plan_tier`. Neither is the subject a limit bound
      // to, which is what ENG-2206 actually asks for, and an unprefixed name
      // would read as though it were. Two reasons, both found in review:
      //
      //   1. A user-supplied `mdb_` key takes precedence over the session token
      //      (`src/main/minds-credential.ts:48`). A request denied against that
      //      key's organisation is reported here as the SSO organisation, or with
      //      none at all. The authoritative subject can only come from the denied
      //      request or the gateway response.
      //   2. Limits are organisation-scoped with per-org Statsig overrides
      //      (`auth/entitlements/services/usage_limits.py`), not tier-scoped. Two
      //      accounts both on `free` can hit different ceilings, so tier does NOT
      //      identify which limit applied.
      //
      // So these are segments. Segment on them freely; do not answer "how many
      // organisations hit this limit" with them. ENG-2206 stays open for that.
      //
      // The person `$set` keeps the unprefixed `organization_id` / `plan_tier`,
      // which are correct there: a person property IS the current session's org.
      //
      // Omitted rather than nulled when unresolved. Present-and-null is worse
      // than absent: a filter on the property counts the row and the column looks
      // populated. `app_version` and `is_internal` follow the same rule.
      //
      // An in-place org switch expires the identity cache (the
      // subscribeOrganizationChanges call above), and a switch that reloads the
      // document starts a fresh one, so neither replays the previous org.
      if (event === EVENTS.TOKEN_CAP_HIT) {
        if (identity.personProps.organization_id) {
          eventProps.sso_organization_id = identity.personProps.organization_id;
        }
        if (identity.personProps.plan_tier) {
          eventProps.sso_plan_tier = identity.personProps.plan_tier;
        }
      }
      // The sharing events and the two arrivals carry the session's
      // organisation too, because a person who switches organisations would
      // otherwise be read against the last one their profile names. The same
      // session caveats apply, so they also carry `acting_organization_id`,
      // the organization the action ran under (actingOrganizationId).
      if (ORG_STAMPED_EVENTS.has(event) && identity.personProps.organization_id) {
        eventProps.sso_organization_id = identity.personProps.organization_id;
      }
      if (ORG_STAMPED_EVENTS.has(event)) {
        const acting = await actingOrganizationId();
        if (acting) eventProps.acting_organization_id = acting;
      }
      // Decided by web-main from the account's first token, so absent on
      // Desktop and wherever storage could not be read.
      if (event === EVENTS.COMPOSER_READY && distinctId) {
        const first = isFirstVisit(distinctId);
        if (first !== undefined) eventProps.first_visit = first;
        if (first) firstVisitRecorded(distinctId);
      }
      // Account attributes apply only to an identified person; pre-login events
      // inherit these via the `$identify` merge on sign-in.
      if (distinctId) eventProps.$set = personSet();
      dlog('POST', event, { distinct_id: captureId, identified: Boolean(distinctId) });
      return postCapture(event, captureId, eventProps, envelope, posthogKeyForBuildKind(buildKind, POSTHOG_KEY));
    })
    .catch((err) => {
      dlog('capture failed for', event, err);
      return false;
    });
}

// ── Public event helpers ───────────────────────────────────────────

export function trackDataSourceConnected(sourceType) {
  capture(EVENTS.DATA_SOURCE_CONNECTED, { source_type: sourceType || 'unknown' });
}

export function trackArtifactBuilt(artifactType, artifactId) {
  const props = { artifact_type: artifactType || 'unknown' };
  if (artifactId) props.artifact_id = artifactId;
  capture(EVENTS.ARTIFACT_BUILT, props);
}

export function trackArtifactPublished(artifactId, visibility) {
  capture(EVENTS.ARTIFACT_PUBLISHED, {
    artifact_id: artifactId || '',
    visibility: visibility || 'public',
  });
}

// Fires after the first successful load of each Stats panel open. access_mode
// is null until the viewer knows the real mode, because usePublish reports
// 'public' as its default before that.
export function trackArtifactStatsOpened({ artifactId, accessMode = null, hasViews = false } = {}) {
  capture(EVENTS.ARTIFACT_STATS_OPENED, {
    artifact_id: artifactId || '',
    access_mode: accessMode || null,
    has_views: !!hasViews,
  });
}

// The sharing events. Callers go through lib/artifactShareAnalytics, which
// reads the artifact and its audience; these only shape the wire properties.
function artifactProps({ artifactId, artifactType, entry, reportId }) {
  return {
    artifact_id: artifactId || '',
    artifact_type: artifactType || 'unknown',
    entry: entry || 'other',
    report_id: reportId || '',
  };
}

export function trackArtifactShareOpened({ isShared = null, ...ref } = {}) {
  capture(EVENTS.ARTIFACT_SHARE_OPENED, {
    ...artifactProps(ref),
    is_shared: typeof isShared === 'boolean' ? isShared : null,
  });
}

export function trackArtifactAccessChanged({ before, after, notified = false, ...ref } = {}) {
  capture(EVENTS.ARTIFACT_ACCESS_CHANGED, {
    ...artifactProps(ref),
    was_shared: typeof before?.shared === 'boolean' ? before.shared : null,
    is_shared: typeof after?.shared === 'boolean' ? after.shared : null,
    was_audience: before?.audience || 'unknown',
    audience: after?.audience || 'unknown',
    org_wide: after?.orgWide ?? null,
    team_count: after?.teamCount ?? null,
    people_count: after?.peopleCount ?? null,
    notified: !!notified,
  });
}

export function trackArtifactAccessChangeFailed({ reason = 'error', status = null, ...ref } = {}) {
  capture(EVENTS.ARTIFACT_ACCESS_CHANGE_FAILED, {
    ...artifactProps(ref),
    reason,
    http_status: Number.isInteger(status) ? status : null,
  });
}

export function trackArtifactLinkCopied({ access = 'unknown', copiedFrom = 'panel', ...ref } = {}) {
  capture(EVENTS.ARTIFACT_LINK_COPIED, { ...artifactProps(ref), access: access || 'unknown', copied_from: copiedFrom });
}

export function trackArtifactSharePanelShown({ panel, ...ref } = {}) {
  capture(EVENTS.ARTIFACT_SHARE_PANEL_SHOWN, { ...artifactProps(ref), panel });
}

export function trackArtifactCopyWarningAnswered({ choice, copiedFrom = 'viewer_header', ...ref } = {}) {
  capture(EVENTS.ARTIFACT_COPY_WARNING_ANSWERED, { ...artifactProps(ref), choice, copied_from: copiedFrom });
}

export function trackArtifactDownloaded({ kind = 'file', format = '', exportFrom = '', copyAction = '', ...ref } = {}) {
  const props = { ...artifactProps(ref), kind };
  if ((kind === 'export' || kind === 'deck_export') && format) props.format = format;
  // Which of a deck's ways in it came from: share, header, download_menu,
  // open_menu. A deck's HTML page download from its menu carries it too.
  if (exportFrom) props.export_from = exportFrom;
  // For a PowerPoint or Google Slides copy: make, or download / open a finished one.
  if (kind === 'deck_export' && copyAction) props.copy_action = copyAction;
  capture(EVENTS.ARTIFACT_DOWNLOADED, props);
}

// Where the next task came from, when Home was opened by a console or website
// link. Held here rather than threaded through App's send path because the
// handoff is consumed in HomeView and the event fires in App; it attributes
// exactly one task and is then cleared. Ids and checked slugs only: never
// prompt text or the link itself.
// Bounded in time too: a task started long after the handoff, say after an
// afternoon spent in existing conversations, is not the one the link led to.
const ENTRY_ATTRIBUTION_TTL_MS = 30 * 60 * 1000;
let pendingEntryAttribution = null;

export function setEntryAttribution(entrySource, exampleId, placement, arrival) {
  pendingEntryAttribution = entrySource
    ? {
      entry_source: entrySource,
      example_id: exampleId || null,
      entry_placement: placement || null,
      arrival: arrivalProps(arrival),
      at: Date.now(),
    }
    : null;
}

// The console surface a handoff came from, as an event property, only when the
// link named one; absent rather than null so a missing placement reads as
// "not recorded", the same as before the console sent it.
const placementProps = (placement) => (placement ? { entry_placement: placement } : {});

// A website handoff's use case, start, landing page, campaign and ad content,
// as event properties. Only the values the link carried, each already checked
// by the handoff; absent rather than null, like entry_placement.
const ARRIVAL_PROPS = [
  ['useCase', 'entry_use_case'],
  ['start', 'entry_start'],
  ['landing', 'entry_landing'],
  ['campaign', 'entry_campaign'],
  ['content', 'entry_content'],
  ['via', 'entry_via'],
];
function arrivalProps(arrival) {
  const props = {};
  for (const [key, prop] of ARRIVAL_PROPS) {
    if (typeof arrival?.[key] === 'string' && arrival[key]) props[prop] = arrival[key];
  }
  return props;
}

// `exampleId` rides with a send whose start is only known when it goes out
// (the own-work mode a console link opened): set on arrival, it would also
// credit an unrelated task sent after the person left the mode.
export function trackAgentSessionStarted({ exampleId } = {}) {
  const pending = pendingEntryAttribution;
  pendingEntryAttribution = null;
  const fresh = pending && Date.now() - pending.at <= ENTRY_ATTRIBUTION_TTL_MS;
  capture(
    EVENTS.AGENT_SESSION_STARTED,
    fresh
      ? {
        entry_source: pending.entry_source,
        example_id: exampleId || pending.example_id,
        ...placementProps(pending.entry_placement),
        ...pending.arrival,
      }
      : {}
  );
}

// How the next new task is being started, for new_task_message_sent: the
// checklist and the app's own sends set it just before they send, and anything
// unset is the composer.
const START_VIA_TTL_MS = 60 * 1000;
let pendingStartVia = null;

export function setStartVia(via) {
  pendingStartVia = via ? { via, at: Date.now() } : null;
}

// Runs a send that starts a new task under a start label. The label is kept
// only if the send goes out: a refused one (answers false) or a failed one
// (throws) must not leave it for the next, unrelated message.
export async function sendWithStartVia(via, send) {
  setStartVia(via);
  try {
    const sent = await send();
    if (!sent) setStartVia(null);
    return sent;
  } catch (err) {
    setStartVia(null);
    throw err;
  }
}

export function trackOnboardingRowClicked(stepId) {
  capture(EVENTS.ONBOARDING_ROW_CLICKED, { step_id: stepId });
}

export function trackOnboardingStepCompleted(stepId, via) {
  capture(EVENTS.ONBOARDING_STEP_COMPLETED, { step_id: stepId, via });
}

const continueShownFor = new Set();

// The listed task's id, the key its events join turns on. A client placeholder
// (`tmp-…`, a task not yet saved) matches nothing on the server, so it is left out.
const continueConversationId = (taskId) => (
  typeof taskId === 'string' && taskId && !taskId.startsWith('tmp-') ? taskId : undefined
);

export function trackContinueShown(taskId, { state, ageDays = null } = {}) {
  if (!taskId || continueShownFor.has(taskId)) return;
  continueShownFor.add(taskId);
  capture(EVENTS.HOME_CONTINUE_SHOWN, {
    conversation_id: continueConversationId(taskId),
    state: state || 'unknown',
    age_days: Number.isInteger(ageDays) ? ageDays : null,
  });
}

export function trackContinueClicked(taskId, { state } = {}) {
  capture(EVENTS.HOME_CONTINUE_CLICKED, {
    conversation_id: continueConversationId(taskId), action: 'open', state: state || 'unknown',
  });
}

export function trackGalleryShown(how, { firstVisit = false, fromLink = false } = {}) {
  capture(EVENTS.HOME_GALLERY_SHOWN, { how, first_visit: firstVisit, from_link: fromLink });
}

export function trackGalleryClosed(how) {
  capture(EVENTS.HOME_GALLERY_CLOSED, { how });
}

export function trackGalleryExampleOpened(exampleId, from) {
  capture(EVENTS.HOME_GALLERY_EXAMPLE_OPENED, { example_id: exampleId, from });
}

export function trackGalleryExampleStarted(exampleId, sendsAtOnce) {
  capture(EVENTS.HOME_GALLERY_EXAMPLE_STARTED, { example_id: exampleId, sends_at_once: Boolean(sendsAtOnce) });
}

export function trackGalleryUseCaseOpened(useCase, from) {
  capture(EVENTS.HOME_GALLERY_USE_CASE_OPENED, { use_case: useCase, from });
}

export function trackGallerySearched(queryLength, results) {
  capture(EVENTS.HOME_GALLERY_SEARCHED, { query_length: queryLength, results });
}

export function trackGalleryUnavailable(reason) {
  capture(EVENTS.HOME_GALLERY_UNAVAILABLE, { reason });
}

export function trackUseCaseStartPicked(useCase, start, { fromLink = false, where = 'gallery' } = {}) {
  capture(EVENTS.USE_CASE_START_PICKED, { use_case: useCase, start, from_link: Boolean(fromLink), where });
}

export function trackExamplePicked(exampleId, list) {
  capture(EVENTS.EXAMPLE_PICKED, { example_id: exampleId, list });
}

/**
 * The first message of a new task, described but never quoted: what kind of
 * start it was (see classifyStart), how many files came with it, whether it
 * holds a link, and how long it is. `added_chars` is what the person added to a
 * start or example, a paste or details. Joined to the account's later turns
 * and visits, this is how a start is judged. Read before the session-start
 * event, which clears the console attribution this one uses. `taskMode` is
 * Home's note on a selected task mode and its instruction line (`modeMessage`):
 * only Home knows whether an example was placed, so it rides with the send.
 * `startVia` is a start label that rode with the send the same way, and wins
 * over one set with setStartVia.
 */
// The `via` of a task started from Home that a handoff opened.
const ENTRY_VIA = { console: 'console_link', site: 'site_link' };

export function trackNewTaskMessageSent({ text, attachments = 0, start, taskMode, startVia }) {
  const entry = pendingEntryAttribution && Date.now() - pendingEntryAttribution.at <= ENTRY_ATTRIBUTION_TTL_MS
    ? pendingEntryAttribution : null;
  const pending = pendingStartVia;
  pendingStartVia = null;
  const fresh = pending && Date.now() - pending.at <= START_VIA_TTL_MS;
  const via = startVia || (fresh ? pending.via : (ENTRY_VIA[entry?.entry_source] || 'composer'));
  const body = typeof text === 'string' ? text : '';
  const props = {
    start_kind: start?.start_kind || 'free_text',
    via,
    attachments,
    has_link: /\b(?:https?:\/\/|www\.)\S+/i.test(body),
    chars: body.length,
  };
  if (start?.example_id) props.example_id = start.example_id;
  if (start?.added_chars != null) props.added_chars = start.added_chars;
  if (taskMode) {
    props.task_mode = taskMode.task_mode;
    props.mode_line = taskMode.mode_line;
    props.example_placed = taskMode.example_placed;
  }
  Object.assign(props, placementProps(entry?.entry_placement), entry?.arrival);
  capture(EVENTS.NEW_TASK_MESSAGE_SENT, props);
}

// A console or website handoff's arrival: the Home composer is on screen and usable,
// with the sample in it (`prefilled`) or empty. Separate from the console's
// click, which only says the user asked to come here. `blocked` is the arrival
// that found the connect-a-provider panel instead of a composer; it is still
// recorded, once, so a person who never gets a composer is not read as never
// having arrived.
export function trackComposerReady(entrySource, exampleId, prefilled, placement, { blocked = false, arrival = null } = {}) {
  capture(EVENTS.COMPOSER_READY, {
    entry_source: entrySource,
    example_id: exampleId || null,
    prefilled: Boolean(prefilled),
    composer_blocked: Boolean(blocked),
    ...placementProps(placement),
    ...arrivalProps(arrival),
  });
}

// The key upgrade-intent signal: a turn was blocked on credits. Fired from the
// stream adapter on receipt of the failure (ENG-385). `reason` is the wire code
// that blocked the turn — a drained wallet (`token_limit`), a spent free
// allowance (`included_allowance_exhausted`, ENG-1537) or the legacy per-model
// credit denial (`model_access_denied`, ENG-1533), whose card used to be shown
// with no impression at all. One event with a `reason` rather than three events,
// so the impression count stays a single series and the once-per-receipt
// guarantee is not duplicated. Named `reason` to read consistently beside
// `trigger` on billing_opened and `outcome` on key_provisioning_refused.
// Historic events predate the property and carry no `reason`. What they mean
// depends on the window — see the discontinuity note on EVENTS.TOKEN_CAP_HIT
// before relabelling any of them.
export function trackTokenCapHit(reason) {
  capture(EVENTS.TOKEN_CAP_HIT, { reason: reason || 'token_limit' });
}

// Fired on every chat-stream turn that lands in an error state, so the rate is a
// measurable series instead of an anecdote. `event` is the same failure-meta
// object the error bubble renders from — pull whatever it carries rather than
// widening call sites just for telemetry. `code` defaults to 'unknown' (never
// dropped) so an event with no code is still countable; `model`/`provider_label`
// only ride along when the failure named one.
//
// `conversationId` is dropped when it's still the client-side placeholder a
// brand-new task starts under (`tmp-...` / `tmp-connect-...`, before the
// server's canonical id has been adopted) — sending it would look like a real
// id but can't be pinned to any server log, which is the whole point of
// carrying it.
export function trackTurnFailed(conversationId, event) {
  const isPlaceholderId = typeof conversationId === 'string' && conversationId.startsWith('tmp-');
  capture(EVENTS.CHAT_TURN_FAILED, {
    conversation_id: (conversationId && !isPlaceholderId) ? conversationId : undefined,
    code: event?.code || 'unknown',
    model: event?.model || undefined,
    provider_label: event?.provider_label || undefined,
    // The remote turn's own correlation id (cowork-server) — joins this row
    // to the server-side log line for the same turn.
    request_id: event?.request_id || undefined,
  });
}

// The desktop sent the user to the console billing page (ENG-1533). Fired at
// EVERY route there, so the count is the whole story rather than the paths
// someone remembered. `trigger` names the condition that sent them, because the
// causes have different fixes and probably different conversion rates:
//   token_limit               out of credits mid-turn; pairs with token_cap_hit
//   included_allowance_exhausted  the free allowance is spent, not the
//                             wallet; also pairs with token_cap_hit (ENG-1537)
//   window_allowance_exhausted  "Add funds" on a Plus or Pro plan whose window
//                             is used up (ENG-4186); pairs with token_cap_hit
//   model_not_in_tier         "Add funds" on a model the plan does not cover
//                             (ENG-4186); pairs with token_cap_hit. The
//                             upgrade on both cards is upgrade_clicked instead
//   balance_use_off           "Turn on balance use" on either plan stop when
//                             balance use beyond the plan is off (ENG-4707);
//                             opens Billing at that setting, not a top-up
//   free_serving_paused       free serving is paused for everyone by the
//                             daily spend fuse; NOT paired with token_cap_hit,
//                             because it is not this user's cap
//   budget_exceeded           a spending budget is used up; "View
//                             budgets" opens the Budgets tab. NOT paired with
//                             token_cap_hit: credits do not lift a budget
//   model_access_denied       legacy per-model credit denial (pre-wallet gateways)
//   model_disabled            legacy admin-disabled model; credits do not unlock it
//   key_provisioning_refused  MindsHub would not mint an LLM key on reconnect
//   connect_provider          "Start for free" on the connect-a-provider card
//                             (chat and home render the same card)
//   no_credits_notice         Settings, after a minds-cloud provider test came
//                             back wallet_empty or window_allowance_exhausted,
//                             or, from a sidecar that sends no reasons map at
//                             all, with any 402/429/credit/quota in the
//                             detail. A sidecar that sends the map and names
//                             no reason never records this.
//   allowance_used_notice     Settings, after a minds-cloud provider test came
//                             back included_allowance_exhausted
//   free_air_paused_notice    Settings, after a minds-cloud provider test hit
//                             the daily free spend fuse; not this user's cap
//   budget_notice             Settings, after a minds-cloud provider test came
//                             back budget_exceeded, or the hint under a current
//                             model the spent budget stops
//   locked_model_hint         Settings, the "<model> needs credits" hint under a
//                             model the wallet cannot pay for
//   nav                       the Billing & Usage item in the user menu
//
// `nav` is the one value that is NOT upgrade intent — nothing blocked that user,
// they went looking. It is recorded because it is a real route to the page, but
// a token_cap_hit -> billing_opened funnel MUST exclude it or the click-through
// rate is inflated by people checking their usage. PostHog will not do that for
// you; filter on trigger.
//
// Deliberately no impression event alongside any of this: token_cap_hit already
// fires once per receipt in the stream adapter, and an impression in the render
// path would re-fire on every paint.
//
// `workspaceMode` is 'code' when Code Mode sent them and omitted otherwise, so
// every existing chat-side series keeps its meaning.
// `kind` names which in-chat usage notice was clicked ('free_low', 'free_used',
// 'auto_top_up_failed'), so `usage_alert` can be split by notice.
export function trackBillingOpened(trigger, workspaceMode, kind) {
  // Every billing link passes here, so it is where the post-payment availability follow-up arms.
  startCreditsFlow();
  capture(EVENTS.BILLING_OPENED, {
    trigger: trigger || 'unknown',
    workspace_mode: workspaceMode || undefined,
    kind: kind || undefined,
  });
}

/* A plan upgrade was clicked: "Get Plus", "Upgrade to Pro" or "Upgrade".
   `placement` is the card or control that offered it, so conversion can be
   graded per placement; a click with none is sent as 'unknown'. It is not
   `surface`: capture() stamps `surface` with the client type on every event,
   over anything passed here. `start_surface` is the value the console link
   carries for the same placement (mindsUpgradeUrl), so a click joins to the
   subscription it led to; a placement outside UPGRADE_PLACEMENTS sends none,
   as its link carries none. `tier` is the plan offered and `from_tier` the
   plan the org is on. It opens the console's plan confirm dialog, so it arms
   the same post-payment availability follow-up as a billing link: a new plan
   unlocks models just as funds do. */
export function trackUpgradeClicked(placement, tier, fromTier) {
  startCreditsFlow();
  capture(EVENTS.UPGRADE_CLICKED, {
    placement: placement || 'unknown',
    start_surface: coworkStartSurface(placement) ?? undefined,
    tier: tier || undefined,
    from_tier: fromTier || undefined,
  });
}

// The usage gauge's panel: how often people open it, and what they do from
// it. `from` says which gauge opened it: the collapsed rail's ring or the wide
// sidebar's bar.
export function trackUsagePanelOpened({ mode, tier, tone, balancePays, reason, from }) {
  capture(EVENTS.USAGE_PANEL_OPENED, {
    mode,
    tier,
    tone,
    balance_pays: !!balancePays,
    reason: reason || undefined,
    from: from === 'sidebar' ? 'sidebar' : 'rail',
  });
}

export function trackUsagePanelAction(action, tier, from = 'panel') {
  capture(EVENTS.USAGE_PANEL_ACTION, { action, tier: tier || undefined, from: from === 'composer_banner' ? 'composer_banner' : 'panel' });
}

// The user menu's API keys and API docs links (ENG-4288). One event each
// rather than a shared one with a destination property, so each is a single
// filter in PostHog. Every click counts: these measure use, not reach.
export function trackMenuApiKeysClicked() {
  capture(EVENTS.MENU_API_KEYS_CLICKED);
}

export function trackMenuApiDocsClicked() {
  capture(EVENTS.MENU_API_DOCS_CLICKED);
}

// A new account reached Cowork web from a sign-up link (ENG-4288). `from` is
// where the sign-up started: 'desktop' for the desktop app, 'web' for Cowork
// web. Once per landing, since the landing marker is taken exactly once.
export function trackSignupLanded(from) {
  capture(EVENTS.SIGNUP_LANDED, { from: from === 'desktop' ? 'desktop' : 'web' });
}

// First switch into the Code workspace per launch, from any entry point. The
// denominator for Code Mode reach: a person who opens it and never starts a task
// is a different problem from one who never opens it. Once per launch rather
// than per switch, so someone toggling between Cowork and Code all day counts
// as one visit and code_task_started carries the depth of use.
let codeViewOpenedThisLaunch = false;
export function trackCodeViewOpened() {
  if (codeViewOpenedThisLaunch) return;
  codeViewOpenedThisLaunch = true;
  capture(EVENTS.CODE_VIEW_OPENED);
}

// A Code Mode task was created on the server. Fired on the create response, not
// the click, so a refused create is not counted as a start. Everything here is
// read from the created session, which is what actually ran, rather than from
// the draft. No path, repo name or prompt: those identify a customer's code.
// `attachmentCount` comes from the request, since the session does not echo
// attachments back; a fork has none of its own and leaves it out.
export function trackCodeTaskStarted(session, { origin = 'new', attachmentCount } = {}) {
  if (!session?.id) return;
  capture(EVENTS.CODE_TASK_STARTED, {
    task_id: session.id,
    origin,
    engine_id: session.engine_id || 'unknown',
    model: session.model || 'unknown',
    reasoning_effort: session.reasoning_effort || undefined,
    permission_mode: session.permission_mode || undefined,
    task_mode: session.task_mode || 'build',
    workspace_kind: session.workspace_kind || 'unknown',
    // Absent before the server recorded modes; those tasks were all isolated.
    workspace_mode: session.workspace_mode || 'worktree',
    in_project: Boolean(session.project_id),
    computer_is_local: session.computer_is_local !== false,
    attachment_count: typeof attachmentCount === 'number' ? attachmentCount : undefined,
    source_context_count: Array.isArray(session.source_contexts) ? session.source_contexts.length : 0,
  });
}

// A Code Mode create or fork was refused. `code` is the server's
// X-MindsHub-Error-Code when it named one, else 'unknown'; `status` is the HTTP
// status, absent for a client-side failure such as a timeout.
export function trackCodeTaskStartFailed(origin, input, reason) {
  capture(EVENTS.CODE_TASK_START_FAILED, {
    origin: origin || 'new',
    engine_id: input?.engineId || undefined,
    model: input?.model || undefined,
    in_project: input ? Boolean(input.projectId) : undefined,
    code: (reason && typeof reason.code === 'string' && reason.code) || 'unknown',
    status: reason && typeof reason.status === 'number' ? reason.status : undefined,
  });
}

// Compare Models, from first open to Continue: who finds it, which model pairs
// people try, whether the cheaper side wins or ties, and whether a comparison
// turns into a real task. Model ids, counts and costs only, never a prompt or
// a title. `cost` is comparisonCostProps(usage) from lib/compareSides.
let compareViewOpenedThisLaunch = false;
export function trackCompareViewOpened() {
  if (compareViewOpenedThisLaunch) return;
  compareViewOpenedThisLaunch = true;
  capture(EVENTS.COMPARE_VIEW_OPENED);
}

// Cowork's own screens: who opens them and who does their main thing there.
// The once-per-launch views share one set, cleared on an account switch.
const viewsOpenedThisLaunch = new Set();
const VIEW_OPENED_EVENTS = {
  projects: EVENTS.PROJECTS_VIEW_OPENED,
  scheduled: EVENTS.SCHEDULED_VIEW_OPENED,
  // One task's page, which the sidebar and Recents open without the list.
  'schedule-detail': EVENTS.SCHEDULED_VIEW_OPENED,
  artifacts: EVENTS.ARTIFACTS_VIEW_OPENED,
};
export function trackViewOpened(route) {
  const event = VIEW_OPENED_EVENTS[route];
  if (!event || viewsOpenedThisLaunch.has(event)) return;
  viewsOpenedThisLaunch.add(event);
  capture(event);
}

const PROJECT_CREATED_FROM = new Set(['projects_page', 'composer', 'move', 'voice_call', 'code_view']);
export function trackProjectCreated({ from, fileCount = 0, hasInstructions = false, ownFolder = false } = {}) {
  capture(EVENTS.PROJECT_CREATED, {
    from: PROJECT_CREATED_FROM.has(from) ? from : 'other',
    file_count: Number.isFinite(fileCount) ? fileCount : 0,
    has_instructions: !!hasInstructions,
    own_folder: !!ownFolder,
  });
}

const SCHEDULE_CREATED_FROM = new Set(['scheduled_page', 'answer']);
// The server's Cadence values (cowork-server schemas/schedules.py).
const SCHEDULE_CADENCES = new Set(['once', 'every_15_minutes', 'every_30_minutes', 'hourly', 'daily', 'weekdays', 'weekly', 'monthly']);
export function trackScheduleCreated({ from, cadence } = {}) {
  capture(EVENTS.SCHEDULE_CREATED, {
    from: SCHEDULE_CREATED_FROM.has(from) ? from : 'other',
    cadence: SCHEDULE_CADENCES.has(cadence) ? cadence : 'other',
  });
}

const SETTINGS_OPENED_FROM = new Set(['nav', 'link', 'server_help', 'usage']);
export function trackSettingsOpened({ section, from } = {}) {
  capture(EVENTS.SETTINGS_OPENED, {
    section: section || 'list',
    from: SETTINGS_OPENED_FROM.has(from) ? from : 'other',
  });
}

export function trackSettingsSectionViewed(section) {
  if (!section) return;
  capture(EVENTS.SETTINGS_SECTION_VIEWED, { section });
}

// One event per key. `keys` are setting names from the app's own settings
// model; a value is never read here.
export function trackSettingsChanged(section, keys) {
  for (const setting of new Set(keys || [])) {
    if (typeof setting !== 'string' || !setting) continue;
    capture(EVENTS.SETTING_CHANGED, { section: section || 'unknown', setting });
  }
}

const TASK_OPENED_FROM = new Set(['sidebar', 'home', 'tasks_page', 'project', 'search', 'artifact', 'schedule_run', 'notification', 'voice_call']);
export function trackTaskOpened(from) {
  capture(EVENTS.TASK_OPENED, { from: TASK_OPENED_FROM.has(from) ? from : 'other' });
}

export function trackComparisonStarted(comparison, { fileCount = 0 } = {}) {
  if (!comparison?.id) return;
  const [a, b] = comparison.sides || [];
  capture(EVENTS.COMPARISON_STARTED, {
    comparison_id: comparison.id,
    model_a: a?.model || 'unknown',
    model_b: b?.model || 'unknown',
    effort_a: a?.reasoningEffort || undefined,
    effort_b: b?.reasoningEffort || undefined,
    from_project: Boolean(comparison.sourceProjectId),
    file_count: fileCount,
  });
}

// Mid-task messages (ENG-4194). Ids and reasons only, never the text.
export function trackAddonAdded(decidedBy, via) {
  capture(EVENTS.ADDON_ADDED, { decided_by: decidedBy === 'user' ? 'user' : 'jev', via: via === 'queue' ? 'queue' : 'send' });
}

// Reasons are reported from a fixed list: the server's own reason strings are
// not ours to forward as-is, and anything new reads as 'unknown'.
const ADDON_QUEUED_REASONS = new Set([
  // The app's own.
  'empty', 'attachments', 'no_conversation', 'no_live_stream', 'turn_ending',
  'not_found', 'unsupported', 'timeout', 'error', 'returned',
  // The server's `queued` reasons.
  'jev', 'next_task', 'low_confidence', 'new_request', 'jev_off', 'jev_error', 'jev_timeout',
  'too_many', 'too_large', 'rate_limited', 'busy', 'internal', 'redis_error', 'pod_timeout',
]);
const ADDON_OVERRIDE_OUTCOMES = new Set([
  'added', 'withdrawn', 'already_read', ...ADDON_QUEUED_REASONS,
]);

const allowed = (value, list) => (list.has(value) ? value : 'unknown');

export function trackAddonQueued(reason) {
  capture(EVENTS.ADDON_QUEUED, { reason: allowed(reason, ADDON_QUEUED_REASONS) });
}

export function trackAddonOverridden(direction, outcome, decidedBy) {
  capture(EVENTS.ADDON_OVERRIDDEN, {
    direction: direction === 'to_task' ? 'to_task' : 'to_queue',
    outcome: allowed(outcome, ADDON_OVERRIDE_OUTCOMES),
    ...(decidedBy ? { decided_by: decidedBy === 'user' ? 'user' : 'jev' } : {}),
  });
}

export function trackComparisonFollowUpSent(comparisonId, target, turnIndex) {
  if (!comparisonId) return;
  capture(EVENTS.COMPARISON_FOLLOW_UP_SENT, { comparison_id: comparisonId, target, turn_index: turnIndex });
}

export function trackComparisonVerdictRecorded(comparisonId, { turnIndex, winner, models = {}, changed = false, cost = {} }) {
  if (!comparisonId) return;
  const picked = winner === 'a' || winner === 'b';
  capture(EVENTS.COMPARISON_VERDICT_RECORDED, {
    comparison_id: comparisonId,
    turn_index: turnIndex,
    winner,
    winner_model: picked ? models[winner] : undefined,
    other_model: picked ? models[winner === 'a' ? 'b' : 'a'] : undefined,
    changed,
    ...cost,
    cheaper_won: picked && cost.cheaper_side && cost.cheaper_side !== 'same' ? cost.cheaper_side === winner : undefined,
  });
}

export function trackComparisonContinued(comparisonId, { side, models = {}, turns, carriedAll, verdict = null, cost = {} }) {
  if (!comparisonId) return;
  capture(EVENTS.COMPARISON_CONTINUED, {
    comparison_id: comparisonId,
    side,
    model: models[side],
    other_model: models[side === 'a' ? 'b' : 'a'],
    turns,
    carried_all: carriedAll,
    chose_winner: verdict === 'a' || verdict === 'b' ? verdict === side : undefined,
    ...cost,
    chose_cheaper: cost.cheaper_side && cost.cheaper_side !== 'same' ? cost.cheaper_side === side : undefined,
  });
}

// MindsHub declined to provision an LLM key (ENG-1533) — the earliest point a
// user can be blocked from working at all. The refusal is detected in the main
// process, but `outcome` is only knowable in the renderer, so this fires there:
//   byok_offered    first run — routed to Bring Your Own Key, no paywall shown
//   billing_opened  reconnect — sent to the console billing page
//   unhandled       SSO sign-in — the result is not acted on, so the user lands
//                   with no working key, no BYOK route and no message
// Its own event rather than a `billing_opened` trigger because on the commonest
// path (first run) no paywall is shown at all; the fork is the measurement.
export function trackKeyProvisioningRefused(outcome) {
  capture(EVENTS.KEY_PROVISIONING_REFUSED, { outcome: outcome || 'unknown' });
}

// The active organization is one value per account, shared by every surface the
// person is signed in to, so a page can load into one nobody here picked. This
// counts those loads. Kinds only: the organization itself is already a person
// property, and the question is how often a session starts in the wrong kind.
export function trackOrganizationChanged({ fromKind, toKind, cause } = {}) {
  capture(EVENTS.ORGANIZATION_CHANGED, {
    from_kind: fromKind,
    to_kind: toKind,
    cause: cause || 'outside_app',
  });
}

// Once per user (ENG-501). Mark the localStorage flag only after the event is
// actually delivered (mirrors trackAppInstalled), otherwise an offline first
// query sets the flag, fails to send, and is lost forever. If localStorage is
// unavailable we can't dedupe, so we fire and accept possible duplicates.
const FIRST_QUERY_STORAGE_KEY = 'mdb_first_query_sent';
// Share one delivery attempt across rapid calls; clear after it settles so a
// failed send can still retry on the next query.
let firstQueryInFlight = null;
export function trackFirstQuery() {
  let storageOk = true;
  try {
    if (localStorage.getItem(FIRST_QUERY_STORAGE_KEY)) return Promise.resolve();
  } catch {
    storageOk = false;
  }
  if (firstQueryInFlight) return firstQueryInFlight;
  firstQueryInFlight = capture(EVENTS.FIRST_QUERY)
    .then((sent) => {
      if (sent && storageOk) {
        try {
          localStorage.setItem(FIRST_QUERY_STORAGE_KEY, '1');
        } catch {
          /* best effort */
        }
      }
    })
    .finally(() => {
      firstQueryInFlight = null;
    });
  return firstQueryInFlight;
}

// Map a first query's terminal state to a first_response (outcome, reason), or
// null when there's nothing to record. Pure so it's unit-tested here, not in the
// React send handlers (ENG-736):
//   - failed turn → error (wire code, else config_required for auth, else unknown)
//   - no completion observed → null: outcome unknown, let the next query settle it
//   - completed turn → success, whatever its text (empty is fine, e.g. artifact-only)
export function classifyFirstResponse({ failed = false, completed = false, code, isConfigError = false } = {}) {
  if (failed) {
    return { outcome: 'error', reason: code || (isConfigError ? 'config_required' : 'unknown') };
  }
  if (!completed) return null;
  return { outcome: 'success', reason: undefined };
}

// The activation gate (ENG-736). first_query fires when a first message is sent;
// this fires when it reaches a terminal outcome, so the funnel counts activation
// only on a real answer and can see why one failed. On error, `reason` carries
// the failure code (e.g. model_access_denied) so a failed cohort reads as broken,
// not as weak interest. Once per user; same deliver-then-mark discipline as
// trackFirstQuery so a dropped send can retry.
const FIRST_RESPONSE_STORAGE_KEY = 'mdb_first_response_tracked';
let firstResponseInFlight = null;
export function trackFirstResponse(outcome, reason) {
  let storageOk = true;
  try {
    if (localStorage.getItem(FIRST_RESPONSE_STORAGE_KEY)) return Promise.resolve();
  } catch {
    storageOk = false;
  }
  if (firstResponseInFlight) return firstResponseInFlight;
  // reason is only meaningful on failure; undefined is dropped by JSON.stringify.
  firstResponseInFlight = capture(EVENTS.FIRST_RESPONSE, {
    outcome: outcome === 'success' ? 'success' : 'error',
    reason: outcome === 'success' ? undefined : reason || 'unknown',
  })
    .then((sent) => {
      if (sent && storageOk) {
        try {
          localStorage.setItem(FIRST_RESPONSE_STORAGE_KEY, '1');
        } catch {
          /* best effort */
        }
      }
    })
    .finally(() => {
      firstResponseInFlight = null;
    });
  return firstResponseInFlight;
}

// Desktop app installed, fired once per install on the first healthy launch.
// Captured even before sign-in (under the anonymous device id) so the install
// is recorded at true install time and merged into the account on first login.
// A localStorage marker keeps it idempotent across restarts.
const APP_INSTALLED_KEY = 'cowork_app_installed_tracked';
export async function trackAppInstalled() {
  if (!host.isElectron) return;
  try {
    if (window.localStorage.getItem(APP_INSTALLED_KEY) === '1') return;
  } catch {
    // localStorage unavailable: skip rather than risk repeat sends.
    return;
  }
  // Mark only after delivery: capture() self-gates on identity/CI and resolves
  // false on a transient network failure, so a failed first-launch send won't
  // permanently suppress the install event.
  const sent = await capture(EVENTS.APP_INSTALLED);
  if (!sent) return;
  try { window.localStorage.setItem(APP_INSTALLED_KEY, '1'); } catch { /* best effort */ }
}

// Boot-screen resolution (ENG-921): fires once per launch, before sign-in, with
// the chosen `target` and the local-server install state. It's the only signal
// in the install -> server-ready stretch — app_installed is gated on a healthy
// server, so a user who stalls before then is otherwise invisible. Install state
// is logged independent of `target` so a routing regression (ENG-918: server
// missing, shown 'auth') stays visible. Desktop-only; per-launch, not deduped.
export async function trackBootScreenResolved(target) {
  if (!host.isElectron) return;
  let status;
  try {
    status = await host.checkInstall();
  } catch {
    // Couldn't even check install state — record it as unknown (false) rather
    // than drop the event; "the check failed at boot" is itself a first-run
    // signal worth seeing.
    status = null;
  }
  // app_version is the OTA UI bundle, not the shell.
  let version = null;
  try {
    version = await host.getVersionInfo();
  } catch { /* older shell: send without it */ }
  await capture(EVENTS.BOOT_SCREEN_RESOLVED, {
    target,
    anton_installed: Boolean(status?.antonInstalled),
    server_deps_ready: Boolean(status?.serverDepsReady),
    build_kind: version?.buildKind ?? null,
    shell_version: version?.app || null,
    // The running UI bundle, named explicitly beside the shell so a per-layer
    // adoption chart reads off this one event. Same value as app_version.
    ui_version: APP_VERSION || null,
    // Null when the sidecar is not up yet (a boot that lands on 'auth').
    server_version: await readServerVersion(),
  });
}

// The sidecar's version from /health, bounded and best-effort. api.js imports
// this module, so it is loaded lazily here rather than at the top.
async function readServerVersion() {
  try {
    const { fetchHealth } = await import('../api');
    const health = await fetchHealth({ timeoutMs: 3000 });
    return health?.server_version || null;
  } catch {
    return null;
  }
}

/** One journaled UI/server update outcome (src/main/update-journal.ts).
 *  Resolves true only when PostHog took it, so the drain can ack it. The
 *  journal id is the event's uuid, so a resend after a lost ack is one event,
 *  and the outcome's own time is the event's, so a late send counts on the
 *  day the update happened. */
export function trackUpdatePhase(entry) {
  if (!host.isElectron || !entry) return Promise.resolve(false);
  return capture(EVENTS.UPDATE_PHASE, {
    channel: entry.channel,
    phase: entry.phase,
    from: entry.from ?? null,
    to: entry.to ?? null,
    error_code: entry.errorCode ?? null,
    trigger: entry.trigger ?? null,
    duration_ms: entry.durationMs ?? null,
    build_kind: entry.buildKind ?? null,
    // Server channel: which component the versions name (an anton-only
    // release shares cowork-server's number), and whether the move was the
    // stream repair, whatever its outcome.
    component: entry.component ?? null,
    repair: Boolean(entry.repair),
    journal_id: entry.id,
    journaled_at: entry.at ?? null,
  }, { uuid: entry.id, timestamp: entry.at });
}

// Update outcomes happen in main and the window reloads mid-apply, so main
// journals them and this renderer reports them on boot: one event per entry,
// then an ack for the ones PostHog took. The rest stay in the journal for the
// next launch (main leases them briefly so a reload mid-drain does not send
// them twice, and the stable uuid dedupes a resend whose ack was lost). Runs
// once per renderer; a reload is a fresh renderer.
let journalDrained = false;
export async function drainUpdateJournal() {
  if (!host.isElectron || journalDrained) return;
  journalDrained = true;
  let entries;
  try {
    entries = await host.drainUpdateJournal();
  } catch {
    return;
  }
  const delivered = [];
  for (const entry of entries ?? []) {
    if (!entry?.id) continue;
    // One at a time: the journal is small, and a burst would race the identity
    // resolution every capture waits on.
    if (await trackUpdatePhase(entry).catch(() => false)) delivered.push(entry.id);
  }
  if (delivered.length === 0) return;
  try {
    await host.ackUpdateJournal(delivered);
  } catch { /* unacked entries are re-sent next launch under the same uuid */ }
}

// Auto mode skips `available`, so `downloading` counts as it. An install on quit
// shows up only as the next launch's `relaunched`. Sent milestones are kept in
// sessionStorage so reloads don't resend them.
const SHELL_UPDATE_MILESTONES = ['available', 'ready-to-install', 'installing', 'failed'];
const SHELL_UPDATE_SENT_KEY = 'cowork_shell_update_milestones_sent';

function claimShellUpdateMilestone(key) {
  try {
    const sent = JSON.parse(window.sessionStorage.getItem(SHELL_UPDATE_SENT_KEY) || '[]');
    if (sent.includes(key)) return false;
    window.sessionStorage.setItem(SHELL_UPDATE_SENT_KEY, JSON.stringify([...sent, key]));
  } catch { /* a resend beats a drop */ }
  return true;
}

export function trackShellUpdatePhase(snapshot) {
  if (!host.isElectron || !snapshot) return;
  const base = { channel: snapshot.channel, mode: snapshot.mode };
  const install = snapshot.lastInstall;
  if (install && claimShellUpdateMilestone(`relaunched|${install.expected}`)) {
    void capture(EVENTS.SHELL_UPDATE_PHASE, {
      ...base,
      phase: 'relaunched',
      current_version: install.version,
      target_version: install.expected,
      error_code: install.applied ? null : 'install-not-applied',
      install_source: install.source ?? null,
    });
  }
  const phase = snapshot.phase === 'downloading' ? 'available' : snapshot.phase;
  // install-not-applied is the relaunch verdict above, not a separate failure.
  if (!SHELL_UPDATE_MILESTONES.includes(phase) || snapshot.errorCode === 'install-not-applied') return;
  if (!claimShellUpdateMilestone([phase, snapshot.targetVersion, snapshot.errorCode].join('|'))) return;
  void capture(EVENTS.SHELL_UPDATE_PHASE, {
    ...base,
    phase,
    trigger: snapshot.trigger ?? null,
    // 'boot' is the launch-time install of a stranded download (ENG-2764);
    // 'user' is a Restart click. Null outside the installing milestone.
    install_source: phase === 'installing' ? (snapshot.installSource ?? null) : null,
    current_version: snapshot.currentVersion || null,
    target_version: snapshot.targetVersion ?? null,
    error_code: snapshot.errorCode ?? null,
    recoverable: snapshot.phase === 'failed' ? Boolean(snapshot.recoverable) : null,
  });
}

// Reset per-device analytics identity on sign-out (ENG-537 review note). A
// different account signing in on the same machine then starts from a fresh
// anonymous device id and merges cleanly; otherwise PostHog refuses to re-merge
// the already-claimed device id into the second account, and pre-login events
// attribute to the shared device. The install marker is deliberately NOT
// cleared: the machine is still installed, so app_installed must not re-fire
// (installs are counted per device, once).
export function resetDeviceIdentity() {
  forgetIdentity();
  identity.deviceId = null;
  identity.distinctId = null;
  identity.cacheExpiry = 0;
  mergeInFlight.clear();
  // The next account's first Code visit is its own.
  codeViewOpenedThisLaunch = false;
  compareViewOpenedThisLaunch = false;
  viewsOpenedThisLaunch.clear();
  try {
    window.localStorage.removeItem(DEVICE_ID_KEY);
    window.localStorage.removeItem(IDENTITY_MERGED_KEY);
  } catch {
    /* localStorage unavailable: the in-memory reset above still applies */
  }
}

// Once per answer per app run: a re-render or a remount of the same answer
// does not count as showing it again.
const nextStepsShownFor = new Set();

export function trackNextStepsShown(answerKey, { resultKind, steps } = {}) {
  if (!answerKey || nextStepsShownFor.has(answerKey) || !steps?.length) return;
  nextStepsShownFor.add(answerKey);
  capture(EVENTS.NEXT_STEPS_SHOWN, { result_kind: resultKind || 'other', steps: [...steps] });
}

export function trackNextStepClicked({ step, resultKind, position } = {}) {
  capture(EVENTS.NEXT_STEP_CLICKED, {
    step: step || 'unknown',
    result_kind: resultKind || 'other',
    position: Number.isInteger(position) ? position : null,
  });
}

export function trackDesktopOfferShown({ feature, entry, connectorId = null, offer = 'download' } = {}) {
  capture(EVENTS.DESKTOP_OFFER_SHOWN, {
    feature: feature || 'unknown',
    entry: entry || 'unknown',
    ...(connectorId ? { connector_id: connectorId } : {}),
    offer,
  });
}

export function trackDesktopOfferDownloadClicked({ feature, entry, connectorId = null } = {}) {
  capture(EVENTS.DESKTOP_OFFER_DOWNLOAD_CLICKED, {
    feature: feature || 'unknown',
    entry: entry || 'unknown',
    ...(connectorId ? { connector_id: connectorId } : {}),
    from: DESKTOP_DOWNLOAD_FROM[feature] || 'cowork-web',
  });
}
