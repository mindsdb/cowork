// `<ModelSelect>` — searchable, provider-grouped model picker (ENG-1096).
//
// The domain half of the picker: sections from the backend's `provider` field
// with the maker inferred from alias+label for the icon (`lib/modelCatalog`,
// which explains why one field can't do both), provider marks (`ProviderIcon`,
// neutral placeholder for makers without an svg — ENG-1112), and the pin
// semantics for the stale-pin / "Other…" entries. All Base UI wiring and
// styling live in the generic `ui/Combobox` this composes.
//
// API mirrors `Select` where the two overlap, so call sites swap 1:1:
//
//   <ModelSelect
//     value={modelId}
//     onValueChange={setModelId}
//     options={[
//       { value: 'sonnet', label: 'Claude Sonnet 5' },
//       { value: 'opus', label: 'Claude Opus 5', tag: 'Needs credits' },
//       { value: '__custom__', label: 'Other…', pin: 'bottom' },
//     ]}
//   />
//
// Reasoning-effort footer (ENG-1940) — modeled on Claude Desktop's own model
// picker: the effort control lives INSIDE this popup as a footer row below
// the model list, not as a sibling control next to ModelSelect. Settings
// opts in; the composer renders its own effort pill instead (ENG-2591). Opt in by
// passing `modelEfforts` (the `{modelId: {efforts, default}}` map — pass the
// object even if callers don't yet care about the row's close interaction);
// omitting it entirely (`undefined`, the default) keeps every call site that
// hasn't been told about this feature on today's plain model-only behavior:
//
//   <ModelSelect
//     value={modelId}
//     onValueChange={setModelId}
//     options={...}
//     modelEfforts={{ sonnet: { efforts: ['low', 'medium', 'high'], default: 'medium' } }}
//     effort={effort}
//     onEffortChange={setEffort}
//   />
//
// The footer reflects the CURRENTLY SELECTED model (this component's own
// `value` prop), not whatever row the list is hovering, and only exists at
// all when that model actually has effort options — a model with none gets
// no footer (not a disabled "Default" row); the row would have nothing to
// drill into. Picking a model WITH effort options keeps the popup open
// right where it is — the footer fades in below the list (Combobox holds
// the popup's total height constant while it appears, so nothing jumps;
// see its List/footer comments) and the user can set an effort level as
// part of the same interaction, or just dismiss the popup as usual.
// Picking a model with no options closes the popup normally, Base UI's own
// contract, unchanged. Hovering the footer row opens the side flyout (Base
// UI's Positioner picks whichever side has room); hovering the flyout
// itself keeps it open, and leaving both starts a generous close-grace
// timer rather than closing immediately, so a brief drift off the edge
// doesn't snap it shut before the user meant to pick a level. The
// hover-intent open/close timing is hand-rolled since Popover.Trigger's own
// `openOnHover` drives off Floating UI's async rest-detection, which is
// awkward to drive deterministically from tests and buys nothing over a
// plain timer for an interaction this simple. Picking a level fires
// `onEffortChange` and closes both the flyout and this whole popup —
// mirroring how picking a model item closes the popup via Base UI's own
// onValueChange-closes contract, this component takes over the Combobox's
// open state (falling back to an internal `useState` when the caller
// doesn't already control `open`) so it has a `close()` to call for the
// same effect after a footer pick, which Base UI wouldn't grant it for free
// since the footer is plain content, not a selectable item (see
// ui/Combobox.jsx's `footer` slot docs).
//
// Option shape: { value, label, triggerLabel?, disabled?, locked?, restricted?, zdr?, budgetReached?, title?, tag?, note?, maker?, provider?, pin?, description? }.
//   - `description`: hover text and accessible description (Auto's "Picks the best model for each task").
//   - `provider`: MindsHub's serving-vendor field (the ENG-1111 backend
//     contract), which decides the section.
//   - `maker`: explicit maker key, trusted over inference when present. It is
//     the icon identity only, never the section.
//   - `tag`: compact right-aligned pill on the row (availability: "Needs
//     credits", "Restricted", "Zero data retention" or "Budget reached"), kept out of
//     the label so the trigger and the search see the bare name.
//   - `note`: muted "(latest)" text after the name on the row only, kept out
//     of the label for the same reason.
//   - `locked`: the wallet can't pay for this model. Both option builders set
//     it beside `disabled: true`, and this component turns it into the "Add
//     credits" button on the row — see `creditsAction` below for why the
//     button lives here rather than in either builder.
//   - `restricted`: an org admin's model rule blocks this model. Disabled,
//     tagged "Restricted" with an explanatory `title`, and never `locked`, so
//     no "Add credits" button attaches: credits cannot lift an admin rule.
//   - `zdr`: set beside `restricted` when the org's zero data retention is
//     the block; tagged "Zero data retention" and the `title` says why.
//   - `budgetReached`: a spending budget is used up. Disabled, tagged
//     "Budget reached", never `locked`: credits do not raise a budget.
//   - `tierLocked` (ENG-4186): the org's plan does not cover this model and
//     the wallet cannot pay for it. Also `locked`, so "Add credits" stays;
//     "Upgrade" joins it when this session may buy a plan (useUpgradeOffer).
//   - `coveredByTier`: the cheapest plan covering the model. On a Plus or
//     Pro plan, an available row with no other tag shows that plan's name,
//     so a subscriber sees what the allowance covers and what it does not.
//     On Free or with no plan it is not shown: those pickers read as before.
//   - `pin: 'top' | 'bottom'`: render outside the maker groups, unheaded,
//     at the top/bottom of the list (stale-pin and "Other…" entries).
//     Pinned entries also bypass the search filter: "Other…" is the escape
//     hatch for typing a model id we don't list, so a search with no
//     matches must not hide it.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Popover } from '@base-ui/react/popover';
import { ChevronRight, Check, Split } from 'lucide-react';
import { Icon } from './ui/Icon';
import { cn } from '../lib/cn';
import { groupModelOptions, modelMaker } from '../lib/modelCatalog';
import { USAGE_ACTIONS, balanceKnownEmpty, formatResetTime, usageActionUrl } from '../lib/usageWarnings';
import { useConsoleLink } from '../hooks/useConsoleLink';
import { asksAdminForFunds, asksOwnerForPlan, offersBilling } from '../lib/billingLinks';
import { useHubUsageContext } from '../lib/hubUsageContext';
import { host } from '../../platform/host';
import { PLATFORM_UI } from '../../lib/deployment';
import { trackBillingOpened } from '../lib/analytics';
import Combobox from './ui/Combobox.jsx';
import ProviderIcon from './ProviderIcon.jsx';
import { Tooltip } from './ui';
import { useTranslation } from '../../lib/i18n';
import { useUpgradeOffer } from '../hooks/useUpgradeOffer';
import { cleanRequiredTier, isPaidPlan, windowState } from '../lib/subscriptionPlan';

// How long the flyout stays open after the pointer leaves both the footer
// row and the panel itself, with nothing else happening — long enough that
// browsing back up into the model list, or just a brief drift off the edge,
// doesn't snap it shut before the user meant to pick a level. Re-entering
// either the row or the panel within this window cancels the close outright
// (see `cancelClose`); a genuine move to interact with something else (a
// model row, a click elsewhere) collapses it as normal via the outside-press
// veto's own close path and the model list's own hover states taking over.
const EFFORT_FLYOUT_CLOSE_GRACE_MS = 1500;

// How long the popup lingers after picking a model with NO effort options
// while the Effort footer is showing: the footer fades out (`fade-out`,
// one --dur-layout = 200ms, plus a small hold at 0), THEN the popup closes.
// Watching the row leave teaches why it's gone — this model has no effort
// levels — where an instant close would just look like the footer vanished.
const FOOTER_EXIT_MS = 260;

const CHEVRON_RIGHT = <Icon of={ChevronRight} size={12} />;
const CHECK = <Icon of={Check} size={12} />;

function capitalize(s) {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

// The displayed name of an effort level. Only the label is translated; the
// level itself ('medium', 'xhigh', …) is the stored value. A level the catalog
// doesn't know yet falls back to the capitalized id, as before.
function effortLabel(t, level) {
  return level ? t(`effort.levels.${level}`, { defaultValue: capitalize(level) }) : level;
}

// Section headings that are words rather than a maker's name (which stays as is).
const GROUP_NAME_KEYS = { 'open-weight': 'groups.openWeight', other: 'groups.other' };

// Pseudo-group keys for pinned (unheaded) entries. Underscored so they can
// never collide with a real maker key from modelCatalog.
const PIN_TOP = '__pinned-top__';
const PIN_BOTTOM = '__pinned-bottom__';

/*
 * The "Add credits" button on a locked row.
 *
 * A locked row is disabled, so the row itself is not a click target any more.
 * Without this the only thing naming the way out is the tag and a tooltip, and
 * neither is clickable — the user is told to add credits and given nowhere to
 * do it. Settings has a top-up link under the picker, but it renders only when
 * the CURRENT model is locked, so it stays dark for the commonest case: an
 * affordable model selected, an unaffordable one being looked at.
 *
 * It lives here rather than in either option builder because both builders are
 * pure functions in `lib/` that return data, and a button is not data. Putting
 * it in the one component both pickers already render through is also what
 * keeps Settings and the composer from drifting apart on it.
 *
 * stopPropagation on both click and mousedown mirrors the Model Router row's
 * action, but it is a second layer here rather than the guard. What stops the
 * click selecting the row is the row being disabled: Base UI's Combobox.Item
 * returns early on `disabled` before its select handler runs. No test covers
 * the stopPropagation, and none can without a `locked` row that is not also
 * disabled, which the builders never produce.
 */
// The row pills: quiet (outlined) and strong (tinted, bold). `border-solid` is
// load-bearing: preflight is off, so a bare `border` leaves style at the UA default.
const QUIET_PILL = [
  'shrink-0 rounded-full border border-solid border-accent bg-transparent',
  'px-[7px] py-[1px] text-[10.5px] leading-[15px] text-accent',
  'cursor-pointer [transition:background-color_var(--dur-hover)_ease]',
  'hover:bg-surface-2',
];
const STRONG_PILL = [
  'shrink-0 rounded-full border border-solid border-accent bg-accent-bg',
  'px-[7px] py-[1px] text-[10.5px] leading-[15px] text-accent font-semibold',
  'cursor-pointer [transition:opacity_var(--dur-hover)_ease]',
  'hover:opacity-85',
];

function creditsAction(t, isBillingOwner, consoleLink, balanceOff = false, walletEmpty = false) {
  if (!offersBilling()) return null;
  // Balance use off (ENG-4707): credits alone won't run it, so the pill opens that setting.
  const action = balanceOff ? USAGE_ACTIONS.turnOnBalanceUse : USAGE_ACTIONS.addFunds;
  const tooltip = !balanceOff ? 'picker.addCreditsTooltip' : walletEmpty ? 'picker.useBalanceFundsTooltip' : 'picker.useBalanceTooltip';
  return (
    <Tooltip content={t(tooltip)}>
      <button
        type="button"
        /* Same metrics as the "Needs credits" tag beside it; strong when it is
           the lead action, with balance use off (ENG-4707). */
        className={cn(balanceOff ? STRONG_PILL : QUIET_PILL)}
        onClick={(e) => {
          e.stopPropagation();
          trackBillingOpened(balanceOff ? 'balance_use_off' : 'locked_model_row');
          return host.openExternal(consoleLink(usageActionUrl(action, { isBillingOwner })));
        }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        {t(balanceOff ? 'picker.useBalance' : 'picker.addCredits')}
      </button>
    </Tooltip>
  );
}

/* The "Upgrade" button on a row the plan does not cover (ENG-4186), beside
   "Add credits": either one makes the model usable. Same metrics and the same
   click guards as creditsAction. */
function upgradeRowAction(t, tier, onUpgrade, quiet = false) {
  return (
    <Tooltip content={t('picker.upgradeTooltip', { tier })}>
      <button
        type="button"
        className={cn(quiet ? QUIET_PILL : STRONG_PILL)}
        onClick={(e) => {
          e.stopPropagation();
          onUpgrade(tier);
        }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        {t('picker.upgrade')}
      </button>
    </Tooltip>
  );
}

function makerKeyFor(option) {
  if (!option) return 'other';
  if (option.pin) return 'other'; // specials get the neutral mark
  return option.maker || modelMaker(option.value, option.label).key;
}

/*
 * Inline text segment whose box WIDTH glides between natural sizes when
 * `text` changes (a --dur-layout FLIP: pin the old width, transition to the new,
 * hand sizing back to the content), so the trigger pill relabeling live on
 * a pick reads as a slide rather than a snap.
 *
 * Segments animate INDEPENDENTLY — this is the fix for the suffix jitter:
 * animating the whole pill's width moved its edge smoothly while the text
 * inside re-laid-out instantly, so the "· Effort" part jumped to its new x
 * at frame zero. Per-segment, an unchanged effort renders an unchanged box
 * that just rides along as the model-name segment glides; only a segment
 * whose own text changed animates (width glide, plus a fade of the new
 * text when `fadeOnChange` — used by the effort suffix so a level change
 * registers even when the old and new labels happen to be the same width,
 * e.g. Low → Max).
 *
 * No-ops on first mount (nothing to glide from), under
 * prefers-reduced-motion, in a hidden window, and in jsdom (offsetWidth is
 * always 0 there).
 */
function AnimatedWidthText({ text, fadeOnChange = false }) {
  const ref = useRef(null);
  const prevWidthRef = useRef(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const prev = prevWidthRef.current;
    // offsetWidth AFTER this render committed = the new natural width. The
    // previous run's cleanup already dropped any width it pinned.
    const next = el.offsetWidth;
    prevWidthRef.current = next;
    if (prev == null || prev === next || next === 0) return undefined;
    // A hidden window, as at a relaunch, runs no animation frames, so a glide
    // started there would hold the old width until the window shows.
    if (document.hidden) return undefined;
    if (typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return undefined;
    // border-box so the pinned px width means the same thing offsetWidth
    // measured.
    el.style.boxSizing = 'border-box';
    el.style.width = `${prev}px`;
    el.style.transition = 'width var(--dur-layout) ease';
    const finish = () => {
      el.style.width = '';
      el.style.transition = '';
      el.style.boxSizing = '';
      el.removeEventListener('transitionend', finish);
    };
    const frame = requestAnimationFrame(() => {
      el.style.width = `${next}px`;
      el.addEventListener('transitionend', finish);
    });
    // Safety: transitionend can be swallowed (tab hidden, interrupted
    // animation), and the frame above may never run, so this timer starts
    // outside it. Never leave a stale pinned width behind.
    const timer = setTimeout(finish, 260);
    // A new text, or an unmount, mid-glide hands sizing back to the content
    // first, so the next run measures the new text's own width.
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      finish();
    };
  }, [text]);

  return (
    // align-bottom: an inline-block with overflow hidden baselines on its
    // bottom margin edge, which would float the text above its neighbors;
    // every segment shares the pill's font metrics, so bottom-aligning
    // lines it back up exactly.
    <span ref={ref} className="inline-block overflow-hidden whitespace-nowrap align-bottom">
      {fadeOnChange
        // Re-keying remounts the inner span per text value, replaying the
        // fade for each change (and once on first appearance, which is
        // also right — the suffix materializing after an effort pick).
        ? <span key={text} className="inline-block animate-fade-in">{text}</span>
        : text}
    </span>
  );
}

/*
 * The "Effort" row rendered as ModelSelect's `footer` (see ui/Combobox.jsx).
 * Only mounted at all when the selected model actually has effort options
 * (see `showEffortFooter` below) — a model with none gets no footer, not a
 * disabled "Default" row.
 *
 * Positioning is Base UI's Popover (Portal + Positioner) so the flyout gets
 * the same collision-aware side placement as every other popup in the app;
 * the open/close timing is a plain `useState` + grace-period timeout rather
 * than Popover.Trigger's own `openOnHover` — that option drives off Floating
 * UI's async "rest" hover detection, which doesn't respond deterministically
 * to synthetic mouse events in tests.
 *
 * Hover intent, deliberately generous: entering the row OR the panel opens
 * (or re-opens) it immediately and cancels any pending close; leaving either
 * one starts a single `EFFORT_FLYOUT_CLOSE_GRACE_MS` timer, restarted (not
 * stacked) on every leave, so idle time with the pointer off both is what
 * actually closes it — a quick pass back over the row or the panel within
 * that window cancels the close outright.
 */
function EffortFooter({
  valueLabel,
  effortOptions,
  resolvedEffort,
  defaultEffort,
  onPick,
  zIndex,
}) {
  const { t } = useTranslation('models');
  const [flyoutOpen, setFlyoutOpen] = useState(false);
  const closeTimerRef = useRef(null);

  useEffect(() => () => { if (closeTimerRef.current) clearTimeout(closeTimerRef.current); }, []);

  const cancelClose = () => {
    if (closeTimerRef.current) { clearTimeout(closeTimerRef.current); closeTimerRef.current = null; }
  };
  const scheduleClose = () => {
    cancelClose();
    closeTimerRef.current = setTimeout(() => setFlyoutOpen(false), EFFORT_FLYOUT_CLOSE_GRACE_MS);
  };
  const openNow = () => { cancelClose(); setFlyoutOpen(true); };

  const rowClassName = cn(
    // Popover.Trigger renders a REAL <button>, and preflight is disabled in
    // this app — without an explicit reset the UA's default button chrome
    // (grey ButtonFace background, outset border, system font) shows
    // through in both themes. Same reset the flyout's own level buttons
    // carry below.
    'appearance-none border-0 bg-transparent font-body',
    'flex items-center justify-between gap-[8px] w-[calc(100%-8px)] mx-[4px]',
    'px-[10px] py-[8px] rounded-[5px] text-[13px] text-ink-2 select-none outline-none box-border',
    'cursor-pointer data-[popup-open]:bg-surface-2 hover:bg-surface-2',
  );

  const rowContent = (
    <>
      <span>{t('effort.label')}</span>
      <span className="inline-flex items-center gap-[4px] text-ink-3">
        <span className="truncate max-w-[110px]">{valueLabel}</span>
        {CHEVRON_RIGHT}
      </span>
    </>
  );

  return (
    <Popover.Root open={flyoutOpen} onOpenChange={setFlyoutOpen}>
      <Popover.Trigger
        className={rowClassName}
        onMouseEnter={openNow}
        onMouseLeave={scheduleClose}
      >
        {rowContent}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="right" align="start" sideOffset={4} style={{ zIndex }}>
          <Popover.Popup
            onMouseEnter={cancelClose}
            onMouseLeave={scheduleClose}
            // Identifies this panel's DOM subtree so ModelSelect's own
            // `onOpenChange` can veto the Combobox's outside-press dismiss
            // for a press that lands here (see the `data-effort-flyout`
            // check there for why: this panel is a separate Popover
            // portaled straight to <body>, not a DOM descendant of the
            // Combobox's own popup, so without that veto a press on a
            // level closes the whole model popup — via Base UI's own
            // capture-phase outside-press listener on `document`, which
            // runs before any handler placed here ever could — out from
            // under the pick before its click even fires).
            data-effort-flyout=""
            className={cn(
              'w-[240px] max-w-[calc(var(--available-width)-8px)] box-border',
              'bg-surface border border-solid border-line rounded-[10px] shadow-sh-popup outline-none font-body',
              '[transform-origin:var(--transform-origin)]',
              'data-[open]:animate-scale-in data-[closed]:animate-scale-out',
            )}
          >
            <p className="m-0 px-[14px] pt-[10px] pb-[8px] text-[12px] leading-[1.5] text-ink-3">
              {t('effort.description')}
            </p>
            <div className="pb-[4px]">
              {effortOptions.map((lvl) => (
                <button
                  key={lvl}
                  type="button"
                  onClick={() => { onPick(lvl); cancelClose(); setFlyoutOpen(false); }}
                  className="grid grid-cols-[16px_1fr_auto] items-center gap-[6px] w-[calc(100%-8px)] mx-[4px] px-[10px] py-[7px] rounded-[5px] appearance-none border-0 bg-transparent font-body text-[13px] text-ink-2 cursor-pointer select-none outline-none box-border hover:bg-surface-2"
                >
                  <span className="inline-flex justify-center text-accent">
                    {lvl === resolvedEffort && CHECK}
                  </span>
                  <span className="min-w-0 truncate text-left">{effortLabel(t, lvl)}</span>
                  {lvl === defaultEffort && (
                    <span className="shrink-0 rounded-full border border-line px-[7px] py-[1px] text-[10.5px] leading-[15px] text-ink-4 select-none">
                      {t('effort.default')}
                    </span>
                  )}
                </button>
              ))}
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** The fields a Model Router option carries for what it will run:
    `detail` names the model and effort, on the closed pill in place of the
    name and beside the name on its menu row; `detailWarning` when the
    Settings model can't run as it is. */
export function routerDetailFields(status) {
  return status ? { detail: status.text, detailWarning: status.warning } : {};
}

/* Model Router's mark on the pill: a split turned to point right, one request
   going to one of several models. It says Model Router picked the model, not
   the person. */
function RouterMark() {
  return (
    <span className="inline-flex shrink-0 rotate-90 text-ink-2" aria-hidden="true">
      <Icon of={Split} size={16} strokeWidth={2} />
    </span>
  );
}

export function ModelSelect({
  options = [],
  placeholder: placeholderProp,
  emptyText: emptyTextProp,
  // Reasoning-effort footer (ENG-1940) — all optional; omitting `modelEfforts`
  // entirely keeps this component's behavior identical to before it existed.
  modelEfforts,
  effort = '',
  onEffortChange,
  open,
  onOpenChange,
  onValueChange,
  // Drawn in the closed pill after the model's name, before the chevron,
  // such as a "Suggested" tag.
  trailing,
  // `menu-pill` draws the pill as a menu pill beside it does: the name with
  // no maker mark, and one down chevron.
  variant,
  ...rest
}) {
  const menuPill = variant === 'menu-pill';
  const { t } = useTranslation('models');
  const placeholder = placeholderProp ?? t('picker.placeholder');
  const emptyText = emptyTextProp ?? t('picker.empty');
  const hubRead = useHubUsageContext()?.usage;
  const isBillingOwner = !!hubRead?.isBillingOwner;
  // An empty wallet needs funds as well as the setting; the tooltips say so (ENG-4707).
  const walletEmpty = balanceKnownEmpty(hubRead);
  // A member can't add funds: a locked row says why on hover and offers no button.
  const asksAdmin = asksAdminForFunds(hubRead);
  const asksOwner = asksOwnerForPlan(hubRead);
  const consoleLink = useConsoleLink();
  const upgrade = useUpgradeOffer();
  const paidTier = isPaidPlan(upgrade.plan) ? upgrade.plan.tier : null;
  const freeTier = upgrade.plan?.tier === 'free';
  const { canOffer, open: openUpgrade } = upgrade;
  const balanceOff = isPaidPlan(upgrade.plan) && upgrade.plan.useBalanceBeyondPlan === false;
  // When the spent window frees up, for a row it pauses; null when unknown.
  const pausedUntil = balanceOff ? formatResetTime(windowState(upgrade.plan).exhausted?.resetsAt) : null;
  const groups = useMemo(() => {
    // A locked row gets the route to credits attached here, so neither builder
    // has to know how to render one. An explicit `action` from a call site wins
    // — Model Router carries its own and is never locked anyway.
    const entries = options.filter(Boolean)
      .map((o) => {
        if (!offersBilling() && (o.locked || o.budgetReached)) {
          return { ...o, title: undefined, tag: t('picker.unavailable'), action: undefined };
        }
        if (!PLATFORM_UI && o.locked) return { ...o, tag: t('picker.unavailable') };
        // A spent window with balance use off (ENG-4707): paused, and credits alone won't run it.
        // Only the plan's owner can turn balance use on: anyone else is told
        // to ask them, with no button. A pick outside the plan says so rather
        // than "Needs credits", since funds alone won't unlock it.
        if (balanceOff && asksOwner && (o.windowLocked || (o.locked && o.tierLocked)) && !o.action) {
          return {
            ...o,
            tag: o.windowLocked
              ? (pausedUntil ? t('picker.pausedUntil', { time: pausedUntil }) : t('picker.planLimit'))
              : t('picker.notInPlan'),
            title: t(walletEmpty && asksAdmin ? 'picker.askOwnerBalanceUseFunds' : 'picker.askOwnerBalanceUse'),
            action: undefined,
          };
        }
        if (balanceOff && o.windowLocked && !o.action) {
          return {
            ...o,
            tag: pausedUntil ? t('picker.pausedUntil', { time: pausedUntil }) : t('picker.planLimit'),
            title: t(walletEmpty ? 'picker.useBalanceFundsTooltip' : 'picker.useBalanceTooltip'),
            action: creditsAction(t, isBillingOwner, consoleLink, true, walletEmpty),
          };
        }
        // A member can't upgrade or add funds: every other locked row reads
        // "Needs credits", a tier-locked one included, and says on hover to ask an admin.
        if (o.locked && !o.action && asksAdmin) {
          return { ...o, tag: t('messages.modelCatalog.needsCredits', { ns: 'projects' }), title: t('picker.askAdmin') };
        }
        if (o.locked && !o.action) {
          // Outside the plan: "Upgrade" to the tier that covers it, beside
          // "Add credits" (ENG-4186). Falls back to the next tier up when the
          // catalog does not say which.
          //
          // On Free, auth never refuses a model as outside the tier: a priced
          // model is locked by the wallet alone, so the row would only say
          // "Needs credits". Where Plus or Pro includes it, the row says so
          // and offers that plan beside the credits.
          const freeCover = !o.tierLocked && freeTier ? cleanRequiredTier(o.coveredByTier) : null;
          const tier = o.tierLocked ? (o.requiredTier || upgrade.tier) : freeCover;
          const offBalance = balanceOff && !!o.tierLocked;
          const credits = creditsAction(t, isBillingOwner, consoleLink, offBalance, walletEmpty);
          const offTitle = offBalance
            ? { title: t(walletEmpty ? 'messages.modelCatalog.notInTier.titleBalanceOffFunds' : 'messages.modelCatalog.notInTier.titleBalanceOff', { ns: 'projects' }) }
            : {};
          if (tier && canOffer(tier)) {
            return {
              ...o,
              ...offTitle,
              ...(freeCover ? { tag: t('picker.includedIn', { tier: freeCover }) } : {}),
              action: (
                <span className="inline-flex shrink-0 items-center gap-[4px]">
                  {/* Balance use off: "Use balance" leads, as everywhere else (ENG-4707). */}
                  {offBalance && credits}
                  {upgradeRowAction(t, tier, (pick) => openUpgrade(pick, 'model_picker'), offBalance)}
                  {!offBalance && credits}
                </span>
              ),
            };
          }
          return { ...o, ...offTitle, action: credits };
        }
        // On Plus or Pro, an open row names the plan that covers it.
        if (paidTier && !o.disabled && !o.tag && !o.pin && cleanRequiredTier(o.coveredByTier)) {
          return { ...o, tag: t('picker.tierTag', { tier: o.coveredByTier }) };
        }
        return o;
      });
    const top = entries.filter((o) => o.pin === 'top');
    const bottom = entries.filter((o) => o.pin === 'bottom');
    const grouped = groupModelOptions(entries.filter((o) => !o.pin))
      .map((g) => (GROUP_NAME_KEYS[g.key] ? { ...g, name: t(GROUP_NAME_KEYS[g.key]) } : g));
    return [
      ...(top.length ? [{ key: PIN_TOP, name: null, items: top }] : []),
      ...grouped,
      ...(bottom.length ? [{ key: PIN_BOTTOM, name: null, items: bottom }] : []),
    ];
  }, [options, t, isBillingOwner, asksAdmin, asksOwner, paidTier, freeTier, canOffer, openUpgrade, upgrade.tier, consoleLink, balanceOff, pausedUntil, walletEmpty]);

  // A row with a `detail` (Model Router: the model it will run) shows it on
  // the closed pill in place of its name.
  const selectedOption = options.find((o) => o && o.value === rest.value) || null;
  const selectedDetail = selectedOption?.detail || null;

  // This component takes over the Combobox's open state ONLY when the effort
  // feature is opted into (`modelEfforts` passed at all) — a footer pick
  // needs a `close()` to call, which Base UI won't grant it for free since
  // the footer is plain content, not a selectable item. A caller that
  // already controls `open` (Composer) keeps doing so; one that doesn't
  // (Settings) gets an internal `useState` standing in for Base UI's own
  // internal open state, so `onOpenChange` still reaches the caller (e.g.
  // Settings' wallet-refresh-on-open side effect) exactly as before. A
  // caller that never passes `modelEfforts` sees `open`/`onOpenChange`
  // forwarded to Combobox completely unchanged from before this feature
  // existed — no regression for a call site that hasn't opted in.
  const effortFeatureEnabled = modelEfforts !== undefined;
  // Resolved off THIS component's own `value` prop (the selected model),
  // not any list-hover state — the footer always describes the currently
  // selected model, matching the reference: the footer reads Opus's effort
  // even while the list above shows every model.
  const effortEntry = modelEfforts ? (modelEfforts[rest.value] || null) : null;
  const effortOptions = effortEntry?.efforts || [];
  const resolvedEffort = effortOptions.includes(effort)
    ? effort
    : (effortEntry?.default || effortOptions[0] || '');
  // The trigger's muted "· <Effort>" suffix shows whenever the user has
  // EXPLICITLY picked a level valid for this model — including a pick that
  // happens to equal the model's own default. Keying it on "differs from
  // the default" instead read as broken in practice: the live catalog's
  // reasoning models all default to "high", so explicitly choosing High
  // displayed nothing and the pick looked like it hadn't taken. Only a
  // never-touched effort ('' — resolution silently falls back to the
  // model's default) leaves the trigger showing just the model name.
  const showEffortOnTrigger = effortOptions.includes(effort);
  // Only mounted when the selected model actually has effort options — no
  // footer at all for a model with none, rather than a disabled "Default"
  // row (also suppressed with no model selected).
  const showEffortFooter = effortFeatureEnabled && !!rest.value && effortOptions.length > 0;

  const [internalOpen, setInternalOpen] = useState(false);
  const isOpenControlledByCaller = open !== undefined;
  const comboboxOpen = effortFeatureEnabled
    ? (isOpenControlledByCaller ? open : internalOpen)
    : open;
  // Set synchronously by `comboboxOnValueChange` (below) the instant a pick
  // lands, and read here immediately after — Base UI calls
  // `setSelectedValue` then `setOpen(false, ...)` back to back in the same
  // synchronous handler (see AriaCombobox's item-press branch), so a ref
  // (not state, which wouldn't update until the next render) is the only
  // way for this callback to know what was JUST picked.
  const pendingEffortModelRef = useRef(false);
  // The footer-exit choreography (see FOOTER_EXIT_MS): picking a NO-effort
  // model while the footer is showing vetoes the immediate close, renders
  // the OLD model's footer one last time with a fade-out, then closes the
  // popup on a timer. `pendingFooterExitRef` is the synchronous pick-time
  // signal (same ref pattern as pendingEffortModelRef above);
  // `exitFooterData` snapshots the outgoing model's footer content, since
  // by exit-render time `value` already points at the new, effort-less model
  // and the live derivations have nothing to show; `footerExiting` is state
  // because the exit render itself must happen.
  const pendingFooterExitRef = useRef(false);
  const [exitFooterData, setExitFooterData] = useState(null);
  const footerExitTimerRef = useRef(null);
  const [footerExiting, setFooterExiting] = useState(false);
  useEffect(() => () => { if (footerExitTimerRef.current) clearTimeout(footerExitTimerRef.current); }, []);
  const comboboxOnOpenChange = effortFeatureEnabled
    ? (next, eventDetails, ...args) => {
      // Base UI's outside-press dismiss runs a capture-phase listener on
      // `document` — by the time it fires, it has already decided to
      // close, and nothing a handler placed on the flyout itself (even
      // one that calls stopPropagation on the initial mousedown) can run
      // early enough to stop it. The flyout is a SEPARATE Popover
      // portaled straight to <body>, not a DOM descendant of this
      // Combobox's own popup, so Base UI's containment check reads a
      // press there as "outside" and would otherwise close the whole
      // model popup out from under an effort pick before its click ever
      // fires. `eventDetails.cancel()` is the sanctioned way to veto a
      // close Base UI already decided on (see AriaCombobox's own
      // `if (eventDetails.isCanceled) return;` right after it calls this
      // same callback) — so instead of racing the DOM event, veto the
      // specific close reason we don't want.
      if (!next && eventDetails?.reason === 'outside-press'
        && eventDetails.event?.target?.closest?.('[data-effort-flyout]')) {
        eventDetails.cancel();
        return;
      }
      // Picking ANY model item closes the whole popup unconditionally —
      // Base UI's own single-select behavior (AriaCombobox: `setSelectedValue`
      // immediately followed by `setOpen(false, {reason: 'item-press'})`).
      // When the just-picked model has effort options, veto that close so the
      // menu stays where it is and the Effort footer fades in below the list
      // (Combobox keeps the total popup height constant while it appears, so
      // nothing repositions — see its List/footer comments) — giving the user
      // the chance to set an effort level as part of the same interaction.
      // A model with no options still closes normally, and the popup's every
      // other close path (outside press elsewhere, Esc, trigger click) is
      // untouched, so "do nothing" after the pick just leaves a normal open
      // popup to dismiss as usual.
      if (!next && eventDetails?.reason === 'item-press' && pendingEffortModelRef.current) {
        pendingEffortModelRef.current = false;
        eventDetails.cancel();
        return;
      }
      // The inverse pick — a NO-effort model chosen while the footer was
      // showing. Also vetoed, but only long enough for the footer's
      // fade-out to play; the timer then closes the popup for real.
      if (!next && eventDetails?.reason === 'item-press' && pendingFooterExitRef.current) {
        pendingFooterExitRef.current = false;
        eventDetails.cancel();
        setFooterExiting(true);
        footerExitTimerRef.current = setTimeout(() => {
          footerExitTimerRef.current = null;
          setFooterExiting(false);
          setExitFooterData(null);
          closePopup();
        }, FOOTER_EXIT_MS);
        return;
      }
      if (!isOpenControlledByCaller) setInternalOpen(next);
      onOpenChange?.(next, eventDetails, ...args);
    }
    : onOpenChange;
  const closePopup = () => comboboxOnOpenChange?.(false, { reason: 'none' });
  // Wraps the caller's onValueChange purely to learn, synchronously and
  // ahead of the close decision above, whether what was just picked has
  // effort options — see `pendingEffortModelRef`'s doc comment.
  const comboboxOnValueChange = effortFeatureEnabled
    ? (nextValue) => {
      const nextEntry = modelEfforts ? (modelEfforts[nextValue] || null) : null;
      const nextHasEfforts = !!nextEntry?.efforts?.length;
      pendingEffortModelRef.current = nextHasEfforts;
      // A pick landing mid-exit supersedes the choreography — clear the
      // pending close so an effort-capable pick isn't yanked shut by the
      // old timer.
      if (footerExitTimerRef.current) {
        clearTimeout(footerExitTimerRef.current);
        footerExitTimerRef.current = null;
        setFooterExiting(false);
        setExitFooterData(null);
      }
      // Effort model → no-effort model, footer on screen: snapshot the
      // OUTGOING model's footer for the exit render (the live derivations
      // will describe the new model, which has nothing to show), and arm
      // the item-press veto that gives the fade-out its moment.
      if (!nextHasEfforts && showEffortFooter && comboboxOpen) {
        pendingFooterExitRef.current = true;
        setExitFooterData({
          valueLabel: effortLabel(t, resolvedEffort),
          effortOptions,
          resolvedEffort,
          defaultEffort: effortEntry?.default,
        });
      }
      onValueChange?.(nextValue);
    }
    : onValueChange;

  return (
    <Combobox
      groups={groups}
      placeholder={placeholder}
      emptyText={emptyText}
      searchAriaLabel={t('picker.searchAriaLabel')}
      // Match on the display label OR the raw id — "opus" finds Claude Opus
      // whether typed as alias or name. Pinned entries bypass the filter.
      filter={(item, query, contains) => !!item?.pin || contains(item?.label ?? '', query) || contains(item?.value ?? '', query)}
      // Model Router: one line naming what it will run, under a router mark.
      // Its name is on the menu row, and on hover.
      renderValue={(selected) => (selected?.detail ? (
        <>
          <RouterMark />
          <span className={cn('min-w-0 truncate', selected.detailWarning && 'text-warning-text')}>
            {selected.detail}
          </span>
        </>
      ) : (
        <>
          {/* An option with its own trigger name stands for no model yet, so it draws no maker. */}
          {selected && !selected.triggerLabel && !menuPill && <ProviderIcon maker={makerKeyFor(selected)} className="text-ink-2" />}
          <span className={cn('truncate', !selected && 'text-ink-4')}>
            {/* Per-segment width glides (see AnimatedWidthText): a model
                switch animates only the name segment — an unchanged effort
                suffix rides along instead of jittering — and an effort
                change animates (and fades) only the suffix. */}
            {selected
              ? <AnimatedWidthText text={selected.triggerLabel ?? selected.label} />
              : placeholder}
            {selected && showEffortOnTrigger && (
              <span className="text-ink-3"> · <AnimatedWidthText text={effortLabel(t, resolvedEffort)} fadeOnChange /></span>
            )}
          </span>
          {trailing}
        </>
      ))}
      footer={showEffortFooter ? (
        <EffortFooter
          valueLabel={effortLabel(t, resolvedEffort)}
          effortOptions={effortOptions}
          resolvedEffort={resolvedEffort}
          defaultEffort={effortEntry?.default}
          onPick={(lvl) => { onEffortChange?.(lvl); closePopup(); }}
          zIndex={(rest.zIndex ?? 95) + 1}
        />
      ) : (footerExiting && exitFooterData ? (
        // The outgoing model's footer, played out one last time with a
        // fade — inert (onPick no-ops; there's nothing to pick for the
        // newly selected model), snapshotted content, unmounted when the
        // exit timer closes the popup.
        <div className="animate-fade-out">
          <EffortFooter
            valueLabel={exitFooterData.valueLabel}
            effortOptions={exitFooterData.effortOptions}
            resolvedEffort={exitFooterData.resolvedEffort}
            defaultEffort={exitFooterData.defaultEffort}
            onPick={() => {}}
            zIndex={(rest.zIndex ?? 95) + 1}
          />
        </div>
      ) : undefined)}
      {...rest}
      variant={menuPill ? 'pill' : variant}
      caret={menuPill ? 'down' : 'updown'}
      className={cn(rest.className, selectedDetail && 'meta-pill-routed')}
      {...(selectedDetail ? {
        'aria-description': `${selectedOption.label}: ${selectedDetail}`,
        // The line truncates on a narrow composer; hover reads it whole,
        // with the name the pill no longer shows.
        title: `${selectedOption.label}: ${selectedDetail}`,
      } : {})}
      open={comboboxOpen}
      onOpenChange={comboboxOnOpenChange}
      onValueChange={comboboxOnValueChange}
      // Position once at open — the pill relabeling live on a pick (and its
      // segments gliding to new widths) must not drag the popup sideways.
      disableAnchorTracking={effortFeatureEnabled}
    />
  );
}

export default ModelSelect;
