import { useCallback, useContext, useEffect, useInsertionEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { projectLabel } from '../lib/projectLabel';
import { AUDIENCE_CHOICE, projectAudienceChoice } from '../lib/orgSharing';
import Ico from './Icons';
import { ComposerFrame } from './chat/ComposerFrame';
import { Spinner, Tooltip } from './ui';
import { ToggleGroup } from './ui/ToggleGroup';
import ProjectPicker from './ProjectPicker';
import {
  parseFences,
  fenceCtxAtParsed,
  stackEmptyBeforeLine,
  parseOpenerLine,
} from './composerFences';
import { HighlightOverlay } from './composerHighlight';
import {
  MODEL_ROUTER_ID, isClaudeCodeModel, modelRouterLabel, operatorDefaultLabel,
} from '../lib/modelCatalog';
import { buildModelPickerOptions, modelRouterStatus, offeredModels, splitRouterOptions } from '../lib/modelPickerOptions';
import { MODEL_REFRESH_TTL_MS } from '../lib/modelRefresh';
import ModelSelect, { routerDetailFields } from './ModelSelect.jsx';
import Select from './ui/Select.jsx';
import {
  MODEL_DEFAULT_VALUE, effortLevelsFor, effortOptions, operatorEffortOptions, resolveEffort,
} from '../code/reasoning';
import ProviderIcon from './ProviderIcon.jsx';
import { useFileDrop, FileDropOverlay, extractClipboardFiles } from '../lib/useFileDrop';
import { renameClipboardImages } from '../lib/clipboardImageName';
import { AttachmentChip } from './AttachmentChip';
import { useSkills } from '../lib/skillsStore';
import { useDraft } from '../hooks/useDraft';
import { joinDictated, useDictation } from '../lib/voice/useDictation';
import { host } from '../../platform/host';
import { PLATFORM_UI } from '../../lib/deployment';
import { modelPickerMode, operatorEffortLevels } from '../../lib/modelPicker';
import UsageBar from './UsageBar';
import { HubUsageContext } from '../lib/hubUsageContext';
import { deriveComposerWarning } from '../lib/usageWarnings';
import { matchesConnectionEntry, normalizeComposerDisabledConnections } from '../lib/connectionMutes';
import { listedConnectionIdentity } from '../lib/connectionIdentity';
import { ConnectionLabel } from './connector/ConnectionCard';
import { useTranslation } from '../../lib/i18n';
import { useDocsEnabled } from '../../lib/docsEnabled';
import { useFitTextarea } from './chat/useFitTextarea';
import { plainEnterSends, typesOnTouchKeyboard } from '../lib/enterKey';
import StartAttach from './taskmodes/StartAttach';
import { imageRefNumbers, imageRefNumbersForAdded, insertImageRefs, removeImageRef } from '../lib/imageRefs';

// Marks where an inline element (a link) sits inside a translated sentence.
const INLINE_SLOT = '\u2063';

// Detect a "/" slash-command token immediately before the caret. Returns the
// token's start index (the "/") and the lowercased query fragment, or null when
// the caret isn't in a slash token. A token starts at the input start or after
// whitespace, so "/" only triggers at a word boundary (not inside a word/path).
function detectSlashToken(text, caret) {
  const before = text.slice(0, Math.max(0, caret));
  const m = before.match(/(^|\s)\/([\w-]*)$/);
  if (!m) return null;
  return { start: caret - m[2].length - 1, query: m[2].toLowerCase() };
}

// Selected task-mode chip in the composer toolbar (ENG-1594). One button —
// the whole chip removes the mode. Both glyphs (mode icon + X) stay in the
// DOM, absolutely stacked, and cross-fade on hover/focus-visible (touch
// pointers show the X permanently — no hover to reveal it), so the swap is
// interruptible and needs no state. Hover styles are gated behind
// (hover:hover) and (pointer:fine) via arbitrary variants; Tailwind's bare
// hover: compiles to plain :hover here, which sticks on touch.
// (Class strings stay whole literals — Tailwind's scanner can't see through
// template interpolation, and a missed candidate fails silently.)
function TaskModeChip({ mode, onClear }) {
  const { t } = useTranslation('chat');
  return (
    <button
      type="button"
      className="group inline-flex h-7 cursor-pointer items-center gap-[6px] rounded-full px-[11px] border border-solid border-[color-mix(in_srgb,var(--accent)_28%,transparent)] bg-[var(--primary-50)] text-[var(--primary-700)] [font-family:inherit] text-[13px] font-medium dark:border-[color-mix(in_srgb,var(--accent)_40%,transparent)] dark:text-accent [transition:background_var(--dur-hover)_ease,border-color_var(--dur-hover)_ease,transform_var(--dur-hover)_var(--ease-out)] animate-chip-in active:scale-[0.96] motion-reduce:active:transform-none [@media(hover:hover)_and_(pointer:fine)]:hover:bg-[color-mix(in_srgb,var(--accent)_16%,var(--surface-0))] [@media(hover:hover)_and_(pointer:fine)]:hover:border-[color-mix(in_srgb,var(--accent)_45%,transparent)]"
      aria-label={t('composer.removeMode', { mode: mode.chipNoun || mode.chipLabel })}
      onClick={onClear}
    >
      <span className="relative inline-flex h-3.5 w-3.5" aria-hidden>
        <span className="absolute inset-0 inline-flex [transition:opacity_var(--dur-hover)_var(--ease-out),transform_var(--dur-hover)_var(--ease-out)] group-focus-visible:scale-[0.25] group-focus-visible:opacity-0 [@media(hover:hover)_and_(pointer:fine)]:group-hover:scale-[0.25] [@media(hover:hover)_and_(pointer:fine)]:group-hover:opacity-0 [@media(hover:none)]:scale-[0.25] [@media(hover:none)]:opacity-0">
          {Ico[mode.icon](14)}
        </span>
        <span className="absolute inset-0 inline-flex [transition:opacity_var(--dur-hover)_var(--ease-out),transform_var(--dur-hover)_var(--ease-out)] scale-[0.25] opacity-0 group-focus-visible:scale-100 group-focus-visible:opacity-100 [@media(hover:hover)_and_(pointer:fine)]:group-hover:scale-100 [@media(hover:hover)_and_(pointer:fine)]:group-hover:opacity-100 [@media(hover:none)]:scale-100 [@media(hover:none)]:opacity-100">
          {Ico.close(14)}
        </span>
      </span>
      {mode.chipLabel}
    </button>
  );
}


/* The model pill while App re-fetches an empty MindsHub list
   (useModelListRetry): "Loading models" with a spinner and `aria-busy`, then,
   once App's retries have run out, "Couldn't load models" with neither. A
   click retries in both states. One component for both, so a pill that
   settles keeps its focus. */
function ModelsPendingPill({ unavailable, onRetry, onFocusLost }) {
  const { t } = useTranslation('chat');
  const buttonRef = useRef(null);
  useLayoutEffect(() => {
    const button = buttonRef.current;
    /* React runs a layout cleanup before it removes the component's DOM, so
       the button still holds focus here when it had it. */
    return () => {
      if (button && button === document.activeElement) onFocusLost();
    };
  }, [onFocusLost]);
  return (
    <Tooltip content={t(unavailable ? 'composer.model.unavailableTitle' : 'composer.model.loadingTitle')}>
      <button
        ref={buttonRef}
        type="button"
        className="meta-pill"
        aria-busy={unavailable ? undefined : 'true'}
        onClick={() => onRetry?.()}
      >
        <span className="flex items-center gap-[8px] min-w-0">
          <ProviderIcon maker="mindshub" className="text-ink-2" />
          <span className="truncate">{t(unavailable ? 'composer.model.unavailable' : 'composer.model.loading')}</span>
        </span>
        {unavailable ? null : <Spinner className="shrink-0 text-ink-3" />}
      </button>
    </Tooltip>
  );
}

/* Who can see the project, beside its name under the composer (ENG-5823): a
   lock while only its owner can, so a private question stays visibly
   private. Nothing without the project's `access` (desktop). */
const PRIVACY_MARK = {
  [AUDIENCE_CHOICE.PRIVATE]: { icon: Ico.lock, key: 'composer.project.onlyYou' },
  [AUDIENCE_CHOICE.ORG]: { icon: Ico.building, key: 'composer.project.everyone' },
  [AUDIENCE_CHOICE.SPECIFIC]: { icon: Ico.people, key: 'composer.project.shared' },
};

export function ProjectPrivacyMark({ project }) {
  const { t } = useTranslation('chat');
  const mark = PRIVACY_MARK[projectAudienceChoice(project)];
  if (!mark) return null;
  return (
    <Tooltip content={t(mark.key)}>
      <span className="inline-flex text-ink-3" data-testid="composer-project-privacy" data-access={projectAudienceChoice(project)}>
        <span aria-hidden="true" className="inline-flex">{mark.icon(12)}</span>
        <span className="sr-only">{t(mark.key)}</span>
      </span>
    </Tooltip>
  );
}

export default function Composer({
  // Drawn at the end of the row under the box, opposite the project picker.
  metaEnd = null,
  onSend,
  project,
  onProjectChange,
  model,
  onModelChange,
  // Reasoning-effort pick for the current model: a gateway level such as
  // 'low' / 'medium' / 'high', or '' for the model's default. Shown as its
  // own pill next to the model pill (ENG-2591), the same control Code mode
  // uses. Sibling to `model` / `onModelChange`, same optionality.
  effort = '',
  onEffortChange,
  projects,
  models,
  /**
   * Picker metadata: `{modelProviders, modelFamilies, modelEnabled}` from
   * settings. Optional — without it, or when it describes none of the models
   * listed, the menu renders the flat, ungrouped list it always has. That is what
   * a one-item list (ChatView's read-only picker) gets, and what a role pointed at
   * a BYOK provider gets: `modelProviders` is keyed by model id and only ever
   * covers MindsHub's own catalog, so it says nothing about the ids a BYOK role
   * lists even when a MindsHub key is configured.
   * `modelsLoading` true with an empty `models` shows a loading pill in place
   * of the Settings shortcut, and `modelsUnavailable` true shows it settled as
   * "Couldn't load models". A click on either calls `onRetryModels`.
   */
  modelMeta,
  attachments = [],
  connectors = [],
  onNavigateToConnectors,
  onAttachFiles,
  onAddGoogleDriveFiles,
  onAddNotionPages,
  onAddSharePointFiles,
  /** When set with `onUpdateConnectorMute`, Connectors submenu toggles mute (applied when you send). */
  conversationId = null,
  disabledConnections = [],
  onUpdateConnectorMute,
  /** Starts a voice call with the agent (prototype); null hides it from the + menu. */
  onStartVoiceCall = null,
  /** The voice call's button ({label, onClick, live, disabled}, App's
      voiceCallShortcut), drawn in Send's place while the box is empty
      (ENG-5106); null where there is none (no live voice, or a phone, which
      keeps it in the top bar). */
  voiceCall = null,
  /** In the model picker's place: New task in Compare's two pickers
      (ENG-5106). Null keeps the composer's own model and effort pills. */
  modelControl = null,
  /** Shows the dictate mic beside Send (ENG-4630): it fills the box with what
      the person says, through the voice call's lane. */
  dictationAvailable = false,
  /**
   * The shared browser for this task or the next one, shown as a Browser
   * switch in the + menu. Null hides it.
   * @type {{ on: boolean, onChange: (on: boolean) => void, agentLabel: string } | null}
   */
  browserSwitch = null,
  onRemoveAttachment,
  placeholder: placeholderProp,
  disabled = false,
  /** Whether the draft can be sent. Defaults to "has text"; a mode that
      sends an attachment alone, or needs more than its own starter text,
      passes its own rule. */
  canSend = null,
  /** Told the text after each change, typed, pasted or placed, for a caller
      whose guidance depends on it (the own-work mode's "Now add…" hint). */
  onValueChange,
  metaReadOnly = false,
  // Whether the model pill is a fixed label rather than a picker. Defaults
  // to metaReadOnly (ChatView's prior behavior: "model is fixed once a task
  // starts") — ProjectsView overrides this to false since its metaReadOnly
  // is only about locking the project, not the model.
  modelReadOnly = metaReadOnly,
  hideMeta = false,
  hideProjectPicker = false,
  // Quiet text beside the fixed project pill, such as the project page's
  // "· Created by you · <date>". Only the read-only pill takes it.
  metaTrailing = null,
  // When true, the send button is replaced with a stop button that
  // calls onStop (cancel the in-flight stream + scratchpad).
  streaming = false,
  onStop,
  // Optional — invoked with `true` while the user is actively typing
  // and `false` after a short idle window. The home view uses this
  // to wake up the OrbitMorph from idle while the user is typing.
  onTypingChange,
  // Optional `{ text, bump }`. When `bump` changes, the composer's
  // value resets to `text` and the textarea focuses. Used by Edit-
  // and-resend on prior user messages; bump-based so repeated edits
  // of the same text still re-fill the input.
  prefill = null,
  // Optional — when supplied, the project menu shows a "+ New project"
  // row (opens the "Start a new project" modal; with search text and
  // no match it creates inline). Receives `{ name }` (plus
  // `_alreadyCreated` from the modal path) and is expected to resolve
  // to the created project record; we then call `onProjectChange`
  // with it so the new project is pre-selected for the task being
  // composed. When omitted, the row is hidden.
  onCreateProject = null,
  // Selected task mode (ENG-1594) — when set, a removable chip renders in
  // the toolbar next to the + button. The caller owns the selection state
  // (and the matching placeholder); `onClearTaskMode` removes it.
  taskMode = null,
  onClearTaskMode,
  // A use case start that begins from the person's file (one with `attach`):
  // its attach area is drawn inside the box above the text and attaches
  // through the box's own attach.
  startAttach = null,
  // A count that changes when the caller wants the text box focused.
  focusRequest = 0,
  // Names the surface this composer's unsent text belongs to, so a draft
  // survives navigation (every composer unmounts on route change) and doesn't
  // leak between surfaces. Defaults to the conversation for in-chat replies
  // and to the shared "new task" surface otherwise; the project view passes
  // its own so a per-project draft is separate from the home one.
  draftKey = null,
  // Coding mode (MVP, ENG-1656 follow-up): when true, show a harness pill
  // (Anton / Claude Code) independent of `metaReadOnly` (which only locks
  // the project pill). Model selection is separate and requires platform UI;
  // it applies to whichever harness is picked, Anton included.
  codingModeEnabled = false,
  // Whether onSend's 2nd argument carries {harness, model}. Must default to
  // false: ChatView's onSend is handleSendInTask(text, queuedAttachments,
  // opts), where position 2 is a real, differently-shaped parameter — an
  // in-flight-turn message queues by storing whatever lands there as the
  // message's `attachments`, so sending a {harness, model} object there
  // silently corrupts the queue (non-array `.attachments`) instead of
  // failing loudly. Only HomeView/ProjectsView's handleSendFromHome uses
  // this position for meta, so only they opt in.
  sendsMeta = false,
  // Opens the Settings modal to a given section (e.g. 'agent') — same
  // callback App.jsx hands every other "Open Settings" affordance. Used by
  // the Model Router row's settings shortcut below.
  onOpenSettings,
  // The account's configured Coding model (Settings → Model Router →
  // Coding model), a raw model id or undefined/empty if never set.
  // Claude Code needs a real, concrete model and can't use Model Router —
  // when the harness pill switches to Claude Code with nothing picked
  // (e.g. no MindsHub session, so the catalog is empty and there's
  // nothing to choose from), this is what gets auto-selected instead of
  // leaving the picker empty and blocking send.
  codingModelDefault,
  // Which harnesses the pill below offers, per Settings → Coding Mode
  // (default true — an account that never visits that setting sees every
  // harness it's otherwise eligible for). Anton has no enable flag — it's
  // the default agent and always offered.
  harnessClaudeCodeEnabled = true,
}) {
  const { t } = useTranslation('chat');
  const placeholder = placeholderProp === undefined ? t('composer.placeholder') : placeholderProp;
  const surface = draftKey || conversationId || 'new';
  const [value, setValue] = useDraft(surface);
  const [focused, setFocused] = useState(false);
  const [openMenu, setOpenMenu] = useState(null);
  // Output: Doc — the next message asks for its answer as a doc. Held as the
  // surface it was picked on and dropped when that changes, during render as
  // useDraft adopts a surface's text: ChatView keeps one Composer across
  // chats, so a pick made in one chat went out with the next chat's message.
  const [docPick, setDocPick] = useState(null);
  if (docPick && docPick !== surface) setDocPick(null);
  // A deployment without doc tools offers no doc output, and a pick made
  // before /health said so is not sent.
  const docsEnabled = useDocsEnabled();
  const docOutput = docsEnabled && docPick === surface;
  const setDocOutput = (on) => setDocPick(on ? surface : null);
  const [codingHarness, setCodingHarness] = useState('anton');
  // Detected but not gating: shown as a non-blocking hint on the Claude Code
  // option rather than hiding the picker. A user should be able to configure
  // coding mode (and see what it'd send) regardless of whether detection
  // succeeded on this machine — the actual launch still surfaces a clear
  // "command not found" in the opened terminal if the CLI truly isn't there.
  const [claudeCodeInfo, setClaudeCodeInfo] = useState({ installed: false, path: null });

  useEffect(() => {
    if (!codingModeEnabled) return;
    let cancelled = false;
    host.detectClaudeCode().then((info) => {
      if (!cancelled) setClaudeCodeInfo(info || { installed: false, path: null });
    });
    return () => { cancelled = true; };
  }, [codingModeEnabled]);
  /** Project-picker menu state. The menu is a search-first picker:
      one input at the top filters the project list AND doubles as
      the "+ Create '<typed>'" entry when no results match — same
      pattern as Linear/Notion's command palette, so the user goes
      from "I can't find it" to "make it" without changing surfaces.
      `flipUp` anchors the menu above the pill when there's no room
      below (chat composer glued to the viewport bottom). */
  /** Attach menu opens above the composer by default; flip down when clipped (e.g. project view composer at scroll top). */
  const [attachMenuBelow, setAttachMenuBelow] = useState(false);
  const [connectorsOpen, setConnectorsOpen] = useState(false);
  const [gdrivePickerBusy, setGdrivePickerBusy] = useState(false);
  const [notionPickerBusy, setNotionPickerBusy] = useState(false);
  const [updatingConnector, setUpdatingConnector] = useState(false);
  // ChatView reuses this composer across conversations. Guard synchronously
  // against repeat presses, and render pending state for this draft only.
  const sendsInFlightRef = useRef(new Set());
  const [pendingSends, setPendingSends] = useState(() => new Set());
  const busy = updatingConnector || pendingSends.has(surface);
  const [error, setError] = useState('');
  /** True when the caret is currently inside a fenced block. The boolean
      changes much less often than the caret itself, so we track caret
      position in a ref and only set state on the derived flag. */
  const [inFence, setInFence] = useState(false);
  /** "/" slash-command menu: a filterable skill picker above the input.
      `slashTokenStartRef` records the index of the "/" so accept can replace
      the whole "/<frag>" token. Mirrors the project-menu pattern but the
      filter is the composer text itself (no separate search input). */
  const [slashMenuBelow, setSlashMenuBelow] = useState(false);
  const [slashOpen, setSlashOpen] = useState(false);
  const [slashQuery, setSlashQuery] = useState('');
  const [slashIndex, setSlashIndex] = useState(0);
  const slashTokenStartRef = useRef(0);
  const { skills: allSkills } = useSkills();
  const taRef = useRef(null);
  /** Mirror element for the source-mode highlight overlay. Sized and
      styled to match the textarea exactly so the overlay aligns with
      the underlying chars; scrollTop is synced from the textarea's
      onScroll so long content scrolls in lockstep. */
  const overlayRef = useRef(null);
  const fileRef = useRef(null);
  const wrapRef = useRef(null);
  /** Caret position the textarea last reported. Updated on input and
      selection events; consumed by handlers that need the live caret
      without a render cycle. */
  const caretPosRef = useRef(0);
  /** Caret position to apply on the NEXT layout-effect pass — used by
      the setValue fallback path when execCommand('insertText') isn't
      available. Gated on that path only so the execCommand branch
      (which manages its own caret) doesn't collide. */
  const pendingCaretRef = useRef(null);
  /** Positioning context for the attach (+) menu — tight box around the + control so the menu aligns with the activator. */
  const attachAnchorRef = useRef(null);
  const attachMenuRef = useRef(null);

  const navigateToConnectors = useCallback(() => {
    setOpenMenu(null);
    setConnectorsOpen(false);
    onNavigateToConnectors?.();
  }, [onNavigateToConnectors]);

  /** Space we want cleared above the + control before opening the menu upward (~menu height + margin). */
  const ATTACH_MENU_TOP_RESERVE_PX = 200;

  // Typing notifier — fires `onTypingChange(true)` on input and
  // `onTypingChange(false)` after ~1s of inactivity. The home view
  // uses this to wake the OrbitMorph from idle while the user is
  // composing. We hold the timer in a ref so re-renders don't reset
  // it. Deliberately not gated on focus — pasting also counts.
  const typingTimerRef = useRef(null);
  const wasTypingRef = useRef(false);
  const notifyTyping = (active) => {
    if (typeof onTypingChange !== 'function') return;
    if (wasTypingRef.current === active) return;
    wasTypingRef.current = active;
    try { onTypingChange(active); } catch {}
  };
  const bumpTyping = () => {
    notifyTyping(true);
    if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
    // 1-second debounce — once the user pauses for ~1s, signal the
    // host to start the fade-out animation. Resuming typing inside
    // the fade reverses it (the host's CSS transitions handle the
    // mid-flight reversal automatically).
    typingTimerRef.current = setTimeout(() => notifyTyping(false), 1000);
  };
  useEffect(() => () => {
    if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
    // On unmount, bring the orb back to idle if we were the ones who
    // turned it on — otherwise a snapshot stuck in 'thinking' would
    // outlive the component.
    if (wasTypingRef.current) {
      try { onTypingChange?.(false); } catch {}
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const recognitionRef = useRef(null);
  const dictation = useDictation({
    onText: (delta, fresh) => setValue((v) => joinDictated(v, delta, fresh)),
  });

  // All fence-context lookups in this component MUST consume this memoized result.
  // Never call parseFences(value) directly — it walks the full string on every call.
  // Caret and key handlers branch off `parsedFences.fences` instead of reparsing
  // on every keystroke / selection event.
  const parsedFences = useMemo(() => parseFences(value), [value]);

  // Controlled so the Model Router row's settings shortcut can force the
  // popup closed itself — otherwise it lingers open behind the Settings
  // modal the shortcut opens, which reads as a stuck/broken dropdown.
  const [modelMenuOpen, setModelMenuOpen] = useState(false);

  // Don't re-pay the round trip for a menu reopened moments later. -Infinity, not
  // 0: performance.now() is already well past 0 by first render, so a 0 sentinel
  // would read as "refreshed at page load" and skip the first open of the session.
  const modelRefreshedAt = useRef(-Infinity);
  const openModelMenu = useCallback(() => {
    if (!modelMeta?.onRefresh) return;
    if (performance.now() - modelRefreshedAt.current < MODEL_REFRESH_TTL_MS) return;
    modelRefreshedAt.current = performance.now();
    // Fire and forget: the menu opens on the list we already hold and reconciles
    // when the response lands. A click that produces nothing for the length of a
    // network round trip reads as a broken control.
    Promise.resolve(modelMeta.onRefresh()).catch(() => {});
  }, [modelMeta]);

  // Which harnesses the pill offers — Settings → Coding Mode's per-harness
  // enable flags, filtered live. Claude Code's detection hint (installed?)
  // stays a non-blocking title tooltip, not a gate — see claudeCodeInfo above.
  const harnessPickerOptions = useMemo(() => {
    // Anton is always offered — the default agent, with no enable flag.
    const opts = [{ value: 'anton', label: 'Anton' }];
    if (harnessClaudeCodeEnabled) {
      opts.push({
        value: 'claude-code',
        label: 'Claude-Code',
        title: claudeCodeInfo.installed ? undefined : t('composer.claudeCodeNotDetected'),
      });
    }
    return opts;
  }, [harnessClaudeCodeEnabled, claudeCodeInfo.installed, t]);

  // Claude Code needs a real, concrete model for its `--model` flag — no
  // auto-routing concept in the CLI — so Model Router is hidden whenever
  // that harness is the one about to send. Computed once, reused by both
  // modelPickerOptions below and the no-real-models render branch further
  // down (which needs it outside the memo).
  // Requires harnessClaudeCodeEnabled too, not just a stale codingHarness
  // value — e.g. an admin disabling it after it was already selected must
  // not leave the composer still routing to it.
  const isClaudeCode = codingModeEnabled && harnessClaudeCodeEnabled && codingHarness === 'claude-code';

  // What actually gets sent (handleSend below) — never the raw codingHarness
  // state directly, so a pick that has since been disabled (an admin turned
  // Claude Code off between page loads) can't slip through and launch the
  // external CLI despite the toggle being off.
  const effectiveHarness = !codingModeEnabled
    ? 'anton'
    : (harnessPickerOptions.some((o) => o.value === codingHarness)
      ? codingHarness
      : (harnessPickerOptions[0]?.value || 'anton'));

  // Effort levels the picked model advertises; null (no pill) when it has
  // none or the catalog hasn't loaded. The
  // pill always shows the level the task will run at: the explicit pick,
  // else the effort saved beside the planning model in Settings, else the
  // model's own default. The middle step mirrors the server: an empty pick
  // sends no effort, and the server then applies the saved planning effort
  // only when the picked model is the saved planning model; any other model
  // runs at its own default.
  const effortLevels = useMemo(
    () => effortLevelsFor(model?.id, modelMeta?.modelEfforts),
    [model?.id, modelMeta?.modelEfforts],
  );
  const savedEffortApplies = Boolean(model?.id)
    && modelMeta?.planningModelStored !== false
    && model.id === modelMeta?.planningModel;
  const resolvedEffort = effortLevels
    ? (resolveEffort(effort, savedEffortApplies ? modelMeta?.planningReasoningEffort : null, effortLevels)
      ?? effortLevels.levels[0])
    : '';

  // With platform UI off, the operator's picker (lib/modelPicker) also sets
  // which efforts users may pick: on the picked model, or with "Operator
  // default" on both role models. The pill leads with "Default", which
  // sends no effort, so it never names a level the question won't run at.
  const operatorPicker = modelPickerMode() !== 'off';
  const modelId = model?.id;
  const operatorLevels = useMemo(
    () => (operatorPicker ? operatorEffortLevels(modelId && modelId !== MODEL_ROUTER_ID ? modelId : null) : []),
    [operatorPicker, modelId],
  );

  // Drop a pick the current model does not offer, so the pill never names a
  // level the request will not send (Code mode does the same in
  // useNewTaskDraft). Only a known entry can veto a pick: a model missing
  // from the map may mean the catalog has not loaded, or that the MindsHub
  // bucket failed and the server sent only the direct-provider entries, and
  // neither is a reason to throw away a saved choice. The operator's list
  // is in the page from the start, so there a model missing from it offers
  // no level.
  const knownLevels = operatorPicker ? operatorLevels : modelMeta?.modelEfforts?.[model?.id]?.efforts;
  useEffect(() => {
    if (effort && knownLevels && !knownLevels.includes(effort)) onEffortChange?.('');
  }, [effort, knownLevels, onEffortChange]);

  // No provider configured (MindsHub or BYOK) leaves `models` (the real
  // catalog — recommendedModelOptions returns [] for an unconfigured
  // provider) empty. Claude Code still needs its own real model regardless,
  // so this only applies to the Anton-routed picker.
  const noRealModels = !isClaudeCode && (models?.length || 0) === 0 && !!onOpenSettings;
  /* Where MindsHub is configured, the empty catalog is one App is still
     fetching (useModelListRetry), so the pill says so, or says the models
     couldn't load once App's retries have run out, and a click retries. */
  const modelsUnavailable = noRealModels && Boolean(modelMeta?.modelsUnavailable);
  const modelsPending = modelsUnavailable || (noRealModels && Boolean(modelMeta?.modelsLoading));

  /* When the models arrive, a screen reader hears it through a live region
     that stays mounted, since aria-live announces changes and the region has
     to be there and empty first. A keyboard user whose focus was on the
     pending pill lands on the picker that replaces it (ModelSelect and
     Combobox spread their other props, `ref` included, onto the trigger),
     not on the page body. */
  const [modelsAnnouncement, setModelsAnnouncement] = useState('');
  const modelsWerePendingRef = useRef(false);
  const modelsPillHadFocusRef = useRef(false);
  const modelPickerRef = useRef(null);
  const onModelsPillFocusLost = useCallback(() => { modelsPillHadFocusRef.current = true; }, []);
  useEffect(() => {
    const arrived = modelsWerePendingRef.current && !modelsPending && (models?.length || 0) > 0;
    modelsWerePendingRef.current = modelsPending;
    if (modelsPending) {
      setModelsAnnouncement('');
      return;
    }
    if (arrived) {
      setModelsAnnouncement(t('composer.model.loaded'));
      if (modelsPillHadFocusRef.current) modelPickerRef.current?.focus();
    }
    modelsPillHadFocusRef.current = false;
  }, [modelsPending, models, t]);

  // With platform UI off, the operator's picker (lib/modelPicker) shows only
  // the models the operator offers. With none offered it shows nothing at
  // all, never the Settings shortcut, which that build hides.
  const operatorModels = useMemo(
    () => (operatorPicker ? offeredModels(models, modelMeta?.modelEnabled) : []),
    [operatorPicker, models, modelMeta?.modelEnabled],
  );
  const showModelControl = PLATFORM_UI || operatorModels.length > 0;

  // Flat options for <ModelSelect> — the same searchable, bounded-height,
  // provider-grouped picker the Settings model rows use (ui/Combobox).
  // ModelSelect groups internally (lib/modelCatalog), so this only builds the
  // per-row tag/provider metadata, mirroring settingsTransform's
  // buildModelOptions so the two pickers can't drift apart again.
  const modelPickerOptions = useMemo(() => {
    if (operatorPicker && !isClaudeCode) {
      // The operator's own model leads, pinned above every section: no
      // MindsHub group and no settings gear, since this build has neither.
      return [
        {
          value: MODEL_ROUTER_ID,
          label: operatorDefaultLabel(),
          title: t('composer.model.operatorDefaultTitle'),
          pin: 'top',
        },
        ...buildModelPickerOptions(operatorModels, modelMeta),
      ];
    }
    const [routerOptions, otherOptions] = splitRouterOptions(buildModelPickerOptions(models, modelMeta), modelMeta);
    // Claude Code runs one fixed model, so router models (Auto) don't apply.
    if (isClaudeCode) return otherOptions;
    // Auto leads the MindsHub section, then "Model Router" (defer to Settings);
    // grouping keeps this order within the section.
    return [
      ...routerOptions,
      {
        value: MODEL_ROUTER_ID,
        label: modelRouterLabel(),
        maker: 'mindshub',
        info: t('composer.model.routerTitle'),
        // What it will run: the pill's one line, and the row's note.
        ...routerDetailFields(modelRouterStatus(models, modelMeta, effort)),
        // stopPropagation: a plain click on this row would otherwise also
        // fire Base UI's Combobox.Item select handler (it listens on the
        // row itself), selecting Model Router as a side effect of opening
        // Settings. Closing the popup first (setModelMenuOpen(false))
        // avoids it lingering open behind the Settings modal this opens.
        ...(onOpenSettings ? {
          action: (
            <Tooltip content={t('composer.model.routerSettings')}>
              <button
                type="button"
                aria-label={t('composer.model.routerSettings')}
                className="composer-icon shrink-0"
                onClick={(e) => {
                  e.stopPropagation();
                  setModelMenuOpen(false);
                  onOpenSettings('agent');
                }}
                onMouseDown={(e) => e.stopPropagation()}
              >
                {Ico.settings(14)}
              </button>
            </Tooltip>
          ),
        } : {}),
      },
      ...otherOptions,
    ];
  }, [models, modelMeta, effort, isClaudeCode, onOpenSettings, operatorPicker, operatorModels, t, setModelMenuOpen]);

  // True once the picked model isn't valid for Claude Code: nothing picked,
  // Model Router or a router model (both hidden under this harness).
  const routerMeta = { routerModels: modelMeta?.routerModels, modelProviders: modelMeta?.modelProviders };
  const needsClaudeCodeModel = isClaudeCode && !isClaudeCodeModel(model?.id, routerMeta);
  // A router saved as the Coding model can't run Claude Code either, so the first
  // enabled fixed model the picker offers takes its place.
  const claudeCodeFallback = isClaudeCodeModel(codingModelDefault, routerMeta)
    ? codingModelDefault
    : (isClaudeCode && codingModelDefault
      ? modelPickerOptions.find((o) => !o.disabled && isClaudeCodeModel(o.value, routerMeta))?.value || null
      : null);

  // Falls back to the account's configured Coding model (Settings → Model
  // Router → Coding model) so switching to Claude Code with no MindsHub
  // session (empty catalog, nothing to pick) doesn't leave the task
  // unlaunchable — used both to keep the pill in sync (effect below) and
  // as a same-tick safety net in handleSend, in case Send fires before
  // that effect's onModelChange round-trips back down as a prop.
  const effectiveModelId = (needsClaudeCodeModel && claudeCodeFallback) ? claudeCodeFallback : model?.id;

  // Sync the visible pill: without this, the picker would show blank (or
  // a stale Model Router label) even though handleSend is about to send
  // the Coding model default underneath it.
  useEffect(() => {
    if (!needsClaudeCodeModel || !claudeCodeFallback) return;
    const found = modelPickerOptions.find((o) => o.value === claudeCodeFallback);
    onModelChange({ id: claudeCodeFallback, name: found?.label || claudeCodeFallback });
    // onModelChange intentionally omitted: some callers (ChatView) pass a
    // fresh closure every render, which would refire this every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needsClaudeCodeModel, claudeCodeFallback, modelPickerOptions]);

  // The overlay is absolutely positioned with `inset: 0`, so it follows
  // the shell (which sizes to the textarea) with no height bookkeeping here.
  useFitTextarea(taRef, value);

  // After every commit: apply any pending caret position from the
  // setValue fallback path, then re-derive `inFence` from the current
  // textarea state. Runs before paint (useLayoutEffect) so the visual
  // indicator can't lag a frame behind the caret. Only sets state when
  // the boolean actually flips — flat int updates stay on the ref.
  useLayoutEffect(() => {
    const ta = taRef.current;
    if (!ta) return;
    if (pendingCaretRef.current != null) {
      const target = pendingCaretRef.current;
      // A [start, end] tuple selects a range (prefill placeholder
      // highlighting); a bare number parks a collapsed caret.
      if (Array.isArray(target)) {
        try { ta.setSelectionRange(target[0], target[1]); } catch { /* out-of-range: skip */ }
      } else {
        ta.selectionStart = ta.selectionEnd = target;
      }
      pendingCaretRef.current = null;
    }
    const pos = ta.selectionStart;
    caretPosRef.current = pos;
    const next = fenceCtxAtParsed(parsedFences.fences, pos) !== null;
    setInFence((prev) => (prev === next ? prev : next));
    // Re-sync overlay scroll after any value change so the freshly
    // re-laid-out overlay matches the textarea's current scrollTop.
    if (overlayRef.current) {
      overlayRef.current.scrollTop = ta.scrollTop;
      overlayRef.current.scrollLeft = ta.scrollLeft;
    }
  });

  // Refresh the caret-position ref + derived inFence flag on selection
  // events. Cheap: an int write to a ref plus a setState that no-ops
  // unless the boolean actually changes. Memoized on `parsedFences` so
  // every invocation closes over the latest cached parse result without
  // forcing a re-parse of `value`.
  const syncCaret = useCallback(() => {
    const ta = taRef.current;
    if (!ta) return;
    const pos = ta.selectionStart;
    caretPosRef.current = pos;
    const next = fenceCtxAtParsed(parsedFences.fences, pos) !== null;
    setInFence((prev) => (prev === next ? prev : next));
  }, [parsedFences]);

  // Mirror the textarea's scroll position onto the overlay so long
  // content stays char-for-char aligned through wheel/keyboard scroll.
  const handleScroll = (e) => {
    const ta = e.currentTarget;
    if (overlayRef.current) {
      overlayRef.current.scrollTop = ta.scrollTop;
      overlayRef.current.scrollLeft = ta.scrollLeft;
    }
  };

  // execCommand('insertText') routes the mutation through the
  // browser's native undo stack, so Cmd+Z reverses just the inserted
  // snippet rather than the whole controlled-textarea state. Falls
  // back to a setValue path (handled by the caller via
  // `pendingCaretRef`) when execCommand returns false — Firefox can be
  // spotty here, especially inside React-controlled textareas, but
  // Chromium/Electron handles it cleanly.
  const insertTextWithUndo = (text, caretAfter) => {
    const ta = taRef.current;
    if (!ta) return false;
    if (document.activeElement !== ta) ta.focus();
    try {
      if (document.execCommand('insertText', false, text)) {
        ta.selectionStart = ta.selectionEnd = caretAfter;
        return true;
      }
    } catch {
      // Future Chromium may throw on the deprecated API. Fall through
      // to the caller's setValue fallback.
    }
    return false;
  };

  // ── "/" slash-command menu ─────────────────────────────────────────
  // Recompute the active slash token from the text + caret. Called on every
  // input/caret change; opens the menu when the caret sits in a "/<frag>"
  // token and closes it otherwise.
  const refreshSlash = useCallback((text, caret) => {
    const tok = detectSlashToken(text, caret);
    if (tok) {
      slashTokenStartRef.current = tok.start;
      setSlashQuery(tok.query);
      setSlashIndex(0);
      if (wrapRef.current) {
        const r = wrapRef.current.getBoundingClientRect();
        setSlashMenuBelow(r.top < 340);
      }
      setSlashOpen(true);
    } else {
      setSlashOpen((prev) => (prev ? false : prev));
    }
  }, []);

  // The menu items: a small built-in action row (matching the reference) plus
  // the live skills filtered by the typed fragment. Reads the shared store, so
  // saving/deleting a skill anywhere updates this list with no reload.
  const slashItems = useMemo(() => {
    if (!slashOpen) return [];
    const builtins = [
      { id: 'add-files', label: 'add-files', hint: t('composer.slash.openFilePicker'), kind: 'action' },
    ];
    const currentProject = project?.name;
    const skillRows = (allSkills || [])
      .filter((s) => {
        if (s.enabled === false) return false;
        const skillProject = s.projects?.[0] || s.project;
        if (!skillProject) return true;
        return skillProject === currentProject;
      })
      .map((s) => ({
        id: `skill:${s.label}`, label: s.label, hint: s.description || '', kind: 'skill', name: s.label,
      }));
    const all = [...builtins, ...skillRows];
    if (!slashQuery) return all;
    return all.filter(
      (i) => i.label.toLowerCase().includes(slashQuery) || (i.hint || '').toLowerCase().includes(slashQuery),
    );
  }, [slashOpen, slashQuery, allSkills, project, t]);

  const closeSlash = useCallback(() => setSlashOpen((prev) => (prev ? false : prev)), []);
  // Blur closes the menu after a short delay so a click on a menu row still
  // lands. Focus cancels the pending close, so a quick click back into the box
  // keeps the menu. The timer is cleared on unmount so it never sets state
  // afterwards.
  const closeSlashTimerRef = useRef(null);
  const closeSlashSoon = () => {
    clearTimeout(closeSlashTimerRef.current);
    closeSlashTimerRef.current = setTimeout(closeSlash, 120);
  };
  useEffect(() => () => clearTimeout(closeSlashTimerRef.current), []);

  // Known skill names — the overlay colours only "/<known-skill>" tokens (not
  // arbitrary slashes like a file path), matching how the sent message tints
  // mentions. Kept as a Set for O(1) membership in the highlighter.
  const mentionNames = useMemo(
    () => new Set((allSkills || []).map((s) => s.label).filter(Boolean)),
    [allSkills],
  );

  // Accept an item: actions run after stripping the "/frag" token; skills are
  // inserted as a plain "/slug " mention (no backticks). The overlay + the sent
  // message colour any "/<known-skill>" token in the brand accent, so the
  // mention reads distinctly without literal backtick characters. Replacement
  // goes through insertTextWithUndo so Cmd+Z reverses it.
  const acceptSlash = useCallback((item) => {
    if (!item) return;
    const ta = taRef.current;
    const caret = ta ? ta.selectionStart : caretPosRef.current;
    const start = slashTokenStartRef.current;
    setSlashOpen(false);
    if (item.kind === 'action') {
      const next = value.slice(0, start) + value.slice(caret);
      pendingCaretRef.current = start;
      setValue(next);
      // The one action row opens the file picker.
      requestAnimationFrame(() => { try { fileRef.current?.click(); } catch { /* noop */ } });
      return;
    }
    const mention = '/' + item.name + ' ';
    const caretAfter = start + mention.length;
    if (ta) { ta.focus(); try { ta.setSelectionRange(start, caret); } catch { /* noop */ } }
    if (!insertTextWithUndo(mention, caretAfter)) {
      pendingCaretRef.current = caretAfter;
      setValue(value.slice(0, start) + mention + value.slice(caret));
    }
  }, [value, setValue]);

  // Task-mode change (select from the pill row or clear via the chip) moves
  // focus into the textarea: the user's next act is typing, and for a screen
  // reader the focus event reads out the freshly-swapped placeholder — the
  // otherwise-silent mode switch gets announced (ENG-1594 review finding).
  const prevTaskModeRef = useRef(taskMode);
  useEffect(() => {
    if (prevTaskModeRef.current === taskMode) return;
    prevTaskModeRef.current = taskMode;
    taRef.current?.focus();
  }, [taskMode]);

  useEffect(() => {
    if (focusRequest) taRef.current?.focus();
  }, [focusRequest]);

  const pendingSendRef = useRef(null);
  const [sendTick, setSendTick] = useState(0);
  // Edit-and-resend: when ChatView bumps `prefill`, drop the supplied
  // text into the composer and focus the textarea so the user can
  // immediately tweak + send. Guarded on `bump > 0` so the initial
  // `{text: '', bump: 0}` doesn't clobber a draft on mount.
  //
  // Optional `prefill.select = [start, end]` pre-selects that range
  // instead of parking the caret at the end — the home suggestion chips
  // use it to highlight their [type here] placeholder so the first
  // keystroke replaces it.
  //
  // `prefill.append` is the queue-drain case (a question appeared while
  // messages were queued): that text is handed BACK to the user, so it joins
  // the current draft instead of destroying it. Edit-and-resend and the home
  // chips leave `append` unset and keep the replace semantics.
  useEffect(() => {
    if (!prefill || !prefill.bump) return;
    const incoming = prefill.text || '';
    const ta = taRef.current;
    setError('');
    if (prefill.append) {
      // The updater form rather than this effect's `value` closure (deps are
      // only `prefill?.bump`, so it can be a render behind) or `ta.value`:
      // `useDraft` documents the updater as reading `getDraft(key)`, which is
      // current even on the render where the surface key just changed.
      setValue((prev) => {
        const next = prev ? `${prev}\n${incoming}` : incoming;
        // Caret at the end, queued for the post-commit layout effect — setting
        // it via rAF raced React's value commit.
        pendingCaretRef.current = [next.length, next.length];
        return next;
      });
      ta?.focus();
      return;
    }
    const text = incoming;
    const sel = Array.isArray(prefill.select) ? prefill.select : [text.length, text.length];
    if (ta && ta.value === text) {
      // Same text re-prefilled — no re-render coming, so the layout
      // effect won't fire; apply the selection directly.
      ta.focus();
      try { ta.setSelectionRange(sel[0], sel[1]); } catch {}
    } else {
      // Queue the selection for the post-commit layout effect. Setting
      // it via rAF raced React's value commit (the range clamped to the
      // still-empty textarea and collapsed to 0).
      pendingCaretRef.current = sel;
      setValue(text);
      ta?.focus();
    }
    // `prefill.send` sends the text as if Send were pressed, once it is the
    // composer's value and onSend is this render's, so the model and the
    // caller's state ride along as on any send. The tick re-renders even when
    // the text was already there.
    if (prefill.send && text.trim()) {
      pendingSendRef.current = text;
      setSendTick((n) => n + 1);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefill?.bump]);
  // handleSend is declared further down; the ref holds this render's.
  const handleSendRef = useRef(null);
  useEffect(() => {
    if (pendingSendRef.current === null || value !== pendingSendRef.current) return;
    pendingSendRef.current = null;
    handleSendRef.current();
  }, [value, sendTick]);

  // Close the open meta-pill menu on any press that isn't on the menu
  // popup itself or a trigger pill. The previous version only closed on
  // presses OUTSIDE the whole composer (`!wrapRef.contains`), which
  // wrongly treated the chat input (also inside the composer) as "inside
  // the menu" — so clicking the textarea left the menu open. Scoping to
  // `.menu` (any popup) + the trigger pills closes it for everything
  // else, the textarea included.
  useEffect(() => {
    if (!openMenu) return undefined;
    const handler = (e) => {
      const t = e.target;
      // Inside the open popup → keep open (items close themselves onClick).
      if (t?.closest?.('.menu')) return;
      // On a trigger pill → let its own onClick toggle it (closing here
      // would race it straight back open).
      if (t?.closest?.('.meta-pill, .composer-icon')) return;
      setOpenMenu(null);
      setConnectorsOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [openMenu]);

  const updateAttachPlacement = () => {
    const anchor = attachAnchorRef.current;
    if (!anchor) return;
    const r = anchor.getBoundingClientRect();
    const measured = attachMenuRef.current?.offsetHeight;
    const reserve = Math.max(measured ?? 0, ATTACH_MENU_TOP_RESERVE_PX) + 24;
    setAttachMenuBelow(r.top < reserve);
  };

  useLayoutEffect(() => {
    if (openMenu !== 'attach') return;
    updateAttachPlacement();
  }, [openMenu, connectorsOpen, busy, disabled]);

  // `[image N]` for each image just attached, at the caret (lib/imageRefs).
  // A caller whose onAttachFiles returns nothing gets no references.
  const insertRefsForAdded = (numbers) => {
    if (!numbers.length) return;
    const ta = taRef.current;
    const current = ta ? ta.value : value;
    const caret = ta ? ta.selectionEnd : current.length;
    const next = insertImageRefs(current, caret, numbers);
    if (ta) {
      if (document.activeElement !== ta) ta.focus();
      try { ta.setSelectionRange(caret, caret); } catch { /* noop */ }
    }
    const inserted = next.text.slice(caret, caret + next.text.length - current.length);
    if (!insertTextWithUndo(inserted, next.caret)) {
      pendingCaretRef.current = next.caret;
      setValue(next.text);
    }
  };

  // Removing an image renumbers the later ones, so the text's references are
  // rewritten to match and the removed image's own are dropped. References
  // the person deleted by hand never remove an image.
  const removeAttachment = onRemoveAttachment ? (id) => {
    const removed = imageRefNumbers(attachments).get(id);
    if (removed != null) {
      const ta = taRef.current;
      const caret = ta ? ta.selectionStart : value.length;
      const next = removeImageRef(value, removed, caret);
      if (next.text !== value) {
        pendingCaretRef.current = next.caret;
        setValue(next.text);
      }
    }
    onRemoveAttachment(id);
  } : undefined;

  async function handleAttachFiles(files) {
    if (!files?.length || !onAttachFiles) return;
    setError('');
    // The draft before these files joined it, so the new images are
    // numbered after the ones already there.
    const before = attachments;
    try {
      const added = await Promise.resolve(onAttachFiles(files));
      insertRefsForAdded(imageRefNumbersForAdded(before, added));
      setOpenMenu(null);
      // The picker's menu item unmounts with the menu, which leaves focus on
      // the page, so Enter would do nothing until the reader clicks back in.
      taRef.current?.focus();
    } catch (err) {
      setError(err.message || t('composer.errors.attachFiles'));
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  async function handleAddGoogleDriveFiles() {
    if (!onAddGoogleDriveFiles || gdrivePickerBusy) return;
    setError('');
    setGdrivePickerBusy(true);
    setOpenMenu(null);
    try {
      await Promise.resolve(onAddGoogleDriveFiles(project?.name));
    } catch (err) {
      setError(err.message || t('composer.errors.addGoogleDriveFiles'));
    } finally {
      setGdrivePickerBusy(false);
    }
  }

  async function handleAddNotionPages() {
    if (!onAddNotionPages || notionPickerBusy) return;
    setError('');
    setNotionPickerBusy(true);
    setOpenMenu(null);
    try {
      await Promise.resolve(onAddNotionPages(project?.name));
    } catch (err) {
      setError(err.message || 'Could not add Notion pages.');
    } finally {
      setNotionPickerBusy(false);
    }
  }

  // Drag OS files onto the composer to attach them to the message.
  const { isDragging: filesDragging, dropHandlers: fileDropHandlers } = useFileDrop({
    onFiles: handleAttachFiles,
    disabled: disabled || busy || !onAttachFiles,
  });

  // Paste (⌘V) an image/gif/file straight into the composer. A <textarea>
  // can't hold binary clipboard data, so without this the paste is a silent
  // no-op. Route any file items to the same attach path as drag-drop and the
  // file picker; a plain-text paste carries no file items and falls through
  // to the textarea's default handling.
  const handlePaste = (event) => {
    if (disabled || busy || !onAttachFiles) return;
    // Read the clipboard and consume the event BEFORE anything else — both need
    // the live event. Renaming is sync on purpose (see lib/clipboardImageName):
    // making this handler async would let an Enter right after Ctrl+V send the
    // message before the attachment chip exists. ENG-1100.
    const files = extractClipboardFiles(event.clipboardData);
    if (!files.length) return;
    event.preventDefault();
    handleAttachFiles(renameClipboardImages(files));
  };

  function isConnectionDisabled(connector) {
    return normalizeComposerDisabledConnections(disabledConnections).some((d) => matchesConnectionEntry(d, connector));
  }

  const canMuteConnectors = typeof onUpdateConnectorMute === 'function';

  async function setConnectorUseInChat(connector, useInChat) {
    if (!canMuteConnectors) return;
    setUpdatingConnector(true);
    setError('');
    try {
      await Promise.resolve(onUpdateConnectorMute(connector, useInChat));
    } catch (err) {
      setError(err?.message || t('composer.errors.updateDatasource'));
    } finally {
      setUpdatingConnector(false);
    }
  }

  const sendable = canSend ? canSend(value) : Boolean(value.trim());
  // The voice call takes Send's place while nothing is written or attached,
  // as ChatGPT's does; a call running with nothing to click shows no button
  // (its card ends it), as the old launcher did.
  const voiceCallShown = Boolean(voiceCall && !(voiceCall.live && !voiceCall.onClick));
  // Each image's number, shown on its chip as in the text's `[image N]`.
  const imageRefs = useMemo(() => imageRefNumbers(attachments), [attachments]);
  const showsVoice = voiceCallShown && !value.trim() && !(attachments?.length);
  useEffect(() => {
    onValueChange?.(value);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  const handleSend = async () => {
    if (sendsInFlightRef.current.has(surface)) return;
    // What is sent is what is in the box: dictation stops with it.
    if (dictation.active) dictation.stop();
    if (disabled || !sendable) return;
    sendsInFlightRef.current.add(surface);
    setPendingSends(new Set(sendsInFlightRef.current));
    try {
      // Model selection always rides along (it applies to Anton too, not
      // just coding mode); harness only matters once coding mode is on —
      // otherwise every task is implicitly Anton regardless of local state.
      // See `sendsMeta` above for why this can't unconditionally be onSend's
      // 2nd argument. `effectiveHarness`/`effectiveModelId` (not the raw
      // `codingHarness`/`model?.id`) so a same-tick send can't slip through
      // with a disabled harness or nothing pickable for Claude Code.
      //
      // "Write it as a doc" rides with this message the same way: parked for
      // whichever turn started next, it went to the wrong message when this
      // one queued, waited on a provider, or became an answer. ChatView's
      // onSend takes options third (see `sendsMeta`).
      const output = docOutput ? { output: 'doc' } : null;
      const result = sendsMeta
        ? onSend(value.trim(), { harness: effectiveHarness, model: effectiveModelId, ...output })
        : output ? onSend(value.trim(), null, output) : onSend(value.trim());
      await Promise.resolve(result);
      // A slow upload or queue check may outlive the draft it submitted.
      setValue((current) => current === value ? '' : current);
      setDocOutput(false);
      // Clear the error only AFTER a successful send. Clearing it up
      // front meant a user hammering Send/Enter on a failing send wiped
      // the error before they could read it — the failure looked like a
      // silent no-op.
      setError('');
      if (taRef.current) taRef.current.style.height = 'auto';
    } catch (err) {
      setError(err?.message || t('composer.errors.send'));
    } finally {
      sendsInFlightRef.current.delete(surface);
      setPendingSends(new Set(sendsInFlightRef.current));
    }
  };
  useInsertionEffect(() => { handleSendRef.current = handleSend; });

  useEffect(() => () => {
    const rec = recognitionRef.current;
    if (rec) { try { rec.abort(); } catch {} }
  }, []);

  // Which usage warning, if any, to tuck above the input. App provides the
  // polled usage; the pick decides whether the free allowance or the paid
  // balance is what the next turn spends.
  const hubUsage = useContext(HubUsageContext);
  // On Plus or Pro, a pick the plan does not cover runs on the wallet, so its
  // bar speaks of the wallet rather than the plan's windows (ENG-4186).
  const pickCoveredByTier = modelMeta?.modelCoveredByTier?.[model?.id ?? model] ?? null;
  const usageWarning = useMemo(
    () => (hubUsage ? deriveComposerWarning(hubUsage.usage, {
      providerType: hubUsage.providerType, model, coveredByTier: pickCoveredByTier,
    }) : null),
    [hubUsage, model, pickCoveredByTier],
  );
  // What the bar would say for ANY pick, not just the current one. Two things
  // read it: "healthy" for forgetting closed bars, and the height reservation
  // below.
  const anyPickWarning = useMemo(
    () => (hubUsage?.usage?.reachable
      ? deriveComposerWarning(hubUsage.usage, { providerType: hubUsage.providerType, model: null })
      : null),
    [hubUsage],
  );
  // "Healthy" means nothing to WARN about for any pick, not merely that the
  // current paid model hides the free-token warnings.
  const usageHealthy = !!hubUsage?.usage?.reachable && !anyPickWarning;
  const [noConnectorsBefore, noConnectorsAfter = ''] = t('composer.menu.noConnectors', { link: INLINE_SLOT }).split(INLINE_SLOT);

  return (
    <div ref={wrapRef} {...fileDropHandlers} className="relative w-full max-w-[var(--composer-max-width,_640px)]">
      {/* The model list's live region (above) sits here, at the root, not
          beside the model pill. An open modal hides the page behind it
          through Base UI's markOthers, which keeps every `[aria-live]`
          element and its ancestors exposed and hides their siblings instead.
          Beside the pill, that set aria-hidden on the Stop button itself and
          emptied its name; here it hides whole containers, as before. */}
      {showModelControl && !modelReadOnly && (
        <span className="sr-only" role="status" aria-live="polite">{modelsAnnouncement}</span>
      )}
      <FileDropOverlay active={filesDragging} label={t('composer.dropFiles')} />
      <input
        ref={fileRef}
        type="file"
        multiple
        hidden
        onChange={(event) => handleAttachFiles(event.target.files)}
      />

      <div className="w-full">
        {/* Usage bar (ENG-1782): free tokens / balance running low, shown
            here rather than in the conversation so it is in view when the
            next task starts and never becomes part of the task history. */}
        <UsageBar
          warning={usageWarning}
          isBillingOwner={!!hubUsage?.usage?.isBillingOwner}
          usageKnown={usageHealthy}
          onViewUsage={onOpenSettings ? () => onOpenSettings('usage') : null}
        />
        <ComposerFrame className={`composer-wrap${inFence ? ' in-fence' : ''}`} focused={focused}>

          {/* "/" slash-command menu — anchored to composer-wrap so it appears
              just above/below the textarea, not below the toolbar. */}
          {slashOpen && slashItems.length > 0 && (
            <div
              role="listbox"
              aria-label={t('composer.slash.ariaLabel')}
              onMouseDown={(e) => e.preventDefault()}
              className={`menu left-0 right-0 max-h-[min(50vh,320px)] overflow-y-auto${slashMenuBelow ? ' menu--drop-down' : ''}`}
              style={{
                ...(slashMenuBelow
                  ? { top: 'calc(100% + 8px)', bottom: 'auto' }
                  : { top: 'auto', bottom: 'calc(100% + 8px)' }),
                // cascade-forced: legacy .menu sets padding:6px + z-index:50;
                // this menu needs 4px/0 padding and z-40, and a same-property
                // Tailwind utility would lose to .menu (loads after Tailwind).
                padding: '4px 0', zIndex: 40,
              }}
            >
              {slashItems.map((item, i) => {
                const active = i === Math.min(slashIndex, slashItems.length - 1);
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="option"
                    aria-selected={active}
                    className={`menu-item${active ? ' !bg-surface-2' : ''}`}
                    onMouseEnter={() => setSlashIndex(i)}
                    onClick={() => acceptSlash(item)}
                  >
                    <span className="inline-flex text-ink-2">
                      {item.kind === 'action' ? Ico.upload(14) : Ico.cube(14)}
                    </span>
                    <span className="flex-1 min-w-0 truncate text-left">
                      {item.label}
                    </span>
                    {item.hint && (
                      <span className="text-ink-3 text-[11.5px] truncate max-w-[46%]">
                        {item.hint}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
          {startAttach && (
            <StartAttach start={startAttach} onAttachFiles={handleAttachFiles} disabled={disabled || busy || !onAttachFiles} />
          )}
          {attachments.length > 0 && (
            <div className="attachment-strip">
              {attachments.map((attachment) => (
                <AttachmentChip
                  key={attachment.id}
                  attachment={attachment}
                  imageRef={imageRefs.get(attachment.id)}
                  onRemove={removeAttachment}
                />
              ))}
            </div>
          )}

          <div className="composer-input-shell">
            <div
              ref={overlayRef}
              className="composer-textarea-overlay"
              aria-hidden="true"
            >
              <HighlightOverlay text={value} mentionNames={mentionNames} />
            </div>
            <textarea
            ref={taRef}
            className="composer-textarea"
            // The touch keyboard's key reads "return", not "send" (ENG-5266).
            enterKeyHint={plainEnterSends() ? 'send' : 'enter'}
            placeholder={placeholder}
            disabled={disabled}
            value={value}
            onChange={(e) => { setValue(e.target.value); bumpTyping(); refreshSlash(e.target.value, e.target.selectionStart); }}
            onPaste={handlePaste}
            onFocus={() => { setFocused(true); clearTimeout(closeSlashTimerRef.current); }}
            onBlur={() => { setFocused(false); closeSlashSoon(); }}
            onSelect={(e) => { syncCaret(); refreshSlash(e.target.value, e.target.selectionStart); }}
            onClick={(e) => { syncCaret(); refreshSlash(e.target.value, e.target.selectionStart); }}
            onScroll={handleScroll}
            onKeyDown={(e) => {
              if (disabled) return;

              // (S) Slash-command menu: intercept navigation/accept BEFORE the
              // send / fence logic so Enter picks an item instead of sending.
              if (slashOpen && slashItems.length > 0) {
                const n = slashItems.length;
                const idx = Math.min(slashIndex, n - 1);
                if (e.key === 'ArrowDown') { e.preventDefault(); setSlashIndex((idx + 1) % n); return; }
                if (e.key === 'ArrowUp')   { e.preventDefault(); setSlashIndex((idx - 1 + n) % n); return; }
                if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); acceptSlash(slashItems[idx]); return; }
                if (e.key === 'Escape')    { e.preventDefault(); closeSlash(); return; }
              }
              const ta = e.currentTarget;
              const pos = ta.selectionStart;
              const txt = value;
              const fences = parsedFences.fences;

              if (e.key === 'Enter') {
                // (A) Cmd/Ctrl+Enter sends from anywhere — including
                // inside a fence and even with Shift held.
                if (e.metaKey || e.ctrlKey) {
                  e.preventDefault();
                  handleSend();
                  return;
                }
                // Shift+Enter: default browser newline. So is a plain Enter
                // on a touch keyboard, where the send button sends (ENG-5266).
                if (e.shiftKey || !plainEnterSends()) return;

                // Inside a fenced block — Enter inserts a newline, never sends.
                const ctx = fenceCtxAtParsed(fences, pos);
                if (ctx) {
                  e.preventDefault();
                  if (!insertTextWithUndo('\n', pos + 1)) {
                    pendingCaretRef.current = pos + 1;
                    setValue(txt.slice(0, pos) + '\n' + txt.slice(pos));
                  }
                  return;
                }

                // (F) Closing-fence line ergonomics — if the caret is on
                // a paired closing fence line, insert a content line
                // ABOVE the closer and land on it, staying inside the
                // (now-extended) block.
                const lineStart = txt.lastIndexOf('\n', pos - 1) + 1;
                const onCloser = fences.find(
                  (f) => f.char === lineStart && !f.isOpening,
                );
                if (onCloser) {
                  e.preventDefault();
                  ta.selectionStart = ta.selectionEnd = lineStart;
                  if (!insertTextWithUndo('\n', lineStart)) {
                    pendingCaretRef.current = lineStart;
                    setValue(txt.slice(0, lineStart) + '\n' + txt.slice(lineStart));
                  }
                  return;
                }

                // Auto-expand on a clean opener line, only when the
                // parser's stack would be empty BEFORE this line —
                // i.e. the user is starting a fresh block, not closing
                // or interrupting a prior unbalanced one. Closer
                // length matches the opener's run length so
                // 4-backtick fences pair with 4-backtick closers.
                const lineEndIdx = txt.indexOf('\n', pos);
                const lineEnd = lineEndIdx === -1 ? txt.length : lineEndIdx;
                const currentLine = txt.slice(lineStart, lineEnd);
                const opener = parseOpenerLine(currentLine);
                if (opener && stackEmptyBeforeLine(txt, lineStart)) {
                  e.preventDefault();
                  const closer = '`'.repeat(opener.len);
                  const insertion = '\n\n' + closer;
                  const caretAfter = lineEnd + 1; // empty middle line
                  ta.selectionStart = ta.selectionEnd = lineEnd;
                  if (!insertTextWithUndo(insertion, caretAfter)) {
                    pendingCaretRef.current = caretAfter;
                    setValue(txt.slice(0, lineEnd) + insertion + txt.slice(lineEnd));
                  }
                  return;
                }

                // Default: send.
                e.preventDefault();
                handleSend();
                return;
              }

              // (B) Escape inside a fence — caret jumps to the line
              // right after the closing ```. If there's no line after,
              // append one. No content inserted inside the fence.
              if (e.key === 'Escape') {
                const ctx = fenceCtxAtParsed(fences, pos);
                if (!ctx) return;
                e.preventDefault();
                const afterClosingNL = txt.indexOf('\n', ctx.close.end);
                if (afterClosingNL === -1) {
                  ta.selectionStart = ta.selectionEnd = txt.length;
                  if (!insertTextWithUndo('\n', txt.length + 1)) {
                    pendingCaretRef.current = txt.length + 1;
                    setValue(txt + '\n');
                  }
                } else {
                  ta.selectionStart = ta.selectionEnd = afterClosingNL + 1;
                  syncCaret();
                }
                return;
              }

              if (e.key === 'ArrowDown') {
                const ctx = fenceCtxAtParsed(fences, pos);
                if (ctx) {
                  const lineEndIdx = txt.indexOf('\n', pos);
                  const lineEnd = lineEndIdx === -1 ? txt.length : lineEndIdx;
                  if (lineEnd >= ctx.contentEnd) {
                    e.preventDefault();
                    const afterClosingNL = txt.indexOf('\n', ctx.close.end);
                    const target = afterClosingNL === -1 ? txt.length : afterClosingNL + 1;
                    ta.selectionStart = ta.selectionEnd = target;
                    syncCaret();
                  }
                }
                return;
              }

              if (e.key === 'ArrowUp') {
                const lineStart = txt.lastIndexOf('\n', pos - 1) + 1;
                if (lineStart === 0) return;
                const prevLineEnd = lineStart - 1;
                const prevLineStart = txt.lastIndexOf('\n', prevLineEnd - 1) + 1;
                const prevLine = txt.slice(prevLineStart, prevLineEnd);
                if (/^`{3,}\s*$/.test(prevLine)) {
                  const idx = fences.findIndex((f) => f.char === prevLineStart);
                  if (idx >= 0 && !fences[idx].isOpening) {
                    e.preventDefault();
                    ta.selectionStart = ta.selectionEnd = prevLineStart - 1;
                    syncCaret();
                  }
                }
                return;
              }
            }}
            rows={1}
            spellCheck={false}
          />
          </div>

          <div className="composer-toolbar">
            <span
              ref={attachAnchorRef}
              className="relative inline-flex items-center"
            >
              <Tooltip content={t('composer.addContext')}>
              {/* Native title only while disabled — a disabled button fires no
                  hover/focus events, so the styled Tooltip can't open. */}
              <button
                className="composer-icon"
                aria-label={t('composer.addContext')}
                title={(disabled || busy) ? t('composer.addContext') : undefined}
                disabled={disabled || busy}
                onClick={() => {
                  if (openMenu === 'attach') {
                    setOpenMenu(null);
                    return;
                  }
                  const anchor = attachAnchorRef.current;
                  if (anchor) {
                    const r = anchor.getBoundingClientRect();
                    setAttachMenuBelow(r.top < ATTACH_MENU_TOP_RESERVE_PX + 24);
                  } else setAttachMenuBelow(false);
                  setOpenMenu('attach');
                }}
              >
                {Ico.plus(16)}
              </button>
              </Tooltip>
              {docOutput && (
                <button
                  type="button"
                  className="ml-1 inline-flex items-center gap-1 h-6 px-2 rounded-md border border-solid border-line bg-accent-bg text-accent-2 text-xs font-medium cursor-pointer"
                  aria-label={t('composer.docOutput.remove')}
                  title={t('composer.docOutput.title')}
                  onClick={() => setDocOutput(false)}
                >
                  {Ico.doc(12)} {t('composer.docOutput.chip')} {Ico.close(12)}
                </button>
              )}
              {openMenu === 'attach' && (
                <div
                  ref={attachMenuRef}
                  className={`menu left-0${attachMenuBelow ? ' menu--drop-down' : ''}`}
                  style={{
                    // cascade-forced: legacy .menu sets min-width:200px; a
                    // Tailwind min-w-[240px] utility would lose to it (loads
                    // after Tailwind). top/bottom is state-dependent.
                    minWidth: 240,
                    ...(attachMenuBelow
                      ? { top: 'calc(100% + 6px)' }
                      : { bottom: 'calc(100% + 6px)' }),
                  }}
                >
                  <button className="menu-item" onClick={() => fileRef.current?.click()}>
                    {Ico.attach(14)} {t('composer.menu.attachFiles')}
                  </button>
                  {docsEnabled && (
                    <button
                      className="menu-item"
                      role="menuitemcheckbox"
                      aria-checked={docOutput}
                      onClick={() => { setDocOutput(!docOutput); setOpenMenu(null); }}
                    >
                      {Ico.doc(14)}
                      <span className="flex-1">{t('composer.menu.writeAsDoc')}</span>
                      {docOutput && <span className="inline-flex text-accent">{Ico.check(12)}</span>}
                    </button>
                  )}
                  {onAddGoogleDriveFiles && (
                    <button
                      className="menu-item"
                      onClick={handleAddGoogleDriveFiles}
                      disabled={gdrivePickerBusy}
                    >
                      {Ico.googleDrive(14)} {gdrivePickerBusy ? t('composer.menu.openingGoogleDrive') : t('composer.menu.addFromGoogleDrive')}
                    </button>
                  )}
                  {onAddNotionPages && (
                    <button
                      className="menu-item"
                      onClick={handleAddNotionPages}
                      disabled={notionPickerBusy}
                    >
                      {Ico.notion(14)} {notionPickerBusy ? 'Opening Notion…' : 'Add pages from Notion'}
                    </button>
                  )}
                  {onAddSharePointFiles && project?.name && (
                    <button
                      className="menu-item"
                      onClick={() => {
                        setOpenMenu(null);
                        onAddSharePointFiles(project.name);
                      }}
                    >
                      {Ico.folder(14)} {t('composer.menu.addFromSharePoint')}
                    </button>
                  )}
                  {browserSwitch && (
                    <div
                      className="menu-item flex-nowrap"
                      style={{
                        // cascade-forced: legacy .menu-item sets cursor:pointer.
                        cursor: 'default',
                      }}
                      title={t('composer.menu.browserTitle', { agent: browserSwitch.agentLabel })}
                      onMouseDown={(e) => e.stopPropagation()}
                    >
                      {Ico.globe(14)}
                      <span className="flex-1">{t('composer.menu.browser')}</span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={!!browserSwitch.on}
                        aria-label={browserSwitch.on ? t('composer.menu.browserOff') : t('composer.menu.browserOn')}
                        className={`toggle shrink-0${browserSwitch.on ? ' on' : ''}`}
                        disabled={busy}
                        onClick={(e) => {
                          e.stopPropagation();
                          browserSwitch.onChange(!browserSwitch.on);
                        }}
                      >
                        <span className="toggle-thumb" />
                      </button>
                    </div>
                  )}
                  {onStartVoiceCall && (
                    <button
                      className="menu-item"
                      onClick={() => {
                        setOpenMenu(null);
                        onStartVoiceCall();
                      }}
                    >
                      {Ico.call(14)} {t('composer.voiceCall')}
                    </button>
                  )}
                  <button
                    className="menu-item"
                    onClick={() => setConnectorsOpen((o) => !o)}
                    aria-expanded={connectorsOpen}
                  >
                    {Ico.link(14)}
                    <span className="flex-1">{t('composer.menu.connectors')}</span>
                    <span className="inline-flex text-ink-4">
                      {connectorsOpen ? Ico.chevDown(12) : Ico.chevRight(12)}
                    </span>
                  </button>
                  <div
                    className={`menu-connectors-accordion${connectorsOpen ? ' is-open' : ''}`}
                    aria-hidden={!connectorsOpen}
                  >
                    <div className="menu-connectors-accordion__inner">
                      <div
                        className="menu-connectors-accordion__scroll"
                        inert={!connectorsOpen || undefined}
                      >
                        {connectors.length > 0 && (
                          <div className="pt-1.5 px-[14px] pb-1 text-[11px] text-ink-4 leading-[1.5]">
                            {t('composer.menu.connectorsHint')}
                          </div>
                        )}
                        {connectors.length === 0 ? (
                          <div className="py-2 px-[14px] text-sm text-ink-3">
                            {noConnectorsBefore}
                            {onNavigateToConnectors ? (
                              <button
                                type="button"
                                onClick={navigateToConnectors}
                                className="m-0 p-0 border-0 bg-transparent text-accent [font:inherit] cursor-pointer underline underline-offset-2"
                              >
                                {t('composer.menu.connectAppsAndData')}
                              </button>
                            ) : (
                              t('composer.menu.connectAppsAndData')
                            )}
                            {noConnectorsAfter}
                          </div>
                        ) : (
                          connectors.map((c) => {
                            const muted = isConnectionDisabled(c);
                            const { title, subtitle } = listedConnectionIdentity(c, connectors, t('composer.menu.sharedWithYou'));
                            const named = subtitle ? `${title} · ${subtitle}` : title;
                            return (
                              <div
                                key={c.datasourceId != null ? `datasource:${c.datasourceId}` : `${c.engine}:${c.name}`}
                                className="menu-item flex-nowrap"
                                style={{
                                  // cascade-forced: legacy .menu-item sets
                                  // padding:8px 10px + cursor:pointer; same-
                                  // property Tailwind utilities would lose
                                  // to it (loads after Tailwind).
                                  paddingLeft: 12,
                                  paddingRight: 12,
                                  cursor: 'default',
                                }}
                                onMouseDown={(e) => e.stopPropagation()}
                              >
                                <span className="flex-[1_1_120px] min-w-0">
                                  <ConnectionLabel connection={c} title={title} subtitle={subtitle} />
                                </span>
                                {canMuteConnectors ? (
                                  <button
                                    type="button"
                                    role="switch"
                                    aria-checked={!muted}
                                    aria-label={t(muted ? 'composer.menu.enableConnector' : 'composer.menu.disableConnector', { name: named })}
                                    className={`toggle shrink-0${!muted ? ' on' : ''}`}
                                    disabled={busy}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setConnectorUseInChat(c, muted);
                                    }}
                                  >
                                    <span className="toggle-thumb" />
                                  </button>
                                ) : null}
                              </div>
                            );
                          })
                        )}
                      </div>
                    </div>
                  </div>
                  {error && (
                    <div className="py-[6px] px-[14px] text-[12px] text-[var(--danger-600,_#b3261e)]">{error}</div>
                  )}
                </div>
              )}
            </span>
            {taskMode && <TaskModeChip mode={taskMode} onClear={onClearTaskMode} />}
            <div className="flex-1" />
            {/* Model selection lives in the toolbar, next to send — a
                standing composer capability independent of metaReadOnly
                (which only locks the project pill) and of coding mode: it
                applies to whichever harness the task runs with, Anton
                included. Reuses <ModelSelect> — the same searchable,
                bounded-height, provider-grouped picker (ui/Combobox) the
                Settings model rows use — so height/scroll/search behavior
                lives in one place. `modelReadOnly` (defaults to
                `metaReadOnly`) keeps ChatView's existing "model is fixed
                once a task starts" behavior. */}
            {modelControl}
            {!modelControl && showModelControl && (modelReadOnly ? (
              <span className="meta-pill" title={t('composer.model.fixed')}>
                <span>{model?.name ?? t('composer.model.model')}</span>
              </span>
            ) : modelsPending ? (
              /* MindsHub is configured but its list has not arrived: App
                 retries on a backoff, and a click retries the MindsHub
                 listing rather than sending a configured person to
                 Settings. */
              <ModelsPendingPill
                unavailable={modelsUnavailable}
                onRetry={modelMeta.onRetryModels}
                onFocusLost={onModelsPillFocusLost}
              />
            ) : noRealModels ? (
              // No provider connected (MindsHub or BYOK) — `models` (the
              // real catalog, before Model Router gets pinned on) is empty,
              // so Model Router would be the only pickable row anyway. A
              // dropdown with one unpickable-in-practice option reads as
              // broken; show a plain button instead — no caret, since there
              // is nothing to open — that goes straight to where a model
              // actually gets connected.
              <Tooltip content={t('composer.model.connectProvider')}>
                <button
                  type="button"
                  className="meta-pill"
                  onClick={() => onOpenSettings('agent')}
                >
                  {/* Same left icon + label layout as the closed
                      ModelSelect pill (see ModelSelect.jsx's renderValue) —
                      only the trailing glyph differs (gear, not a caret),
                      so this reads as "the model pill" that happens to open
                      Settings, not as an unrelated control. */}
                  <span className="flex items-center gap-[8px] min-w-0">
                    <ProviderIcon maker="other" className="text-ink-2" />
                    <span className="truncate">{modelRouterLabel()}</span>
                  </span>
                  <span className="inline-flex shrink-0 text-ink-3">
                    {Ico.settings(14)}
                  </span>
                </button>
              </Tooltip>
            ) : (
              <ModelSelect
                ref={modelPickerRef}
                // Falls back to unselected (rather than a synthesized
                // "model-router" row) if the current pick isn't a valid
                // option right now — e.g. Model Router was picked, then the
                // harness pill switched to Claude Code, which hides it. Under
                // the operator's picker, a model it no longer offers shows as
                // the operator's own, which is what App then sends.
                value={modelPickerOptions.some((o) => o.value === model?.id)
                  ? model.id
                  : (operatorPicker ? MODEL_ROUTER_ID : '')}
                onValueChange={(id) => {
                  const found = modelPickerOptions.find((o) => o.value === id);
                  onModelChange({ id, name: found?.label || id });
                }}
                open={modelMenuOpen}
                onOpenChange={(open) => { setModelMenuOpen(open); if (open) openModelMenu(); }}
                options={modelPickerOptions}
                variant="unstyled"
                className="meta-pill"
                ariaLabel={t('composer.model.choose')}
                placeholder={t('composer.model.select')}
              />
            ))}
            {/* Reasoning effort as its own pill (ENG-2591), the same
                <Select> Code mode's composer uses. Fixed with the model
                once a task's model is read-only, and absent with no
                provider connected, where the model pill is only a
                shortcut to Settings. */}
            {!modelControl && PLATFORM_UI && !modelReadOnly && !noRealModels && effortLevels && (
              <Select
                value={resolvedEffort}
                onValueChange={onEffortChange}
                options={effortOptions(effortLevels)}
                variant="unstyled"
                className="meta-pill"
                ariaLabel={t('composer.model.effort')}
                menuLabel={t('composer.model.effort')}
              />
            )}
            {operatorPicker && !modelReadOnly && operatorLevels.length > 0 && (
              <Select
                value={operatorLevels.includes(effort) ? effort : MODEL_DEFAULT_VALUE}
                onValueChange={(value) => onEffortChange?.(value === MODEL_DEFAULT_VALUE ? '' : value)}
                options={operatorEffortOptions(operatorLevels)}
                variant="unstyled"
                className="meta-pill"
                ariaLabel={t('composer.model.effort')}
                menuLabel={t('composer.model.effort')}
              />
            )}
            {/* Dictate (ENG-4630): between the model picker and Send. It
                only fills the box; the voice call is the sidebar's button.
                Shown while dictating even if it stops being offered, so it
                can always be stopped. */}
            {dictation.error && !dictation.active && dictationAvailable && (
              <span className="dictate-error" role="alert" title={dictation.error}>{dictation.error}</span>
            )}
            {(dictationAvailable || dictation.active) && (
              <Tooltip content={dictation.active ? t('composer.dictation.stop') : t('composer.dictation.start')}>
                <button
                  type="button"
                  className={`dictate-btn${dictation.active ? ' is-live' : ''}`}
                  onClick={dictation.toggle}
                  disabled={dictation.phase === 'finishing'}
                  aria-pressed={dictation.active}
                  aria-label={dictation.active ? t('composer.dictation.stop') : t('composer.dictation.start')}
                >
                  {dictation.phase === 'starting' ? <span className="dictate-btn__dot" aria-hidden="true" /> : Ico.mic(16)}
                </button>
              </Tooltip>
            )}
            {/* Touch Enter inserts a newline. Keep Stop in its usual position
                and offer Send beside it for a follow-up (ENG-5258). */}
            {streaming && onStop && sendable && typesOnTouchKeyboard() && (
              <button
                type="button"
                className="send-btn"
                disabled={disabled || busy}
                aria-busy={pendingSends.has(surface)}
                onClick={handleSend}
                aria-label={t('composer.send')}
              >
                {Ico.send(16)}
              </button>
            )}
            {streaming && onStop ? (
              <Tooltip content={t('composer.stop')}>
              <button
                className="send-btn stop"
                onClick={onStop}
                aria-label={t('composer.stop')}
                style={{
                  // cascade-forced: .send-btn sets background/color/border/
                  // box-shadow at rest AND background on :hover — a same-
                  // property Tailwind utility (or hover: variant) would lose
                  // to it (loads after Tailwind), so this whole block
                  // (incl. the JS hover handlers below) stays inline rather
                  // than becoming hover: classes.
                  //
                  // Theme-aware "stop" treatment — uses the danger token
                  // on a soft tinted surface, with an outline that
                  // intensifies on hover. Matches the chat header
                  // unpublish button so the destructive vocabulary is
                  // consistent across surfaces.
                  background: 'var(--danger-bg)',
                  color: 'var(--danger)',
                  border: '1px solid color-mix(in srgb, var(--danger) 35%, transparent)',
                  boxShadow: 'none',
                }}
                onMouseOver={(e) => {
                  e.currentTarget.style.background = 'var(--danger)';
                  e.currentTarget.style.color = '#fff';
                  e.currentTarget.style.borderColor = 'var(--danger)';
                }}
                onMouseOut={(e) => {
                  e.currentTarget.style.background = 'var(--danger-bg)';
                  e.currentTarget.style.color = 'var(--danger)';
                  e.currentTarget.style.borderColor = 'color-mix(in srgb, var(--danger) 35%, transparent)';
                }}
              >
                {Ico.stop(14)}
              </button>
              </Tooltip>
            ) : (
              /* Send, or with nothing written yet, the voice call: one slot,
                 the two cross-fading as the box fills or empties (ENG-5106).
                 The one not showing stays mounted for the fade, out of reach. */
              <span className="send-slot">
                <Tooltip content={t('composer.send')}>
                  <button
                    className={`send-btn${showsVoice ? ' is-swapped-out' : ''}`}
                    disabled={disabled || !sendable || busy}
                    onClick={handleSend}
                    aria-label={t('composer.send')}
                    aria-hidden={showsVoice || undefined}
                    tabIndex={showsVoice ? -1 : undefined}
                    title={(disabled || !sendable || busy) ? t('composer.send') : undefined}
                  >
                    {Ico.send(16)}
                  </button>
                </Tooltip>
                {voiceCallShown && (
                  <Tooltip content={voiceCall.label}>
                    <button
                      type="button"
                      className={`send-btn voice-send-btn${showsVoice ? '' : ' is-swapped-out'}${voiceCall.live ? ' is-live' : ''}`}
                      onClick={voiceCall.onClick}
                      disabled={!voiceCall.onClick}
                      aria-label={voiceCall.label}
                      aria-hidden={!showsVoice || undefined}
                      tabIndex={showsVoice ? undefined : -1}
                    >
                      {Ico.voice(16)}
                    </button>
                  </Tooltip>
                )}
              </span>
            )}
          </div>
        </ComposerFrame>
      </div>

      {!hideMeta && (
        <div className="meta-row">
          {metaReadOnly ? (
            <>
              <span className="flex min-w-0 flex-wrap items-center gap-x-1">
                <span className="meta-pill" title={t('composer.project.fixed')}>
                  {Ico.folder(14)}
                  <span>{project ? projectLabel(project) : t('composer.project.none')}</span>
                  <ProjectPrivacyMark project={project} />
                </span>
                {metaTrailing}
              </span>
            </>
          ) : hideProjectPicker ? null : (
            <>
              {/* Wrap the pill in its own relative anchor so the
                  menu (position: absolute) measures against the pill,
                  not against the composer wrap. Earlier the menu's
                  containing block was the wrap (~the whole composer),
                  so `bottom: calc(100% + 6px)` placed the menu above
                  the ENTIRE composer rather than just above the pill.
                  An inline-block span hugs the pill's box exactly. */}
              <ProjectPicker
                projects={projects}
                project={project}
                onChange={onProjectChange}
                onCreateProject={onCreateProject}
                open={openMenu === 'project'}
                onOpenChange={(next) => setOpenMenu(next ? 'project' : null)}
              />
            </>
          )}

          {/* Coding mode (MVP): the harness choice itself still gates on the
              setting — offering it at all only makes sense once it's turned
              on. Options come from Settings → Coding Mode's per-harness
              enable flags (harnessPickerOptions above), not a fixed list —
              e.g. Claude Code disappears entirely once its toggle is off.
              Model selection above applies regardless of which harness is
              picked. Desktop-only regardless of the setting's value: it's
              an account-wide setting, so a web session for the same account
              would otherwise still see the option — launching a terminal
              is an Electron capability the web build has no equivalent
              for. A ToggleGroup, not a dropdown — a segmented toggle reads
              better for a small choice. Hidden when Anton is the only
              option: a one-item toggle cannot do anything. */}
          {codingModeEnabled && !host.isWeb && harnessPickerOptions.length > 1 && (
            <ToggleGroup
              value={codingHarness}
              onValueChange={setCodingHarness}
              aria-label={t('composer.chooseHarness')}
              size="sm"
              options={harnessPickerOptions}
            />
          )}
          {/* Opposite the project picker: Home's Cowork | Compare | Code
              switch while the sidebar is folded (ENG-4923). */}
          {metaEnd && <span className="ml-auto inline-flex">{metaEnd}</span>}
        </div>
      )}

    </div>
  );
}
