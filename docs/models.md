# Model availability and usage limits

## A model that can't run right now is not selectable

MindsHub's `/v1/models` marks each model with whether it can run for the org
right now: a paid model on a drained wallet, any model once a free org has spent
its free allowance, or a model an org admin's model rule blocks, arrives as
`enabled: false`. That map reaches the renderer as `settings.modelEnabled`, and
`isModelLocked` (`lib/modelCatalog.ts`) is the single definition both pickers
read, so the Settings rows and the composer's menu can never disagree about what
a user may choose.

A locked model renders **visible, tagged "Needs credits", disabled, and
carrying an "Add credits" button**. It stays on screen so the model is still
discoverable, and the button is what keeps the row from naming an action it does
not offer: once the row is closed off it is no longer a click target, so a tag
and a tooltip would leave a user told to add credits with nowhere to do it.
`ModelSelect` attaches that button from the option's `locked` flag, so Settings
and the composer cannot end up offering different ways out.

Settings additionally puts a "Top up your balance" link under the picker, but
only when the **current** model is locked — the stranded-pin case, where the
wallet drained under a model already saved. It says nothing about a row the user
is merely looking at, which is why the button on the row is the general answer
and the hint is the specific one.

An admin's model rule is the one reason money cannot fix, so it is told apart.
MindsHub sends each disabled row's `disabled_reason`, and cowork-server relays it
from the MindsHub listing only (never a custom endpoint) as
`modelDisabledReasons`. A row whose reason is `model_restricted` renders
**disabled and tagged "Restricted"**, with the tooltip "An admin in your
organization restricted this model.", and is never `locked`, so it carries no
"Add credits" button. `unavailableModelFields` in `lib/modelCatalog.ts` builds
the row fields for both pickers, so they cannot drift. The Settings hint under a
restricted current model names the admin and has no billing link, and Code
Mode's new-task check says "An admin restricted this model. Choose another
model." A server too old to send reasons leaves every disabled row on "Needs
credits", exactly as before. cowork-server relays any non-empty reason string,
so `knownModelDisabledReasons` keeps only `model_restricted`, `wallet_empty`,
`included_allowance_exhausted` and `budget_exceeded`: a row with any other reason
reads as having none, and shows "Needs credits". `mergeRecommendedModels` replaces the reason map
whenever it replaces `modelEnabled` and keeps it whenever it keeps that map, so
a reason never outlives the enabled map it described.
A row whose reason is `budget_exceeded` (a spending budget is used up)
renders disabled and tagged "Budget reached", also never `locked`: credits do not
raise a budget. The Settings hint under such a current model links to the
console's Budgets tab instead.

Why it is not merely tagged: `cowork-server` resolves a stored model it knows
the gateway will deny into an affordable one instead, so allowing the pick meant
the turn ran a different model from the one the picker named. The user was told
one model wrote their code while another did. The stored choice is never
rewritten, so the moment the balance goes positive the original pick resolves
again with nothing to re-select.

Availability is re-read whenever either picker opens, so a top-up made in a
browser unlocks the rows on the next open rather than after a restart. A failed
refresh keeps the map already held, and a model the map does not mention counts
as available, so a degraded response can never empty a picker.

The settings load fills the composer's MindsHub model list. When the server's MindsHub listing is slow or fails, the list comes back empty, or holds the ids the server stored at its last good listing, without labels, effort levels or grouping. The server marks that second case with `"mindsCatalog": "stored"` on `GET /settings/recommended-models`, and the app reads a missing marker as live. Where MindsHub is configured (always on the hosted web app, and elsewhere when `/health` names MindsHub as the ready planning provider), the app retries the MindsHub listing while the list is empty or stored: after 2, 5, 10 and 20 seconds, then every 30 seconds while the app is visible, and at once when the window regains focus or the app becomes visible, unless a retry ran in the last 2 seconds (`hooks/useModelListRetry.js`). A stored list shows the picker as usual while the retries run.

While the list is empty, the composer's model pill reads "Loading models" with a spinner. Once the fourth retry has failed, 37 seconds into a visible wait (the sum of the four backoff delays), the pill reads "Couldn't load models" with no spinner, and its tooltip points to the provider in Settings. The 30-second retries go on, so the list still fills in by itself. A click on either pill retries the MindsHub listing alone, at once or at the end of the 5-second window the availability refresher keeps between requests. A screen reader hears "Models loaded" when the list arrives, and focus on the pill moves to the model picker that replaces it. With no provider configured, the pill still opens Settings.

## The app says how much is left before a task stops

The app reads `GET /hub/usage/` on the sidecar every 30 seconds while signed in,
and again whenever the window regains focus, so a top-up made in a browser shows
up without a relaunch. `useHubUsage` holds the answer. One read carries the free
allowance, the paid balance, auto top up state and credit spend for the period.
`reachable: false` is the resting state, so every surface renders exactly as it
did before this existed until the sidecar says otherwise. A sidecar too old to
serve the route answers 404, which reads as unreachable and paints nothing.

`deriveComposerWarning` in `lib/usageWarnings.ts` turns that read into at most one
notice, and it is the only thing that decides which. The notice sits above the
composer rather than in the conversation, so it is in view when the next task
starts and never becomes part of the task history. `usageTransitions` handles the
other half: when the free tokens cross a step of the low band, run out, or auto
top up fails while a task is streaming, `ChatView` drops a card into the timeline
instead, because that turn is still running and the person has not come back to
the composer yet. It reads the same BYOK gate the bar does, so a task billing
someone else's key never hears about these tokens.

Which resource the warning names depends on what the next turn will spend.
Without a paid plan, an explicit MindsHub Air pick runs on the free allowance,
and so does an explicit pick the Free tier covers, one whose `coveredByTier` is
`free`. Without a paid plan, any other explicit pick, including one whose
coverage is unknown, only ever bills the balance. The router can land on either,
so both matter for it. On Plus or Pro no pick spends a free allowance: auth
serves the plan's own windows in the same fields, so `usageTransitions` sends no
free-allowance notice there, and `freeAllowanceState` gives the stopped-task
cards no figure to speak from. The two resources are always named apart. "Out of
tokens" on its own is never one of the outputs.

When nothing is wrong, the bar still says where the free grant stands: "3.4M of
5M free tokens left. Resets on Oct 1." A warning a person first meets at 20% left
is a warning they cannot plan around, and the grant is the only conversion moment
the product has, so it is not left to a blank space. The standing figure is
neutral rather than amber and carries no close button. An uncapped grant has
nothing to count down and gets no figure. A BYOK user, a signed-out one and an
unreachable sidecar get nothing, exactly as before. An empty balance is named
here too, in the same words the warning uses, because it is true and actionable
from the moment it empties rather than from the moment the grant crosses 20%.
The tone stays neutral: while the grant can still pay, nothing is blocked.

An explicit pick that only bills the balance cannot spend the grant, so it gets
no figure, but the bar's height is reserved with a hidden copy of it. Otherwise
switching picks moved the whole composer up and down, and for a free user the
healthy state is the state they are in nearly all month.

Announcing is a separate, permanently mounted `sr-only` region rather than a role
on the bar. `aria-live` announces content CHANGES, so a region has to be in the
DOM and empty first; since the bar is now on screen all month, adding a role to
it when a warning arrives would only be promoting a node that is already there,
and the warning would be silent. The region is polite rather than assertive, and
a standing figure puts nothing in it, so nothing is read out on a poll that only
moves the number.

Closing a notice hides it per dismissal key, not forever. A "low" state is a band
the resource sits in the whole way down, so keying on the kind alone would let one
close hide the last warning until the resource emptied. Both low states carry a
stepped key instead, from `balanceDismissStep` and `freeDismissStep`, so a close
holds for the step it was made in and the next step down asks again. The free
grant's steps are 20%, 10% and 5% remaining, and 20% is also the band's own edge,
so a task that runs from healthy into the band crosses a mark like any other.
That is what lets `usageTransitions` report a crossing mid-task rather than only
reporting the tokens being gone. Every dismissal is forgotten once usage is
healthy, and a standing figure never counts as something to forget. Dismissals are
kept per organization (`useUsageBarDismiss({ scope })`), so closing a warning in one
organization never hides it in another, whose allowance and balance are its own.
Compare's credit notice shares the same store, keys and scope.

Closing the free warning steps down to the standing figure, never to nothing. The
close button means stop shouting, not hide the number, and 20% left is where the
number is worth most. The warning carries that figure with it as `whenDismissed`,
so one place decides what the bar says at rest.

The free grant's 20% line is the console's 80%-used line read from the other side.
`FREE_TOKENS_LOW_FRACTION` is the one place it is written, and Settings reads the
same constant, so the meter's warning tint cannot drift from the bar.

Money moves in the console, never here. Each action opens a console URL through
`usageActionUrl`, except View usage, which opens Settings > Usage wherever the
surface can open Settings (the chat, home and project composers), and the console
elsewhere. A billing owner lands on the form itself: add credits for "Add
funds", the automatic tab for "Set up auto top up". Anyone else gets the billing
page, because every wallet control the console offers is owner-only and a member
following a deep link would reach a dialog they cannot submit.

Each Get Plus or Upgrade control opens the console's plan confirmation through `useUpgradeOffer`, with `?upgrade=<tier>&start_surface=cowork_<placement>` on the link. The same click records `upgrade_clicked` with `placement`, `start_surface`, `tier` and `from_tier`, and `surface` stays `desktop` or `web`, as on every event. The placements live in `UPGRADE_PLACEMENTS` in `src/renderer/lib/startSurface.ts`. A placement outside that list gets no start surface on the link or the event, and a click with no placement records `placement: 'unknown'`. The Manage link and the Add funds and auto top up links carry no start surface.

The left rail carries a usage gauge (`components/usage/UsageGauge.jsx`), decided
by `deriveUsageGauge` in `lib/usageGauge.js`. Collapsed, it is a ring showing the
limit closest to running out; in the wide sidebar it is a bar above the account
row. Each shows a share left and, once a limit is at 20% or less, when more is
available. The limits refresh continuously (usage stops counting 5 hours or 7 days
after it happens), so the time is when room starts to come back, never a full
refill. While the balance pays for the next task (a model the allowance does not
cover, a used-up limit the balance carries on past, or an account with no
allowance), the ring carries a "$" badge, or shows a coin alone when there are no
limits to draw. Colour means the next task is likely to stop, as the banners do:
amber at 20% or less and red at 10% or less only when nothing would take over.
Either gauge opens a panel with what pays, the limits, the balance, the plan offer
for a personal organization's owner, and Manage usage, which opens Settings >
Usage. The pick the gauge reads is App's `currentTaskModel`, passed through
`HubUsageContext` as `model` and `coveredByTier`. Free's two windows come from
auth's `plan.windows`; an older auth sends none and the gauge shows Free's one
figure. `usage_panel_opened` and `usage_panel_action` count opens and actions.
Open `/usage-gauge-fixture.html` under `npm run dev:renderer` for every state,
with `?theme=dark` for the dark pass.

Settings carries the same figures under Usage, on desktop and on the hosted web
build alike: the free grant with its reset date, the balance, the spend for the
period and auto top up state. The web nav drops the sections a hosted user cannot
act on, and Usage is not one of them. It reads the route both hosts already call
and every control opens the console in a browser, so hiding it left a hosted free
user with nowhere to see the grant at all.

To see the notices without an account near its limits, run `npm run dev:renderer`
and open `/usage-bar-fixture.html`. It renders every state from the real
`deriveComposerWarning`, so the copy on the page is the copy a user sees. Add
`?theme=dark` for the dark pass. Each case carries an `id` off its label, so a
screenshot run can crop to one state rather than a page too tall to read.

A task that stops on a billing limit gets a card in its timeline, and the card names the limit that fired. The drained-wallet card (`token_limit`) reads the same usage view through `freeAllowanceState` in `lib/usageWarnings.ts`, and stops speaking from it once that view shows a wallet that can pay (a balance `isBalanceEmpty` does not flag): the card stays in the task, and the view describes the account as it is now. A view with no balance, which cowork-server sends when its wallet read fails, leaves the stop standing. With free allowance left, it says the priced model is what stopped and offers Switch to MindsHub Air. On Plus or Pro, the view's allowance figure is the plan's windows rather than a free allowance, so the card reads the windows instead (`airRoom`): while none is used up, it offers the same switch and says the plan's allowance still covers MindsHub Air. With the allowance spent, it names both resources and the reset time, in the sentence the spent-allowance card uses for the same state (`allowanceStopCopy`). It keeps the fixed balance copy, with Add funds only, when the view gives it nothing to go on (usage unreachable, no grant, an uncapped grant, no usable time, or a Plus or Pro plan with a window used up), when there is no Switch to offer (the task already runs on MindsHub Air, Air is not offered or is locked, or there is no message to resend), and when the wallet can pay again, as it can after a top up. The spent-allowance card (`included_allowance_exhausted`) names the reset time the gate sent on the failure, on a desktop or a hosted turn. When the failure carries none, as a hosted turn from an older cowork-server does, the card takes the reset time from the usage view. With no usable time from either, it offers funds alone and promises no reset. For an org with no free grant (the usage view's `freeTokens.limit` is 0, which cowork-server sends when MindsHub reports `free_grant_eligible: false`), `freeAllowanceState` answers `no_grant` and the card shows the console's no-grant sentence (`NO_FREE_GRANT_SENTENCE`) with no reset time, whatever time the gate sent. `free_serving_paused` has its own card: MindsHub's daily spend fuse has paused free serving for every org that cannot pay, which is not the user's allowance, so the card says so and names when it lifts, from the reset time on the failure. Without one, as on a hosted turn from an older cowork-server, it says the pause lasts until the daily budget resets. `model_restricted` is not a billing stop but shares the page: an org admin's model rule refused the model, so the card names the model and an admin, and offers Open Settings only. `budget_exceeded` has its own card: a hard-capped spending budget is used up, which credits do not lift, so the card never asks for funds. Its title names the budget's scope (organization, workspace or API key) from the failure's `budget_scope`, and is neutral when that is missing or unknown. It offers View budgets (the console's Budgets tab, recorded as `billing_opened` with trigger `budget_exceeded`), and Switch to MindsHub Air while the usage view shows the free allowance has room or, on Plus or Pro, no plan window used up. While it offers that switch, its sentence names the allowance Air runs on.

To see those cards, open `/billing-stop-fixture.html` under the same dev server. It renders the drained-wallet card in each usage state and after a top up, the spent-allowance card with the gate's reset time, with the usage view's, with no usable time at all, and for an org with no grant, the paused card with and without a time, the restricted-model card with and without a model name, the budget card with and without Air room, and the connect-a-provider card, all from the components ChatView renders. `?theme=dark` works the same way, and each case has a fixed `id` for cropping.

## Provider settings and model controls

Settings > Agent tests configured providers by default on desktop and web, independently of `VITE_PLATFORM_UI`. For the Python-served Docker app, set `COWORK_PROVIDER_TESTS_ENABLED=false` in the container environment to skip provider tests on open, save and retry. Recreate the container and reload the page after changing it; the same image supports either value. The setting accepts `true` or `false` and defaults to `true`. The SPA wrapper supplies the value before the renderer starts. Static hosting and desktop retain enabled defaults.

With MindsHub UI off, provider and model controls are hidden, but that does not disable background provider testing. Configure the runtime flag separately when the operator manages providers outside Cowork. Memory and Advanced Settings remain visible, and model or provider error cards direct users to the operator.

An operator can show the composer's model picker in that build at run time. For the Python-served Docker app, set `COWORK_MODEL_PICKER` in the container environment to `default` or `open`; it defaults to `off`, which writes nothing into the page. The picker's first row, "Operator default", sends no model, so the question runs on the operator's role models. The other rows are the models the server lists for the planning provider, less any it lists with `enabled: false`. With none left, the composer shows no picker. In `default` mode each new conversation starts on "Operator default"; in `open` mode it starts on the user's last pick until the page reloads. A conversation saved on a model the picker no longer lists sends no model. Settings' model rows stay hidden in every mode. Recreate the container and reload the page after changing it.

With the picker on, the operator can also let users pick a reasoning effort. Set `COWORK_MODEL_EFFORTS` to a JSON object of each model's efforts users may pick, such as `{"opus-5-5": ["xhigh"]}`. The composer then shows an effort control on a model the object lists, with "Default" first, which sends no effort, then those efforts. With "Operator default", it offers the efforts both `PLANNING_MODEL` and `CODING_MODEL` list there, since the question runs on both. A model the object doesn't list shows no effort control. The server applies the effort to the question's planning and coding calls, not to its router call. The app refuses to start when `COWORK_MODEL_EFFORTS` is set with the picker `off`, or holds anything but lists of lowercase efforts. Without it, the effort control stays hidden.

A conversation keeps the model and effort its latest question sent: cowork-server saves them on the conversation, and the conversation list and a reopened conversation return them, so the composer shows them again after a reload. A pick made in the composer stays on the conversation through the list's background refreshes until a question saves it. A question sent on "Model Router", "Operator default" or "Default" sends no model or effort and names that pick in `reset_picks` instead, so cowork-server clears the saved one and a reload shows the default. A saved model the picker no longer offers, such as one the wallet locks, also goes out as no model, but sends no reset, so the conversation keeps that pin. A conversation with no saved pick shows and sends the default, whatever the home composer shows: the home composer's picks seed only a new conversation.

The Share box in that build follows where cowork-server publishes. When `COWORK_PUBLISH_TOKEN` is set in the container environment, the server publishes with that one shared token, so Share offers no "Only me" (a shared token has no owner to let in) and Public says "Anyone with the URL". Without it, the server publishes to MindsHub with the person's own key, so Share offers "Only me" and Public says "Anyone on the internet with the URL". The SPA wrapper tells the page only whether the token is set, never its value. It reads only the container environment: cowork-server also takes the token from its `.env` files, so a token kept only there still publishes with the shared token while Share offers "Only me", which the publisher refuses. A page served without the wrapper keeps the shared-token choices. Share starts with nothing picked in either case. The wrapper doesn't read `ANTON_PUBLISH_URL` or a saved publish URL, so a deployment that points either at a publisher other than MindsHub, without a shared token, still sees the MindsHub choices.

With testing disabled, Save still persists changes and validates configuration; its tooltip says "Save changes." and no provider test is reported as passed. Existing stored provider results remain available. This controls browser requests, not API authorization. For a failed MindsHub probe the sidecar adds
`providerStatusReasons`, the gateway's own reason per provider type
(`{ code, resetAt }`), and only for a response from the configured MindsHub host.
`mindsProbeNotice` in `lib/providerStatus.js` turns it into the notice under each
role row: no credits (`wallet_empty`), the spent-allowance copy shared with the
card (`included_allowance_exhausted`), the paused copy shared with the card
(the daily fuse), a spent budget with a View budgets link and no funds
action (`budget_exceeded`), a muted slow-down line (`rate_limited`), or a muted
billing-outage line (`policy_unavailable`). The LLM Providers row names the same
stop instead of calling every 429 "Rate limited". A sidecar that sends the map
but names no reason for a failed probe, such as an upstream vendor's 429 that
the gateway relays without its own reason, gets the generic "failed its last
test" warning and no billing notice. Only a sidecar too old to send the map at
all keeps the old check, where any 402 or 429 in the detail reads as no credits.
The map lives in the settings blob beside `providerStatusDetails`: it is left
out of the Save button's dirty check, never written back, cleared for a provider
whose key is edited, and replaced per provider type on every test (a tested type
the sidecar named no reason for is held as `null`, which is how the notice tells
it from a type an old sidecar never classified). To see the notices, the Providers row
copy, the restricted hint and an open picker with a restricted row, open
`/settings-agent-fixture.html` under the same dev server; `?theme=dark` and the
per-case `id`s work the same way.
