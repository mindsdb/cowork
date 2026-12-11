import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, useInsertionEffect } from 'react';
import Ico from '../components/Icons';
import Composer from '../components/Composer';
import MobileTaskGrid from '../components/taskmodes/MobileTaskGrid';
import TaskModePills from '../components/taskmodes/TaskModePills';
import TaskModeSamples from '../components/taskmodes/TaskModeSamples';
import { modeMessage, findSampleByPrompt, resemblesSample, FEATURED_EXAMPLES_MODE, OWN_WORK_MODE, TASK_MODES, composeOwnWorkMessage, hasOwnMaterial, ownWorkJobIn, findArrival, findStart, fallbackLine } from '../components/taskmodes/taskModes';
import OwnWorkPanel from '../components/taskmodes/OwnWorkPanel';
import ArrivalExample from '../components/gallery/ArrivalExample';
import UseCaseStarts from '../components/gallery/UseCaseStarts';
import { useBreakpoint } from '../hooks/useBreakpoint';
import { completeStepTracked } from '../components/onboarding/track';
import { stepsCompletedBySend } from '../components/onboarding/completion';
import { OrbitMorph, Button, Alert } from '../components/ui';
import { AppHeader, useAppHeaderSlots } from '../components/appHeader';
import { useNewComparison } from './CompareView';
import { releasesUseCase } from '../components/gallery/galleryRules';
import { host } from '../../platform/host';
import { PLATFORM_UI } from '../../lib/deployment';
import { MINDS_BILLING_URL } from '../../lib/mindsUrls';
import { useConsoleLink } from '../hooks/useConsoleLink';
import { useUpgradeOffer } from '../hooks/useUpgradeOffer';
import { billingCopyKey, offersBilling } from '../lib/billingLinks';
import { trackBillingOpened, setEntryAttribution, trackComposerReady, trackContinueClicked, trackContinueShown, trackExamplePicked, trackSignupLanded } from '../lib/analytics';
import { FINISHED_STATE, ageInDays } from '../lib/finishedTasks';
import {
  takeConsoleHandoff, takeAccountEntry, peekConsoleHandoff, markConsoleHandoffRecorded, sampleId, isUntouchedSample, OWN_WORK_START,
  RETIRED_PROMPTS, SITE_ENTRY_SOURCE, SITE_OPENS_GALLERY, SITE_OPENS_HOME, siteArrivalOpens, siteArrivalProps,
} from '../lib/consoleHandoff';
import { takeSignupWelcome, SIGNUP_FROM_DESKTOP } from '../lib/signupWelcome';
import { productName } from '../../lib/deploymentBrand';
import { getDraft, setDraft } from '../lib/draftStore';
import i18n, { useTranslation } from '../../lib/i18n';

// A link-style button inside a sentence, as Settings draws one: no padding,
// so it keeps the sentence's baseline and spacing.
const INLINE_LINK_BTN =
  'bg-transparent border-none p-0 cursor-pointer text-accent underline text-[length:inherit] [font-family:inherit]';

// ── Boot choreography ───────────────────────────────────────────────────
//
// One single orb element travels through every phase. Putting two
// stacked orbs (idle + thinking) inside one container that we
// animate via CSS transforms means the user sees ONE coherent thing
// instead of five separate sprites swapping in and out.
//
//   loading    — server still spinning up. The orb is rendered in
//                its thinking state, scaled up (~1.5x ≈ 64px), and
//                translated horizontally to the centre of the
//                viewport. Sits at the vertical height the greeting
//                will eventually occupy.
//   collapsing — the orb scales down to ~6px (a "dot") in place.
//                State stays thinking — the satellite is still
//                spinning around its centre, just shrunk.
//   traveling  — the dot translates from viewport-centre to its
//                resting position on the left of where the greeting
//                will sit. Eased with a slight bounce so the move
//                reads as deliberate, not abrupt.
//   morphing   — at the resting position the dot scales back up
//                to its rest size (1×, 42px). The orb's state
//                crossfades from thinking to idle as the satellite
//                slows to its idle orbit.
//   typing     — typewriter — the greeting types out beside the
//                idle orb, one character at a time. No caret;
//                letters just appear.
//   settling   — composer + active list fade in below.
//   idle       — final home view. From here the existing
//                idle/thinking orb crossfade resumes based on
//                composer typing + active tasks.
//
// Failure paths (server help modal pop, settings redirect on
// config_ready=false) live in App.jsx so they fire once per app
// session, not once per HomeView remount.

// The greeting shown when the host passes none; translated when needed.
const greetingFallback = () => i18n.t('home.greetingFallback', { ns: 'shell' });

// Per-phase durations. Keep these short enough that the whole
// post-server choreography fits in ~3s — the user already waited
// for the server, the intro shouldn't pile on.
const COLLAPSE_MS  = 500;
const TRAVEL_MS    = 700;
const MORPH_MS     = 420;
const TYPE_PER_CHAR_MS = 22;
const TYPE_TAIL_MS = 380;       // pause after last char before settling
const SETTLE_MS    = 520;
const CROSSFADE_MS = 800;
// How long the connect-a-provider panel must hold before a console arrival is
// recorded as blocked.
const BLOCKED_ARRIVAL_SETTLE_MS = 5000;

// (Sizing for each visual layer is hard-coded in the JSX below —
// the big thinking orb is 64px, the dot is 10px, the idle orb is
// 42px. No constants extracted because each value is referenced
// exactly once.)

// `boot-fadein` lives in globals.css alongside the global `fadein-up`
// (and every other keyframe in the app). (The earlier caret-blink
// keyframe was dropped when we removed the typewriter cursor in favour
// of letters appearing letter-by-letter beside the idle orb.)

// A hidden orb keeps moving while it fades out and pauses once the fade
// is over; it resumes at once when shown again.
function usePauseAfterFade(hidden, fadeMs) {
  const [faded, setFaded] = useState(hidden);
  if (!hidden && faded) setFaded(false);
  useEffect(() => {
    if (!hidden) return undefined;
    const timer = setTimeout(() => setFaded(true), fadeMs);
    return () => clearTimeout(timer);
  }, [hidden, fadeMs]);
  return hidden && faded;
}

function useBootPhase({ serverOnline, configReady, greeting, skipIntro = false }) {
  // Phases: loading → collapsing → traveling → morphing → typing →
  //         settling → idle.
  //
  // Each transition lives in its OWN effect. Putting the trigger and
  // the next-phase timer into the same effect lets React's cleanup
  // cancel the not-yet-fired timer on phase change, freezing the
  // choreography mid-step (the symptom: orb shrinks and never moves).
  // Splitting them keeps each timer's lifecycle aligned with the
  // phase it advances out of.
  //
  // skipIntro lets the host bypass the choreography entirely.
  // App.jsx sets it true after the backend has been online once, so
  // subsequent home mounts (clicking "New task", navigating back from
  // a project, etc.) open straight at 'idle'.
  const [phase, setPhase] = useState(() => skipIntro ? 'idle' : 'loading');
  const [typedCount, setTypedCount] = useState(0);

  // 'loading' → 'collapsing' — reactive trigger, no timer.
  useEffect(() => {
    if (phase !== 'loading') return undefined;
    if (!serverOnline) return undefined;
    if (configReady === false) return undefined;
    setPhase('collapsing');
    return undefined;
  }, [phase, serverOnline, configReady]);

  // 'collapsing' → 'traveling' — pure-timer.
  useEffect(() => {
    if (phase !== 'collapsing') return undefined;
    const t = setTimeout(() => setPhase('traveling'), COLLAPSE_MS);
    return () => clearTimeout(t);
  }, [phase]);

  // 'traveling' → 'morphing' — pure-timer.
  useEffect(() => {
    if (phase !== 'traveling') return undefined;
    const t = setTimeout(() => setPhase('morphing'), TRAVEL_MS);
    return () => clearTimeout(t);
  }, [phase]);

  // 'morphing' → 'typing' — pure-timer.
  useEffect(() => {
    if (phase !== 'morphing') return undefined;
    const t = setTimeout(() => setPhase('typing'), MORPH_MS);
    return () => clearTimeout(t);
  }, [phase]);

  // The text the intro types, fixed when typing starts, so a heading that
  // changes meanwhile does not switch words mid-type; it shows once the
  // intro is over.
  const [typing, setTyping] = useState(null);
  if (phase === 'typing' && typing === null) setTyping(greeting || greetingFallback());
  const typingText = typing ?? '';

  // 'typing' — per-char timer + tail pause + advance to 'settling'.
  useEffect(() => {
    if (phase !== 'typing') return undefined;
    if (typedCount >= typingText.length) {
      const t = setTimeout(() => setPhase('settling'), TYPE_TAIL_MS);
      return () => clearTimeout(t);
    }
    const t = setTimeout(() => setTypedCount((n) => n + 1), TYPE_PER_CHAR_MS);
    return () => clearTimeout(t);
  }, [phase, typedCount, typingText]);

  if (phase !== 'typing' && typedCount !== 0) setTypedCount(0);

  // 'settling' → 'idle' — pure-timer.
  useEffect(() => {
    if (phase !== 'settling') return undefined;
    const t = setTimeout(() => setPhase('idle'), SETTLE_MS);
    return () => clearTimeout(t);
  }, [phase]);

  return { phase, typedCount, typingText };
}


// Measure how far the orb's natural rest position sits from the
// horizontal centre of the home view's CONTENT AREA (not the window
// viewport — the home view sits in a column to the right of the
// sidebar, so window-centre is left-of-content-centre and the orb
// would land off-axis on a sidebar-open layout).
//
// The orb is always rendered in its rest position in flow; the
// transform applied by HomeView shifts it to that content-centre
// during boot phases. Re-measure on resize so a window-drag while
// the boot animation is mid-flight still finishes at the right
// place.
function useOrbCenterOffset(orbRef, containerRef) {
  const [offset, setOffset] = useState(null);
  useLayoutEffect(() => {
    const measure = () => {
      const orbNode = orbRef.current;
      const ctrNode = containerRef.current;
      if (!orbNode || !ctrNode) return;
      // Strip any in-flight transform on the orb before measuring so
      // we always capture the rest-position rect, not the currently-
      // animated one. The next render reapplies whatever transform
      // the phase demands.
      const prev = orbNode.style.transform;
      orbNode.style.transform = '';
      const orbRect = orbNode.getBoundingClientRect();
      orbNode.style.transform = prev;
      const ctrRect = ctrNode.getBoundingClientRect();
      const orbCenterX = orbRect.left + orbRect.width / 2;
      const ctrCenterX = ctrRect.left + ctrRect.width / 2;
      setOffset(ctrCenterX - orbCenterX);
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [orbRef, containerRef]);
  return offset;
}


/* What a finished task's row says under its title (lib/finishedTasks): what
   it made, the start of its answer, or how it ended; the task's own
   subtitle until its transcript has loaded. */
function finishedLine(t, task, summary) {
  if (!summary) return task.subtitle;
  switch (summary.state) {
    case FINISHED_STATE.ARTIFACT:
      return summary.artifactTitle ? t('home.finished.made', { title: summary.artifactTitle }) : t('home.finished.done');
    case FINISHED_STATE.ANSWER: return summary.excerpt || t('home.finished.done');
    case FINISHED_STATE.QUESTION: return t('home.finished.waiting');
    case FINISHED_STATE.STOPPED: return t('home.finished.stopped');
    default: return t('home.finished.failed');
  }
}

/* One task row on Home: a marker, the title and a second line, opening the
   task. A running task's marker pulses; a finished one's is a check. */
function HomeTaskRow({ marker, title, line, onClick, testId }) {
  return (
    <button
      type="button"
      // <button> (not <div>) so the global `button { -webkit-app-region:
      // no-drag }` rule fires — otherwise the window-shell drag region
      // swallows mousedown. The utilities below reset the button chrome so
      // it matches the prior <div> layout; `.task-row` owns the rest.
      className="task-row border-0 bg-transparent text-left font-[inherit] text-inherit w-full"
      onClick={onClick}
      aria-label={title}
      data-testid={testId}
    >
      {marker}
      <div className="flex-1 min-w-0">
        <div className="text-base font-medium text-strong">{title}</div>
        <div className="text-[12px] text-[var(--frost-600)] mt-[2px] truncate">{line}</div>
      </div>
      <span className="inline-flex text-[var(--frost-500)] mt-1">{Ico.chevRight(14)}</span>
    </button>
  );
}

function FinishedRow({ task, summary, onSelect }) {
  const { t } = useTranslation('shell');
  const state = summary?.state ?? null;
  useEffect(() => {
    if (state) trackContinueShown(task.id, { state, ageDays: ageInDays(task) });
  }, [task, state]);
  return (
    <HomeTaskRow
      marker={<span aria-hidden="true" className="inline-flex shrink-0 text-success mt-[3px]">{Ico.check(14)}</span>}
      title={task.title}
      line={finishedLine(t, task, summary)}
      onClick={() => {
        trackContinueClicked(task.id, { state });
        onSelect(task.id);
      }}
      testId="home-finished-task"
    />
  );
}

/* The person's tasks on Home: the running ones, then the ones that finished
   since they last had them open (ENG-5106), in the same rows. Opening a
   finished task takes it off the list; Clear empties it. */
function ActiveList({ tasks, finished = [], onSelect, onClear }) {
  const { t } = useTranslation('shell');
  if (!tasks.length && !finished.length) return null;
  return (
    <div className="w-full max-w-[640px] mt-9">
      <div className="flex items-center mb-2 py-0 px-1">
        <div className="text-[12px] font-semibold text-[var(--frost-700)] tracking-[0.02em]">{t('home.active')}</div>
        <div className="flex-1" />
        <Button variant="subtle" onClick={onClear}>{t('home.clearActive')}</Button>
      </div>
      <div className="flex flex-col gap-[2px]">
        {tasks.map((task) => (
          <HomeTaskRow
            key={task.id}
            marker={<span className="pulse-dot w-2 h-2 rounded-full shrink-0 bg-accent mt-[7px]" />}
            title={task.title}
            line={task.subtitle}
            onClick={() => onSelect(task.id)}
          />
        ))}
        {finished.map(({ task, summary }) => (
          <FinishedRow key={task.id} task={task} summary={summary} onSelect={onSelect} />
        ))}
      </div>
    </div>
  );
}


/* A use case of the pills (TASK_MODES), whose samples the gallery lists;
   not the featured examples or own-work modes, which keep their own lists. */
const isUseCase = (mode) => Boolean(mode && TASK_MODES.some((m) => m.id === mode.id));

/* The next plan up, beside the gallery: Free → Get Plus, Plus → Upgrade to Pro.
   Only the owner of a personal organization sees it (useUpgradeOffer). */
export function HomeUpgradeButton() {
  const { t } = useTranslation('shell');
  const upgrade = useUpgradeOffer();
  if (!upgrade.tier) return null;
  return (
    <Button variant="default" size="sm" onClick={() => upgrade.open(upgrade.tier, 'home')}>
      <span className="inline-flex text-accent">{Ico.sparkle(14)}</span> {t('userMenu.upgradeTo', { tier: upgrade.tier })}
    </Button>
  );
}

// The example a website link came for, or null. A self-hosted web build has no
// campaign links: one opened there selects its use case and places nothing.
const siteExampleOf = (handoff) => (host.isWeb && !PLATFORM_UI
  ? null
  : findArrival(handoff.mode?.id, handoff.start));

export default function HomeView({
  greeting, onComposeTask,
  activeTasks, finishedTasks = [], onSelectTask, onClearActive,
  // The folded sidebar's Cowork | Compare | Code switch, under the box (ENG-4923).
  modeSwitch = null,
  // A new person's first visit, before their first task (ENG-5349): the box
  // drops the project picker and the mode switch beneath it.
  firstRun = false,
  onSend, project, onProjectChange, model, onModelChange, effort, onEffortChange, projects, models, modelMeta,
  attachments, connectors, onAttachFiles, onRemoveAttachment,
  onAddGoogleDriveFiles,
  onAddNotionPages,
  disabledConnections = [],
  onUpdateConnectorMute,
  onStartVoiceCall = null,
  // The voice call's button, in Send's place while the box is empty (Composer's voiceCall).
  composerVoiceCall = null,
  dictationAvailable = false,
  // The browser and call icons, at the top right (TopShortcuts).
  topShortcuts = null,
  browserSwitch = null,
  onNavigateToConnectors,
  onCreateProject,
  configReady, onOpenSettings,
  serverOnline = false,
  skipIntro = false,
  prefill = null,
  // Fills the composer without sending — task-mode sample prompts (ENG-1594)
  // and any other surface that pre-drafts text route through this.
  onPrefill,
  // Drops the parent's prefill once Home is left. The composer has already
  // copied it into the draft, which keeps the user's edits; replaying it on
  // the way back would overwrite them.
  onPrefillConsumed,
  // The checklist's "Try an example" row asks Home to show the examples. Any
  // truthy value is a request; Home answers once and reports it consumed.
  examplesRequest = 0,
  onExamplesRequestConsumed,
  // The checklist's "Start with your own work" row: Home opens in the
  // own-work mode, the same way the examples request works.
  ownWorkRequest = 0,
  onOwnWorkRequestConsumed,
  // An example started from the Use Case Gallery column ({ entry, bump }):
  // placed like a picked example, then reported consumed.
  galleryPick = null,
  onGalleryPickConsumed,
  // Turns a waiting one-click pick into a plain prefill.
  onGalleryPickHeld,
  // False while Home stays mounted but hidden behind another workspace.
  active = true,
  // Opens the Use Case Gallery column; null while it is open or not offered.
  onOpenGallery = null,
  // Opens the gallery on a use case picked under the box (ENG-5106), whose
  // sample prompts it then lists; null where the gallery is not available,
  // and the samples show under the box instead.
  onShowUseCase = null,
  // Whether the gallery exists here at all (not on a phone, the mobile app or
  // a self-hosted web build), apart from whether its list has loaded yet.
  galleryOffered = false,
  // The gallery's list failed to load, so the gallery can't hand anything over.
  // It counts only where the gallery is offered: a phone doesn't wait on it.
  galleryFailed = false,
  // A website link won't open the gallery after all (gone, not applied, the
  // person moved on, or the list failed): it may open by itself again.
  onLinkLetGo = null,
  // The box's use case and the gallery's stay one. Taking it out of the box,
  // or a send, starts the gallery over on its list of use cases
  // (onUseCaseCleared); clearing the gallery's (useCaseClearRequest, a count
  // that changes) takes it out of the box.
  onUseCaseCleared = null,
  // The box took a use case without the gallery opening on it (a console
  // link's example, an example started from the gallery's list): the gallery
  // moves to it too, without opening, so its button opens on it.
  onUseCaseSelected = null,
  // Compare (ENG-5106): New task with two models instead of one. `onStart`
  // ({ text, sides }) starts the comparison and answers whether it did; null
  // outside Compare.
  compare = null,
  useCaseClearRequest = 0,
  // The person closed the gallery on the use case (a count that changes): an
  // untouched use case, nothing typed or attached, leaves the box, and the
  // use case buttons come back.
  useCaseLeaveRequest = 0,
  // How the person chose to begin with a use case in the gallery: the use
  // case's id and the start's id (its mode's `starts`). A new pick selects
  // the use case in the box; while it is there, the start sets the box up.
  useCaseStartMode = null,
  useCaseStart = null,
  // The start no longer applies (the box left its use case: a send, the
  // chip removed, another use case), so the gallery lets go of it too.
  onReleaseUseCaseStart = null,
  // Picks another start for that use case, as the gallery's starts do. On a
  // phone, where the gallery is not shown, Home offers the starts itself
  // while a start is in the box.
  onPickUseCaseStart = null,
  // A use case picked in the gallery's own list ({ modeId }, a new object
  // each pick): selected in the box, as its button under the box does.
  useCaseOpenRequest = null,
  // Keeps a use case and its start without opening the gallery
  // ((modeId, { start })): a website arrival's start on a phone.
  onHoldUseCaseStart = null,
  codingModeEnabled = false,
  codingModelDefault,
  harnessClaudeCodeEnabled,
}) {
  const { t } = useTranslation('shell');
  const consoleLink = useConsoleLink();
  const greetingText = greeting || t('home.greetingFallback');
  const blocked = configReady === false;

  // Selected task mode (ENG-1594). Null = default view (pill row visible).
  // Owns the composer placeholder, the toolbar chip, and the sample list.
  const [taskMode, setTaskMode] = useState(null);
  // Compare's two models, in the model pill's place.
  const comparison = useNewComparison(Boolean(compare), { models, modelMeta });
  const startingComparisonRef = useRef(false);
  // The person went back from the gallery's use case: drop it from the box,
  // adjusted while rendering when the request changes.
  // Where the box's use case is set outside the gallery and its pills: the
  // gallery follows it, and lets go of its own when the box has none.
  const galleryFollows = (next) => {
    if (isUseCase(next)) onUseCaseSelected?.(next.id);
    else if (isUseCase(taskMode)) onUseCaseCleared?.();
  };
  // A use case that reached the box while the gallery's list was still
  // loading: the gallery takes it once it can. Runs before a website link
  // opens the gallery on its use case, which then sets the link's start.
  const galleryCatchesUp = useEffectEvent(() => {
    if (isUseCase(taskMode)) onUseCaseSelected?.(taskMode.id);
  });
  const galleryReady = Boolean(onUseCaseSelected);
  useEffect(() => {
    if (galleryReady) galleryCatchesUp();
  }, [galleryReady]);
  const [seenUseCaseClear, setSeenUseCaseClear] = useState(useCaseClearRequest);
  if (useCaseClearRequest !== seenUseCaseClear) {
    setSeenUseCaseClear(useCaseClearRequest);
    if (isUseCase(taskMode)) setTaskMode(null);
  }
  const [seenUseCaseLeave, setSeenUseCaseLeave] = useState(useCaseLeaveRequest);
  if (useCaseLeaveRequest !== seenUseCaseLeave) {
    setSeenUseCaseLeave(useCaseLeaveRequest);
    if (isUseCase(taskMode) && releasesUseCase({ draft: getDraft('new'), attachmentCount: attachments?.length })) setTaskMode(null);
  }
  const [seenUseCaseOpen, setSeenUseCaseOpen] = useState(useCaseOpenRequest);
  if (useCaseOpenRequest !== seenUseCaseOpen) {
    setSeenUseCaseOpen(useCaseOpenRequest);
    const opened = TASK_MODES.find((m) => m.id === useCaseOpenRequest?.modeId);
    if (opened && !codingModeEnabled) setTaskMode(opened);
  }
  const pickedStart = findStart(useCaseStartMode, useCaseStart);
  const pickedStartKey = pickedStart ? `${useCaseStartMode}:${pickedStart.id}` : null;
  // Only a pick made while Home is shown selects the use case: a start left
  // from before a send does not come back when Home is opened again.
  const [seenStartKey, setSeenStartKey] = useState(pickedStartKey);
  const [startPlaced, setStartPlaced] = useState(0);
  if (pickedStartKey !== seenStartKey) {
    setSeenStartKey(pickedStartKey);
    const startMode = TASK_MODES.find((m) => m.id === useCaseStartMode);
    if (pickedStart && !codingModeEnabled) {
      if (taskMode !== startMode) setTaskMode(startMode);
      setStartPlaced((n) => n + 1);
    }
  }
  const boxStart = pickedStart && taskMode?.id === useCaseStartMode ? pickedStart : null;
  const startUsedUp = Boolean(pickedStart) && !boxStart;
  useEffect(() => {
    if (startUsedUp) onReleaseUseCaseStart?.();
  }, [startUsedUp, onReleaseUseCaseStart]);
  const { isMobile } = useBreakpoint();
  const { header: titlebar } = useAppHeaderSlots();
  const phoneStarts = isMobile && Boolean(boxStart) && Boolean(onPickUseCaseStart);
  // Asks the box for focus: a start's way out to another start.
  const [composerFocusRequest, setComposerFocusRequest] = useState(0);
  // Once a file is in the box the person has their material, so the way out
  // goes. On a phone, Home's starts offer their own way out (phoneFallback).
  const startFallback = boxStart?.fallback && onPickUseCaseStart && !attachments?.length && !phoneStarts
    ? fallbackLine(useCaseStartMode, boxStart) : null;
  // The example picked from the list under the composer, or placed by a console
  // link, kept apart from the text so editing it does not change what kind of
  // message it is. It is dropped when the mode is left.
  const [pickedSample, setPickedSample] = useState(null);
  // Shown under the composer while a sample from a console link is in it.
  // Leaving that mode (send, or removing the chip) retires it for good, so it
  // cannot reappear over a different mode picked afterwards.
  const [handoffHint, setHandoffHint] = useState(false);
  // The example a website link came for ({ modeId, arrival, placed }), while
  // its use case is in the box: Home's heading names it, and once it is in the
  // box a line says it is ready to run.
  const [siteExample, setSiteExample] = useState(null);
  // On a phone, the example a website link placed shows its picture in place
  // of the list of examples, which would only repeat it.
  const phoneExample = isMobile && !galleryOffered && Boolean(siteExample?.placed && taskMode);
  // A brand-new account that signed up from the desktop app (ENG-4288). Home
  // greets it with one line that says it can start here or go back to the app.
  // A sign-up from Cowork web gets no notice: that person is already where
  // they meant to be, with the composer ready.
  const [desktopWelcome, setDesktopWelcome] = useState(false);
  const welcomeTakenRef = useRef(false);
  useEffect(() => {
    if (welcomeTakenRef.current) return;
    welcomeTakenRef.current = true;
    const welcome = takeSignupWelcome();
    if (!welcome) return;
    trackSignupLanded(welcome.from);
    if (welcome.from === SIGNUP_FROM_DESKTOP) setDesktopWelcome(true);
  }, []);
  // The gallery example in the composer, named under it while it is there.
  const galleryStartRef = useRef(null);
  // The prompt of a gallery example being sent at once, until that send goes.
  const autoSendRef = useRef(null);
  const [galleryHint, setGalleryHint] = useState(null);
  const [seenTaskMode, setSeenTaskMode] = useState(taskMode);
  if (taskMode !== seenTaskMode) {
    setSeenTaskMode(taskMode);
    if (taskMode?.id !== siteExample?.modeId) setSiteExample(null);
    if (!taskMode) {
      setPickedSample(null);
      setHandoffHint(false);
      setGalleryHint(null);
    }
  }
  // A start is a way to begin of its own: an example left in the box untouched
  // goes with its text, while text the person wrote or edited stays.
  const [seenStartPlaced, setSeenStartPlaced] = useState(startPlaced);
  const [exampleDropped, setExampleDropped] = useState(0);
  if (startPlaced !== seenStartPlaced) {
    setSeenStartPlaced(startPlaced);
    if (isUntouchedSample(getDraft('new'))) {
      setPickedSample(null);
      setHandoffHint(false);
      setGalleryHint(null);
      setExampleDropped((n) => n + 1);
    }
  }
  const emptyBox = useEffectEvent(() => onPrefill?.(''));
  useEffect(() => {
    if (exampleDropped) emptyBox();
  }, [exampleDropped]);

  // Task modes (slides/website/app-style prompt scaffolding) don't apply to
  // a Claude Code task — clear any mode left selected from before Coding
  // Mode was turned on, so a stale chip/placeholder/instruction can't ride
  // along into a coding-mode send once the picker itself is hidden below.
  const codingTakesBox = useEffectEvent(() => galleryFollows(null));
  useEffect(() => {
    if (!codingModeEnabled) return;
    codingTakesBox();
    setTaskMode(null);
  }, [codingModeEnabled]);

  // Sending a prompt that belongs to an onboarding step completes it no
  // matter which surface filled the composer (a console link, an example,
  // the sidebar checklist, or the user typing it by hand) — but only once the
  // send has gone out: onSend answers false when the provider preflight
  // fails (ENG-2307). A selected task mode appends its instruction line after
  // the user text (titles and search derive from the message head), unless the
  // person replaced a placed example with a request of their own, and clears
  // itself once a send is attempted. `meta` (harness/model, ENG-1656) passes
  // through untouched.
  //
  // The own-work mode sends only once the person has given it something (see
  // hasOwnMaterial: a file, text after an untouched job, or an edited job,
  // which is their own request), and composes the message the pre-release
  // test used. Its
  // send is credited to the checklist when the row opened it.
  const ownWork = taskMode === OWN_WORK_MODE;
  const [ownWorkVia, setOwnWorkVia] = useState(null);
  // A job is the app's text only while it is exactly as placed; text after it
  // is the person's material. Once they edit the job, the whole text is their
  // own request, as when they type one without a job: no guessing which words
  // are the job's. A job with nothing at all after it is "bare", the app's
  // text alone, and is cleared when the mode is left; anything typed after it
  // stays, even when it is not yet enough to send (a ":").
  const isBareJob = (draft) => {
    const job = ownWorkJobIn(draft);
    return Boolean(job) && !draft.trim().slice(job.prompt.length).trim();
  };
  // Whether the composer holds an untouched job still waiting for material.
  const awaitsMaterial = (draft) => Boolean(ownWorkJobIn(draft)) && !hasOwnMaterial(draft);
  // Whether the composer holds a bare job, for the "Now add…" hint. Set from
  // the composer's text as it changes (React skips the re-render when the
  // answer is unchanged).
  const [bareJobShown, setBareJobShown] = useState(false);
  // Leaving the mode by any route (the chip, the examples row, Coding Mode)
  // clears a bare job: outside the mode it would go out as "Clean up this
  // customer list." with no list.
  const wasOwnWorkRef = useRef(false);
  // Whether a console link opened this mode: its task is credited to the link
  // when it is sent from the mode, not when the mode opens.
  const ownWorkFromConsoleRef = useRef(false);
  useEffect(() => {
    if (ownWork) { wasOwnWorkRef.current = true; return; }
    // Only a real exit from the mode: StrictMode runs this again on mount,
    // after the console handoff may have marked the mode as the link's.
    if (!wasOwnWorkRef.current) return;
    wasOwnWorkRef.current = false;
    if (isBareJob(getDraft('new'))) onPrefill?.('');
    ownWorkFromConsoleRef.current = false;
    setOwnWorkVia(null);
    setBareJobShown(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ownWork]);
  // Closing Home (opening a task, Settings) leaves the mode behind too.
  const ownWorkRef = useRef(false);
  useInsertionEffect(() => {
    ownWorkRef.current = ownWork;
  });
  useEffect(() => () => {
    if (ownWorkRef.current && isBareJob(getDraft('new'))) setDraft('new', '');
  }, []);
  // Picking a job keeps what the person wrote: after an untouched job, what
  // follows it; otherwise all of it, an edited job included, since that is
  // their own text now. It replaces only a job still as placed.
  const placeOwnWorkJob = (prompt) => {
    const draft = getDraft('new').trim();
    const earlier = ownWorkJobIn(draft);
    const rest = earlier
      ? draft.slice(earlier.prompt.length).trim()
      : (isUntouchedSample(draft) ? '' : draft);
    const next = rest ? `${prompt} ${rest}` : `${prompt} `;
    // Written to the draft store as well, so this render already reads it,
    // before the composer applies the prefill.
    setDraft('new', next);
    setBareJobShown(awaitsMaterial(next));
    onPrefill?.(next);
  };
  const sendTracked = async (text, meta) => {
    // One comparison per send: a second Enter while it starts is refused.
    if (compare && startingComparisonRef.current) return false;
    const automatic = autoSendRef.current !== null && text === autoSendRef.current;
    autoSendRef.current = null;
    const { text: message, modeLine } = ownWork
      ? { text: composeOwnWorkMessage(text), modeLine: null }
      : modeMessage(taskMode, text, pickedSample);
    // Notes for analytics travel with this send, so a second Enter the app
    // refuses mid-send cannot clear or relabel them.
    const sendMeta = {
      ...meta,
      ...(modeLine ? { taskMode: { task_mode: taskMode.id, mode_line: modeLine, example_placed: Boolean(pickedSample) } } : {}),
      ...(ownWork && ownWorkVia ? { startVia: ownWorkVia } : {}),
      ...(!ownWork && pickedSample && pickedSample === galleryStartRef.current ? { startVia: 'gallery' } : {}),
      ...(ownWork && ownWorkFromConsoleRef.current ? { entryExampleId: OWN_WORK_START } : {}),
      ...(automatic ? { leaveBrowserPage: true } : {}),
    };
    let result;
    if (compare) {
      startingComparisonRef.current = true;
      try {
        result = await compare.onStart({ text: message, sides: comparison.sides });
      } finally {
        startingComparisonRef.current = false;
      }
      // A comparison that could not start keeps what was typed, which the
      // composer clears once any send resolves.
      if (!result) {
        onPrefill?.(text);
        return result;
      }
    } else {
      result = await onSend(message, sendMeta);
    }
    if (result) {
      const done = stepsCompletedBySend(message);
      // An example the person picked and then edited still counts as tried.
      if (!ownWork && pickedSample && resemblesSample(pickedSample, text)) done.push('see-it-work');
      done.forEach((id) => completeStepTracked(id, ownWork && ownWorkVia ? ownWorkVia : 'composer'));
    } else if (ownWork) {
      // A refused send (a second Enter while the first is still going out, or
      // a failed preflight) keeps the mode, and puts the text back, which the
      // composer clears once any send resolves: a retry still carries the
      // start-now line.
      onPrefill?.(text);
      return result;
    }
    // The box is left with no use case after a send, so the gallery has none
    // either: opened next, it shows the list of use cases.
    onUseCaseCleared?.();
    setTaskMode(null);
    setPickedSample(null);
    return result;
  };

  // A website link's start is named in the heading from the intro's first
  // letter: the link is read here, not taken, since it is taken only once the
  // box is usable, after the intro has typed. Only while the box can still get
  // that start; see where the arrival is applied for when it stops. Setup
  // blocking Home doesn't stop it: the link is taken once setup is done.
  const [arrivalHeading, setArrivalHeading] = useState(() => {
    if (codingModeEnabled || ownWorkRequest) return null;
    const handoff = peekConsoleHandoff();
    if (handoff?.entrySource !== SITE_ENTRY_SOURCE || !handoff.mode) return null;
    // An example goes in the box itself, so it doesn't wait on the gallery.
    const example = siteExampleOf(handoff);
    if (example) return { modeId: handoff.mode.id, text: example.heading, example: true };
    if ((galleryFailed && galleryOffered) || !(galleryOffered || isMobile)) return null;
    const text = findStart(handoff.mode.id, handoff.start)?.heading;
    return text ? { modeId: handoff.mode.id, text } : null;
  });
  // A start in the box names what the person is doing in Home's heading;
  // without one, the greeting.
  const headingText = boxStart?.heading || siteExample?.arrival.heading || arrivalHeading?.text || greetingText;
  const { phase, typedCount, typingText } = useBootPhase({
    serverOnline, configReady,
    greeting: headingText,
    skipIntro,
  });

  // Idle-phase orb crossfade — driven by composer typing + active
  // tasks. Two stacked OrbitMorph instances (idle + thinking) with
  // opposing opacity transitions read as one orb morphing between
  // states. While the boot choreography is running we override these
  // (thinking is forced on through the early phases, idle for later).
  const [isTyping, setIsTyping] = useState(false);
  const wantsThinking = isTyping || (activeTasks && activeTasks.length > 0);

  const orbRef = useRef(null);
  // Centre-offset is measured against this container — the home view's
  // outer column. Sidebar-aware: the orb lines up with the visual
  // centre of what the user sees as "the new task screen", not the
  // raw window centre.
  const homeRef = useRef(null);
  const centerOffsetX = useOrbCenterOffset(orbRef, homeRef);

  // The orb container only TRANSLATES during boot — scale-down /
  // scale-up live on the individual visual layers below so the user
  // sees a clearly-visible solid dot during the travel phase
  // (instead of a barely-perceptible scaled-down OrbitMorph). Layers:
  //
  //   1. BigThinking — the 64px thinking orb the surface boots into.
  //      Fades + scales down during 'collapsing' so it visually
  //      "shrinks into" the dot.
  //   2. Dot — a small solid circle (10px). Fades in at the end of
  //      'collapsing', stays visible through 'traveling' (so the
  //      travel from centre → rest position has something for the
  //      eye to follow), fades out during 'morphing'.
  //   3. IdleOrb — the 42px idle/thinking stack the home view ends
  //      on. Fades in + scales up from the dot during 'morphing'.
  const isCentered = phase === 'loading' || phase === 'collapsing';
  const isEarlyBoot = phase === 'loading' || phase === 'collapsing' || phase === 'traveling';

  // Wait for the centre offset measurement before applying any
  // boot-phase translation; otherwise the very first paint shows the
  // orb at rest position momentarily before snapping to centre.
  const orbReady = centerOffsetX != null || skipIntro;
  const orbTranslateX = (isCentered && orbReady)
    ? (centerOffsetX || 0)
    : 0;

  // Per-phase transition for the container's translate.
  const orbTransition = (() => {
    if (phase === 'collapsing') {
      return `transform ${COLLAPSE_MS}ms cubic-bezier(0.4, 0, 0.2, 1)`;
    }
    if (phase === 'traveling') {
      // Slight overshoot so the dot lands with a touch of bounce.
      return `transform ${TRAVEL_MS}ms cubic-bezier(0.34, 1.56, 0.64, 1)`;
    }
    return 'transform 320ms cubic-bezier(0.4, 0, 0.2, 1)';
  })();

  // ── Per-layer opacity / scale ──
  const bigThinkingOpacity = (phase === 'loading') ? 1 : 0;
  const bigThinkingScale   = (phase === 'loading') ? 1 : 0.18;

  const dotOpacity = (phase === 'collapsing' || phase === 'traveling') ? 1 : 0;

  // The idle layer scales from 0.18 (dot-sized) to 1.0 during morph
  // so it visually "grows out of" the dot's last position. Stays at
  // scale 1 for typing/settling/idle.
  const idleLayerOpacity = (phase === 'morphing' || phase === 'typing'
    || phase === 'settling' || phase === 'idle') ? 1 : 0;
  const idleLayerScale = idleLayerOpacity ? 1 : 0.18;

  // Within the idle layer, crossfade between idle and thinking
  // OrbitMorph instances based on runtime activity. Pre-morphing
  // the idle layer is invisible anyway, so these only matter once
  // we're past 'morphing'.
  const inIdleWithActivity = phase === 'idle' && wantsThinking;
  const idleOpacity      = inIdleWithActivity ? 0 : 1;
  const thinkingOpacity  = inIdleWithActivity ? 1 : 0;
  const bigThinkingPaused = usePauseAfterFade(!bigThinkingOpacity, COLLAPSE_MS);
  const idlePaused = usePauseAfterFade(!idleLayerOpacity || !idleOpacity, CROSSFADE_MS);
  const thinkingPaused = usePauseAfterFade(!idleLayerOpacity || !thinkingOpacity, CROSSFADE_MS);

  // Greeting text visibility. Hidden during loading/collapsing/
  // traveling/morphing (orb hasn't settled yet); typewrites during
  // 'typing'; full opacity during settling/idle.
  const showText = phase === 'typing' || phase === 'settling' || phase === 'idle';
  const typedText = (phase === 'typing')
    ? typingText.slice(0, typedCount)
    : (taskMode === OWN_WORK_MODE ? t('home.ownWorkHeading', { product: productName('Cowork') }) : headingText);

  // Composer fades in during 'settling' and stays for 'idle'.
  const showInteractiveSurface = phase === 'settling' || phase === 'idle';

  // A console link that opened Home is applied once, when the composer is
  // actually usable, so `composer_ready` means the user can type and send.
  // The sample is placed exactly as a sample click would place it, and never
  // sent. An unsent draft wins over the sample when it is the user's own text;
  // one that is still an earlier sample, untouched, is not, and is replaced.
  const composerUsable = showInteractiveSurface && !blocked;

  // Drop the parent's prefill on the way out, but only once the composer has
  // been on screen to take it. Behind the connect-a-provider panel there is
  // no composer, so a prefill sent then is still waiting and must survive a
  // trip to Settings.
  const composerShownRef = useRef(false);
  useEffect(() => {
    if (composerUsable) composerShownRef.current = true;
  }, [composerUsable]);
  useEffect(
    () => () => {
      if (composerShownRef.current) onPrefillConsumed?.();
    },
    [] // eslint-disable-line react-hooks/exhaustive-deps
  );

  // A job left bare in the composer from an earlier visit to the mode would
  // go out without the mode. Runs before the console handoff, which may place
  // an example in its place.
  const bareJobCheckedRef = useRef(false);
  useEffect(() => {
    if (!composerUsable || bareJobCheckedRef.current) return;
    bareJobCheckedRef.current = true;
    const draft = getDraft('new');
    // The own-work prompt an earlier build placed goes too: sent without the
    // mode it asks Cowork to open with a question.
    if (!ownWorkRequest && (isBareJob(draft) || RETIRED_PROMPTS.includes(draft.trim()))) onPrefill?.('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [composerUsable]);

  // A console or website link that finds the connect-a-provider panel
  // instead of a composer is still an arrival. Once the panel has held for a
  // few seconds (a slow /health can report it briefly at boot), it is recorded
  // on its own and the link is left waiting, so the sample or use case still
  // lands if the composer becomes usable later, without a second record.
  const [blockedSettled, setBlockedSettled] = useState(false);
  if (!blocked && blockedSettled) setBlockedSettled(false);
  useEffect(() => {
    if (!blocked) return undefined;
    const timer = setTimeout(() => setBlockedSettled(true), BLOCKED_ARRIVAL_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [blocked]);
  const blockedArrivalRef = useRef(false);
  useEffect(() => {
    if (!blocked || !blockedSettled || blockedArrivalRef.current) return;
    blockedArrivalRef.current = true;
    const handoff = peekConsoleHandoff();
    if (!handoff || handoff.recorded) return;
    markConsoleHandoffRecorded();
    const example = handoff.sample
      ?? (handoff.entrySource === SITE_ENTRY_SOURCE ? siteExampleOf(handoff)?.sample : null);
    const exampleId = example
      ? sampleId(example.label)
      : (handoff.start === OWN_WORK_START ? OWN_WORK_START : null);
    const arrival = siteArrivalProps(handoff);
    trackComposerReady(handoff.entrySource, exampleId, false, handoff.placement, {
      blocked: true, ...(arrival ? { arrival } : {}),
    });
  }, [blocked, blockedSettled]);

  // A website link selects its use case in the box, and nothing is sent. A
  // start that is one of the use case's examples also places it, unless the
  // person has text of their own there. Where the gallery is offered it then
  // opens on that use case once its list has loaded, with the link's start;
  // where it is not (a phone), the use case stays in the box alone, and
  // `siteArrival.opens` says so.
  const [siteArrival, setSiteArrival] = useState(null);
  const siteGalleryDoneRef = useRef(false);
  const applySiteArrival = (handoff) => {
    const arrival = siteArrivalProps(handoff);
    const example = siteExampleOf(handoff);
    let placed = false;
    if (!codingModeEnabled && !ownWorkRequest) {
      // An example left from an earlier visit is not the person's text and
      // would go out under this use case; their own draft stays.
      const draft = getDraft('new');
      const draftIsTheirs = Boolean(draft) && !isUntouchedSample(draft);
      placed = Boolean(example && onPrefill) && !draftIsTheirs;
      if (placed) onPrefill(example.sample.prompt);
      else if (draft && !draftIsTheirs) onPrefill?.('');
      setPickedSample(placed ? example.sample : null);
      setHandoffHint(false);
      setTaskMode(handoff.mode);
      setSiteExample(example ? { modeId: handoff.mode.id, arrival: example, placed } : null);
      setSiteArrival({ modeId: handoff.mode.id, start: handoff.start, sample: example?.sample ?? null, opens: siteArrivalOpens({ galleryOffered }) });
    } else {
      onLinkLetGo?.();
    }
    const exampleId = example ? sampleId(example.sample.label) : null;
    setEntryAttribution(SITE_ENTRY_SOURCE, placed ? exampleId : null, null, arrival);
    if (!handoff.recorded) trackComposerReady(SITE_ENTRY_SOURCE, exampleId, placed, null, { arrival });
  };
  // The link's heading gives way once the box has the start, or once the box
  // will not get it: the arrival is not applied, the person moved on, the
  // gallery's list failed, or nothing here hands the start over. (A link that
  // is gone when it is taken drops it where it is taken.)
  if (arrivalHeading) {
    const notComing = siteArrival
      ? taskMode?.id !== siteArrival.modeId || !siteArrival.start || (siteArrival.opens === SITE_OPENS_HOME && !isMobile)
      : Boolean(taskMode) && taskMode.id !== arrivalHeading.modeId;
    if (boxStart || siteExample || (galleryFailed && galleryOffered && !arrivalHeading.example) || codingModeEnabled || ownWorkRequest || notComing) setArrivalHeading(null);
  }
  useEffect(() => {
    if (!siteArrival || siteArrival.opens !== SITE_OPENS_GALLERY || siteGalleryDoneRef.current) return;
    // The person moved on (another use case, a send) before the list loaded.
    if (taskMode?.id !== siteArrival.modeId) {
      siteGalleryDoneRef.current = true;
      onLinkLetGo?.();
      return;
    }
    // Its list failed: the gallery shows that, and the link still opens it on
    // the use case if a retry loads it.
    if (galleryFailed) onLinkLetGo?.();
    if (!onShowUseCase || !active) return;
    siteGalleryDoneRef.current = true;
    onShowUseCase(siteArrival.modeId, {
      start: siteArrival.start, ...(siteArrival.sample ? { sample: siteArrival.sample } : {}),
    });
    // The link has opened it: later openings are the person's own.
    onLinkLetGo?.();
  }, [siteArrival, taskMode, onShowUseCase, active, galleryFailed, onLinkLetGo]);
  // On a phone the link's start is offered on Home itself, above the box.
  // Handed over once, so a later visit is normal Home.
  const siteHomeStartDoneRef = useRef(false);
  useEffect(() => {
    if (!siteArrival || siteArrival.opens !== SITE_OPENS_HOME || !siteArrival.start || siteArrival.sample || siteHomeStartDoneRef.current) return;
    siteHomeStartDoneRef.current = true;
    if (isMobile && taskMode?.id === siteArrival.modeId) onHoldUseCaseStart?.(siteArrival.modeId, { start: siteArrival.start });
  }, [siteArrival, taskMode, isMobile, onHoldUseCaseStart]);

  const handoffTakenRef = useRef(false);
  const linkTakenRef = useRef(false);
  useEffect(() => {
    if (!composerUsable || handoffTakenRef.current) return;
    handoffTakenRef.current = true;
    const handoff = takeConsoleHandoff();
    // The link expired or was used elsewhere since it was read: its start won't come.
    if (handoff?.entrySource !== SITE_ENTRY_SOURCE) {
      setArrivalHeading(null);
      onLinkLetGo?.();
    }
    if (!handoff) return;
    linkTakenRef.current = true;
    if (handoff.entrySource === SITE_ENTRY_SOURCE) {
      applySiteArrival(handoff);
      return;
    }
    const { sample } = handoff;
    // The own-work start opens the own-work mode and places nothing.
    const ownWorkOpened = !sample && handoff.start === OWN_WORK_START && Boolean(onPrefill) && !codingModeEnabled;
    if (ownWorkOpened) {
      galleryFollows(OWN_WORK_MODE);
      setTaskMode(OWN_WORK_MODE);
      ownWorkFromConsoleRef.current = true;
    }
    // A checklist row clicked before the composer was ready asked for the
    // own-work mode; an example placed now would be taken as material there.
    const placed = sample && !ownWorkRequest ? sample.prompt : null;
    const draft = getDraft('new');
    const draftIsUsers = Boolean(draft) && !isUntouchedSample(draft);
    const prefilled = Boolean(placed && onPrefill && !codingModeEnabled && !draftIsUsers);
    if (prefilled) {
      if (sample) {
        galleryFollows(handoff.mode);
        setTaskMode(handoff.mode);
        setPickedSample(sample);
        setHandoffHint(true);
      }
      onPrefill(placed);
    } else if (!placed && onPrefill && draft && !draftIsUsers) {
      // "Start a task" promises an empty composer. A sample left there from an
      // earlier visit is not the user's text, so it goes; their own draft stays.
      onPrefill('');
    }
    const exampleId = sample ? sampleId(sample.label) : (ownWorkOpened ? OWN_WORK_START : null);
    // The task is credited to the example only if the example was placed (or
    // the own-work mode opened); a kept draft of the user's own is not the
    // example's doing. The own-work credit is added by the send from the mode
    // (entryExampleId), so a task sent after leaving it is not credited.
    const credited = sample ? prefilled : ownWorkOpened;
    setEntryAttribution(handoff.entrySource, sample && prefilled ? exampleId : null, handoff.placement);
    if (!handoff.recorded) trackComposerReady(handoff.entrySource, exampleId, credited, handoff.placement);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [composerUsable]);

  // The account's own sign-up entry (consoleHandoff.ts holdAccountEntry) opens
  // like a website link, but only before the person's first task: it waits
  // until the task list has loaded empty, which a failed load followed by a
  // retry can reach late. Someone with a task never takes it, and the held
  // entry expires. A link or console handoff taken above wins.
  const accountEntryDoneRef = useRef(false);
  const applyAccountEntry = useEffectEvent((entry) => applySiteArrival(entry));
  useEffect(() => {
    if (!composerUsable || !firstRun || accountEntryDoneRef.current) return;
    accountEntryDoneRef.current = true;
    const entry = takeAccountEntry();
    if (entry && !linkTakenRef.current) applyAccountEntry(entry);
  }, [composerUsable, firstRun]);

  useEffect(() => {
    if (!ownWorkRequest || !composerUsable || codingModeEnabled) return;
    // An example or job left in the composer is the app's text, not the
    // person's material, so the mode starts without it.
    const draft = getDraft('new');
    if (draft && isUntouchedSample(draft)) onPrefill?.('');
    setPickedSample(null);
    setHandoffHint(false);
    galleryFollows(OWN_WORK_MODE);
    setTaskMode(OWN_WORK_MODE);
    setOwnWorkVia('checklist');
    onOwnWorkRequestConsumed?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ownWorkRequest, composerUsable, codingModeEnabled]);

  // A one-click send belongs to the visit it was clicked in. A pick still
  // waiting when setup blocks Home, or when the person leaves it (or hides it
  // behind Code Mode), only fills the box once Home can take it: the send
  // needs a fresh click.
  const waitingPickRef = useRef(null);
  useInsertionEffect(() => {
    waitingPickRef.current = galleryPick;
  });
  const holdPickRef = useRef(onGalleryPickHeld);
  useInsertionEffect(() => {
    holdPickRef.current = onGalleryPickHeld;
  });
  useEffect(() => {
    if (galleryPick?.send && (blocked || !active)) onGalleryPickHeld?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [galleryPick, blocked, active]);
  useEffect(() => () => {
    if (waitingPickRef.current?.send) holdPickRef.current?.();
  }, []);

  // An example started from the gallery is placed once the composer is usable,
  // exactly as one picked under the composer: its mode selected, its prompt in
  // the box. One the click said to send (galleryRules.startsNow) is then sent
  // as if Send were pressed, on its own: without the page open in the browser
  // beside Home. The person chose it, so it replaces what is there.
  useEffect(() => {
    if (!galleryPick || !composerUsable || !active || codingModeEnabled || !onPrefill) return;
    const { entry } = galleryPick;
    galleryStartRef.current = entry.sample;
    galleryFollows(entry.mode);
    setTaskMode(entry.mode);
    setPickedSample(entry.sample);
    setSiteExample(null);
    setHandoffHint(false);
    // Files attached since the click would ride along, and a provider not yet
    // known to be set up may not be; the example then waits for Send.
    const send = Boolean(galleryPick.send) && configReady === true && !(attachments?.length);
    autoSendRef.current = send ? entry.sample.prompt : null;
    setGalleryHint(send ? null : entry.title);
    trackExamplePicked(entry.id, 'gallery');
    onPrefill(entry.sample.prompt, undefined, send);
    onGalleryPickConsumed?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [galleryPick, composerUsable, active, codingModeEnabled]);

  // Shows the examples once the composer is usable, like the console handoff.
  useEffect(() => {
    if (!examplesRequest || !composerUsable || codingModeEnabled) return;
    galleryFollows(FEATURED_EXAMPLES_MODE);
    setTaskMode(FEATURED_EXAMPLES_MODE);
    onExamplesRequestConsumed?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [examplesRequest, composerUsable, codingModeEnabled]);

  const showMobileGrid = isMobile && showInteractiveSurface && !blocked && !codingModeEnabled && !taskMode && !ownWork && !compare;
  const TaskActions = showMobileGrid ? MobileTaskGrid : TaskModePills;

  return (
    <div
      ref={homeRef}
      data-mobile-compose={isMobile && showInteractiveSurface && !blocked || undefined}
      data-mobile-grid={showMobileGrid || undefined}
      data-home-page
      className="relative flex-1 overflow-auto flex flex-col items-center justify-center pt-0 px-10 pb-[60px] bg-transparent mode-enter [container:home/inline-size]"
    >
      {desktopWelcome && (
        // Out of the flow, so the centred greeting and composer do not move
        // when the notice appears or is dismissed. It sits below the buttons at
        // the top right: on one line with them, they cover its close button at
        // narrower panes, and longer languages and the plan offer widen them.
        <div
          role="status"
          className="absolute top-[52px] left-1/2 -translate-x-1/2 z-10 max-w-[calc(100%-32px)] flex items-center gap-2 w-max rounded-lg border border-line bg-surface-2 pl-4 pr-1.5 py-1 text-[12.5px] text-ink-2 shadow-sm"
        >
          <span className="min-w-0">{t('home.signupWelcome.fromDesktop', { product: productName('Cowork') })}</span>
          <button
            type="button"
            className="mini-icon-btn shrink-0"
            aria-label={t('home.signupWelcome.dismiss')}
            onClick={() => setDesktopWelcome(false)}
          >
            {Ico.close(12)}
          </button>
        </div>
      )}
      {(() => {
        const actions = (
          <>
            <HomeUpgradeButton />
            {onOpenGallery && (
              <Button variant="default" size="sm" onClick={onOpenGallery}>
                {Ico.grid(14)} {t('gallery.open')}
              </Button>
            )}
            {topShortcuts}
          </>
        );
        // Home has no crumbs, so its actions take the titlebar row's right
        // end, where every other view keeps its own. Without a titlebar
        // (phone, tests) they float in the corner as before.
        return titlebar ? (
          <AppHeader>
            <span aria-hidden="true" />
            <div className="flex items-center gap-2 shrink-0">{actions}</div>
          </AppHeader>
        ) : (
          <div className="absolute top-3.5 right-3.5 z-10 flex items-center gap-2">{actions}</div>
        );
      })()}
      {/* Deliberate exception to the .s-* ladder. This is the home hero, and
          the ladder has no rung between s-h1 (28px) and s-display (44px): 28px
          is dwarfed by the 42px orb, 44px wraps to two lines in the 640px
          column. So it sits at a bespoke 36px (text-3xl), balanced against the
          orb. Always flex-start — the orb stays at its REST flow position
          (ml -58) and moves via translateX during boot. Tight leading: at
          narrow widths the greeting wraps to two lines.
          data-orb-rest marks when the orb has left the centre, so a narrow
          column can hide it (globals.css) without hiding the boot spinner. */}
      <h1
        hidden={showMobileGrid}
        data-orb-rest={isEarlyBoot ? undefined : ''}
        className="home-greeting-row font-[family-name:var(--font-display)] text-3xl leading-[1.15] font-semibold tracking-[-0.004em] text-strong mt-0 mx-0 mb-7 w-full max-w-[var(--composer-max-width,640px)] flex items-center gap-4 justify-start">
        <span
          ref={orbRef}
          // inline-flex (not inline-block) keeps the container out of the inline
          // baseline system — under a transform, inline-block can shift a couple
          // px relative to the text. The visual layers inside are absolutely
          // positioned, so this align/justify only sets the OUTER vertical
          // alignment with the greeting.
          className="home-orb relative w-[42px] h-[42px] shrink-0 ml-[-58px] inline-flex items-center justify-center"
          style={{
            // Dynamic: the container only translates (centre during boot, rest
            // during travel), fades in once the centre-offset lands, and swaps
            // its per-phase transition + will-change. Identity → 'none' so it
            // doesn't create a stacking context when idle.
            transform: (orbTranslateX === 0)
              ? 'none'
              : `translateX(${orbTranslateX}px)`,
            opacity: orbReady ? 1 : 0,
            transition: `${orbTransition}, opacity 200ms ease-out`,
            willChange: isEarlyBoot ? 'transform' : 'auto',
          }}
        >
          {/* 1) Big thinking orb — booted-into state. Fades + shrinks
                 during 'collapsing' so the visual reads as "the orb
                 collapsed into the dot below." */}
          <span
            className="absolute top-1/2 left-1/2 w-16 h-16 pointer-events-none"
            style={{
              transform: `translate(-50%, -50%) scale(${bigThinkingScale})`,
              opacity: bigThinkingOpacity,
              transition: `opacity ${COLLAPSE_MS}ms ease-out, transform ${COLLAPSE_MS}ms cubic-bezier(0.4, 0, 0.2, 1)`,
            }}
          >
            <OrbitMorph size={64} state="thinking" paused={bigThinkingPaused} />
          </span>

          {/* 2) The dot. Solid accent circle, 10px. Visible during
                 collapsing (fades in as the big orb shrinks),
                 traveling (the eye follows it from centre to rest),
                 and the start of morphing (fades out as the idle
                 orb scales up over it). */}
          <span
            aria-hidden
            className="absolute top-1/2 left-1/2 w-[10px] h-[10px] rounded-full bg-accent shadow-[0_0_12px_color-mix(in_srgb,var(--accent)_55%,transparent)] -translate-x-1/2 -translate-y-1/2 [transition:opacity_320ms_ease-in-out] pointer-events-none"
            style={{ opacity: dotOpacity }}
          />

          {/* 3) Idle/thinking orb stack — the resting visual. Scales
                 up from the dot during 'morphing' (so the dot
                 visibly evolves into the orb), then stays at full
                 size for typing → idle, with the existing
                 idle/thinking activity crossfade. */}
          <span
            className="absolute top-1/2 left-1/2 w-[42px] h-[42px] pointer-events-none"
            style={{
              transform: `translate(-50%, -50%) scale(${idleLayerScale})`,
              opacity: idleLayerOpacity,
              transition: `opacity ${MORPH_MS}ms ease-out, transform ${MORPH_MS}ms cubic-bezier(0.34, 1.56, 0.64, 1)`,
            }}
          >
            <OrbitMorph
              size={42}
              state="idle"
              paused={idlePaused}
              style={{
                position: 'absolute', inset: 0,
                opacity: idleOpacity,
                transition: `opacity ${CROSSFADE_MS}ms ease-in-out`,
              }}
            />
            <OrbitMorph
              size={42}
              state="thinking"
              paused={thinkingPaused}
              style={{
                position: 'absolute', inset: 0,
                opacity: thinkingOpacity,
                transition: `opacity ${CROSSFADE_MS}ms ease-in-out`,
              }}
            />
          </span>
        </span>
        {showText && (
          <span style={{
            // The typed substring (or full text once we're past
            // 'typing'). No caret — letters just appear next to the
            // orb, one per tick. The wrapping span fades in subtly
            // so the first character doesn't pop.
            opacity: 1,
            animation: phase === 'typing'
              ? 'boot-fadein 200ms ease-out both'
              : undefined,
          }}>{typedText}</span>
        )}
      </h1>

      {/* Composer + active list. Mounted from 'settling' onward; the
          fade-in animation only plays on first mount (when phase
          flips from morphing to settling). On 'idle' they're already
          present at full opacity. */}
      {showInteractiveSurface && (
        <div className="home-compose-area w-full flex flex-col items-center [animation:boot-fadein_500ms_ease-out_both]">
          {blocked ? (
            <div className="home-connect-card">
              <span className="w-9 h-9 rounded-[9px] inline-flex items-center justify-center bg-[var(--primary-50)] text-[var(--primary-700)] shrink-0">{Ico.key(20)}</span>
              <div className="home-connect-card__body">
                <div className="text-base font-[650] text-strong">{PLATFORM_UI ? t('home.connectProvider.title') : t('home.connectProvider.operatorTitle')}</div>
                <div className="text-sm text-[var(--frost-700)] mt-[3px]">{PLATFORM_UI
                  ? t(billingCopyKey('home.connectProvider.body'))
                  : t('home.connectProvider.operatorBody')}</div>
              </div>
              {PLATFORM_UI && <div className="home-connect-card__actions">
                {offersBilling() && <Button
                  variant="primary"
                  onClick={() => {
                    // Same card, same trigger as ChatView's provider_required
                    // (ENG-1533) — one surface reached two ways, so the two must
                    // not read as different causes in the funnel.
                    trackBillingOpened('connect_provider');
                    host.openExternal(consoleLink(MINDS_BILLING_URL));
                  }}
                >{t('home.connectProvider.startFree')}</Button>}
                <Button
                  variant="primary"
                  onClick={() => onOpenSettings?.('agent')}
                  style={{ background: 'transparent', color: 'var(--primary-700)', border: '1px solid var(--primary-700)' }}
                >{t('sidebar.openSettings')}</Button>
              </div>}
            </div>
          ) : (
            <>
            {phoneStarts && (
              <UseCaseStarts
                mode={taskMode}
                picked={boxStart.id}
                onPick={onPickUseCaseStart}
                className="w-full max-w-[var(--composer-max-width,640px)] mb-4"
              />
            )}
            <Composer
              hideMeta={firstRun}
              hideProjectPicker={isMobile}
              focusRequest={composerFocusRequest}
              metaEnd={modeSwitch}
              modelControl={comparison.pickers}
              onSend={sendTracked}
              placeholder={boxStart ? boxStart.placeholder : taskMode ? taskMode.placeholder : undefined}
              taskMode={taskMode}
              startAttach={boxStart?.attach && !attachments?.length ? boxStart : null}
              onClearTaskMode={() => {
                if (isUseCase(taskMode)) onUseCaseCleared?.();
                setTaskMode(null);
              }}
              prefill={prefill}
              project={project}
              onProjectChange={onProjectChange}
              model={model}
              onModelChange={onModelChange}
              effort={effort}
              onEffortChange={onEffortChange}
              projects={projects}
              models={models}
              modelMeta={modelMeta}
              attachments={attachments}
              connectors={connectors}
              onNavigateToConnectors={onNavigateToConnectors}
              onAttachFiles={onAttachFiles}
              onAddGoogleDriveFiles={onAddGoogleDriveFiles}
              onAddNotionPages={onAddNotionPages}
              onRemoveAttachment={onRemoveAttachment}
              disabledConnections={disabledConnections}
              onUpdateConnectorMute={onUpdateConnectorMute}
              onStartVoiceCall={onStartVoiceCall}
              voiceCall={composerVoiceCall}
              dictationAvailable={dictationAvailable}
              browserSwitch={browserSwitch}
              onCreateProject={onCreateProject}
              onTypingChange={(typing) => {
                setIsTyping(typing);
                if (typing) onComposeTask?.();
              }}
              codingModeEnabled={codingModeEnabled}
              onOpenSettings={onOpenSettings}
              codingModelDefault={codingModelDefault}
              harnessClaudeCodeEnabled={harnessClaudeCodeEnabled}
              sendsMeta
              canSend={compare
                ? (value) => comparison.ready && Boolean(value.trim())
                : ownWork ? (value) => hasOwnMaterial(value, attachments?.length || 0) : null}
              onValueChange={ownWork ? (value) => setBareJobShown(awaitsMaterial(value)) : undefined}
            />
            </>
          )}
          {/* Everything below the composer lives in a zero-height wrapper:
              the centered column lays out as if nothing is here, so the
              greeting + composer never shift when pills swap for the
              (taller) sample list or when active tasks appear. The content
              overflows downward; the scroll container still reaches it
              because descendant overflow extends the scrollable area. */}
          <div className="home-suggestions w-full h-0 max-sm:h-auto overflow-visible flex flex-col items-center">
            {/* What to do with an example placed in the box: a help card, as
                the app gives other guidance, not loose text under the box. */}
            {/* Compare: what it does, in a word, and anything about either
                model's credits that would stop it. */}
            {compare && (
              <Alert variant="info" role="status" className="mt-3 w-full max-w-[var(--composer-max-width,640px)]">
                {t('home.compareHelp')}
              </Alert>
            )}
            {comparison.notice && (
              <div className="mt-3 w-full max-w-[var(--composer-max-width,640px)]">{comparison.notice}</div>
            )}
            {startFallback && (
              <p className="mt-3 mb-0 w-full max-w-[var(--composer-max-width,640px)] text-[13px] text-ink-2">
                {startFallback.before}
                <button
                  type="button"
                  className={INLINE_LINK_BTN}
                  onClick={() => {
                    onPickUseCaseStart(startFallback.target.id);
                    setComposerFocusRequest((n) => n + 1);
                  }}
                >
                  {startFallback.target.label}
                </button>
                {startFallback.after}
              </p>
            )}
            {phoneStarts && boxStart.phoneFallback && !attachments?.length && (
              <Button
                variant="subtle"
                className="mt-3"
                onClick={() => {
                  onPickUseCaseStart(boxStart.phoneFallback.start);
                  setComposerFocusRequest((n) => n + 1);
                }}
              >
                {boxStart.phoneFallback.label}
              </Button>
            )}
            {galleryHint && taskMode && (
              <Alert variant="info" role="status" className="mt-3 w-full max-w-[var(--composer-max-width,640px)]">
                {t('home.galleryHint', { title: galleryHint })}
              </Alert>
            )}
            {siteExample?.placed && taskMode && (
              <Alert variant="info" role="status" className="mt-3 w-full max-w-[var(--composer-max-width,640px)]">
                {t('home.siteExampleHint')}
              </Alert>
            )}
            {phoneExample && (
              <ArrivalExample
                mode={taskMode}
                sample={siteExample.arrival.sample}
                className="mt-3 w-full max-w-[var(--composer-max-width,640px)]"
              />
            )}
            {handoffHint && taskMode && (
              <Alert variant="info" role="status" className="mt-3 w-full max-w-[var(--composer-max-width,640px)]">
                {t('home.handoffHint')}
              </Alert>
            )}
            {/* Samples only render when onPrefill exists — a sample click's
                whole job is prefilling the composer, so without the callback
                it would be a silent dead click (same gate the old
                HomeSuggestions had). Hidden entirely in Coding Mode — the
                slides/website/app-style prompt scaffolding these offer
                doesn't apply to a Claude Code task. */}
            {!blocked && !codingModeEnabled && (
              ownWork
                ? (onPrefill && (
                  <OwnWorkPanel
                    waitingForMaterial={bareJobShown && !attachments?.length}
                    onPickJob={placeOwnWorkJob}
                    onAttachFiles={onAttachFiles}
                  />
                ))
                : taskMode
                ? (onPrefill && !(onShowUseCase && isUseCase(taskMode)) && !phoneStarts && !phoneExample && (
                  <TaskModeSamples
                    mode={taskMode}
                    onPick={(prompt) => {
                      const hit = findSampleByPrompt(prompt);
                      setPickedSample(hit?.sample ?? null);
                      setSiteExample(null);
                      if (hit) trackExamplePicked(sampleId(hit.sample.label), taskMode.id);
                      onPrefill(prompt);
                    }}
                  />
                ))
                : (
                  <TaskActions
                    onPick={(mode) => {
                      setTaskMode(mode);
                      if (onShowUseCase && isUseCase(mode)) onShowUseCase(mode.id);
                    }}
                  />
                )
            )}
            {/* Finished tasks only while Home is in view: it stays mounted behind
                the Code workspace, where a listed task would count as shown to
                someone who never saw it. */}
            <ActiveList tasks={activeTasks} finished={active && !codingModeEnabled ? finishedTasks : []} onSelect={onSelectTask} onClear={onClearActive} />

          </div>
        </div>
      )}
    </div>
  );
}
