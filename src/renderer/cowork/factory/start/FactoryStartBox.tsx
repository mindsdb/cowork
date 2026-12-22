import { X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { diagnostic } from '../../../../shared/diagnostics';
import type { CodexCheckout, FactoryAgentInfo, SetupAction } from '../../../../shared/factory-launch';
import { makesBranch } from '../../../../shared/factory-branch';
import {
  isOneOf, isServiceHarness, keptUpdatePage, START_HARNESSES, START_REFUSALS as UPDATE_PAGE_REFUSALS, WORK_ITEM_MODES, WORK_KINDS,
  type FactoryStartPick, type FactoryStartReceipt, type FactoryStartRequest, type MemoryLevel, type StartHarness, type StartOwnPicks,
  type WorkItemMode, type WorkKind,
} from '../../../../shared/factory-contract';
import { factoryLaunch, isWeb } from '../../../platform/host';
import { useTranslation } from '../../../lib/i18n';
import { useToastManager } from '../../components/ui/Toast';
import { useConfirm } from '../../components/ConfirmModal';
// @ts-expect-error ProjectPicker.jsx has no declaration file.
import ProjectPicker from '../../components/ProjectPicker';
import Ico from '../../components/Icons';
import Select from '../../components/ui/Select';
import { postFirstStartAnswer } from '../asks/useFactoryAsks';
import { askCoordinator } from '../coordinator/askCoordinator';
import { readCoordinator } from '../coordinator/coordinatorApi';
import { bringCoordinator, coordinatorTakesLine, useCoordinatorOnStart, type CoordinatorRead } from '../coordinator/coordinatorOnStart';
import { useInboxSnapshot } from '../inbox/inboxSnapshot';
import { flowFor } from '../flow';
import { skillLines } from '../skills/skillLayerLabels';
import { useSkillDependenciesSupported } from '../skills/skillDependencies';
import { useSkillLayers } from '../skills/useSkillLayers';
import { useInboxEntries } from '../inbox/inboxSnapshot';
import { markWorkItemRead } from '../workItems';
import { imageWords } from '../library/imageIntake';
import { onFactoryProjectPicked, pickFactoryProject, readFactoryProject } from '../factoryProject';
import { HostedStartComposer } from './HostedStartComposer';
import { BranchLine } from './BranchLine';
import { useBranchLine } from './useBranchLine';
import type { ShownChecks } from './useHostedPreflight';
import { launchHarness, readFirstStart, samePick, startBoxPick, validStartPrefill, validPick, type ResolvedStartPrefill } from './firstStart';
import { useFirstStart } from './useFirstStart';
import { noteModePick, useStartPrefill } from './useStartPrefill';
import { useFactoryServiceAnswering, useFactorySignedOut } from '../account/useFactoryAccount';
import { SignInLine } from '../account/FactorySignIn';
import {
  createStartWorkItem, NoCoordinatorRefused, PrFixRefused, StartCreateRefused, StartModeChanged, startRequestBody, StartRequestError, withoutPreparing,
} from './startRequest';
import { dropSpawnChecks, keepSpawnChecks, useAntonRefusal, useSpawnChecks } from './spawnChecks';
import { changedPicks, heldPicks, layeredPick, shownOwnPicks, suggestionHolds, switchedPicks, type OwnPicks } from './coordinatorSuggestion';
import { DEFAULT_START_PICK, startEffortLevels, SuggestedTag, useOpeningPick, type CoordinatorTags, type StartCatalog } from './StartPicks';
import { ModePill } from './ModePill';
import type { ConnectorConnection } from '../../api';
import { hasLinearIssueLink, LinearConnectionNotice } from './LinearConnectionNotice';
import { SampleStarts, type AfterSampleSetUp } from './SampleStarts';
import type { StarterExample } from './starterExamples';
import { linkedImages, useStartImages, withoutImageLinks } from './startBoxImages';

const LOGGER = 'renderer.factory';

interface ProjectChoice { id: string; name: string; display_name?: string | null }
interface StartDraft {
  projectId: string | null;
  text: string;
  kind: WorkKind | null;
  pick: FactoryStartPick;
  /** The opening against which the user edited the unsent pick. */
  manualOpening?: ResolvedStartPrefill;
  /** Only set when the user selects a harness in the Start box. */
  selectedHarness?: StartHarness;
  selectedClaudeMode?: 'own_login' | 'mindshub';
  /** Only set when the user picks a mode in the Mode pill, and only then does
   *  the first Start send it as `mode`. It stays through a change of kind or
   *  project. Without it, the pill shows the mode the project's next work
   *  item starts in, from the read, and the first Start sends that mode as
   *  `shown_mode`. */
  mode?: WorkItemMode;
  request: FactoryStartRequest | null;
  receipt: FactoryStartReceipt | null;
  editedOpening?: number;
  /** The Library page whose "Update it with an agent" opened this draft. Only
   *  that action sets it. The draft drops it when its text stops naming the
   *  page or its project changes, and nothing typed brings it back. */
  updatePageId?: string;
  /** The Draft to-do whose Start opened this draft, which the Start turns
   *  into a work item in place. Only a to-do's Start sets it. The box names it
   *  above the text, where × drops it. The draft also drops it when its text
   *  is cleared or replaced whole, when its project changes, and when the
   *  sidecar no longer finds the to-do. */
  workItemId?: string;
  /** The to-do's title, which the box names the to-do by. */
  todoTitle?: string;
  /** The to-do's note version the seed's text was read from. The Start sends
   *  it with the to-do, so the sidecar keeps a newer note edit beside it. */
  noteBaseVersion?: number;
  /** The text the to-do's seed put in. A later Start on the same to-do
   *  replaces a text still equal to it, and keeps one the user edited. */
  seedText?: string;
  /** The user picked from the kind menu in this box, so a kind the project's
   *  coordinator suggested for the to-do no longer takes the menu's place. */
  kindPicked?: boolean;
  /** The picks the user changed in this box, or kept through a change of
   *  harness. The opening of a new harness or project, and the coordinator's
   *  suggestion for the to-do, leave them as they are, even one that arrives
   *  while the box is open. */
  ownPicks?: OwnPicks;
  /** The box is typing the prepare line for the receipt's work item: it
   *  saves this right before the line goes, and drops the draft right after,
   *  so a draft that still holds it can't say whether the line went. */
  prepareTyped?: boolean;
  /** The links to images this box stored in the draft's project and wrote
   *  into its text, in the order they went in. A change of project asks
   *  before it removes those the text still holds. */
  imageLinks?: string[];
}

/* The pick an opening's row puts in the box, on the Claude path the user
   picked when the row runs Claude Code. */
function openingPick(opening: ResolvedStartPrefill, claudeMode: StartDraft['selectedClaudeMode']): FactoryStartPick {
  const { harness, launch_mode, model, effort, ultracode } = opening.prefill;
  const hosted = harness === 'claude_code' && (claudeMode ?? launch_mode) === 'mindshub';
  return { ...(harness !== 'claude_code' && { harness }), ...(hosted && { launch_mode: 'mindshub' as const }), model, effort, ultracode };
}

function freshDraft(projectId: string | null): StartDraft {
  const pick = !factoryLaunch.supportsHostedClaude() && factoryLaunch.supportsEngine?.()
    ? { ...DEFAULT_START_PICK, harness: 'codex_engine' as const } : DEFAULT_START_PICK;
  return { projectId, text: '', kind: null, pick, request: null, receipt: null };
}

/* A standalone Start tab and the Welcome composer keep separate drafts. */
function draftStorageKey(storeKey: string, standalone: boolean): string {
  return (standalone ? 'factory.startTab.' : 'factory.startBox.') + storeKey;
}

/** What an opening puts in the Start tab's box: its text and project, and
 *  either a Library page as the grant or a Draft to-do to start in place. */
interface StartTabSeed {
  projectId: string;
  text: string;
  updatePageId?: string;
  workItemId?: string;
  todoTitle?: string;
  noteBaseVersion?: number;
}

/** What "Update it with an agent" puts in the Start box: the page's address as
 *  the text, the page's project, and the page itself as the grant. */
export interface PageUpdateSeed extends StartTabSeed {
  updatePageId: string;
}

/** What a to-do's Start puts in the Start box: the to-do's note as the text,
 *  or its title when it has no note page, its project, the to-do itself and
 *  its title, and the note version the text was read from. */
export interface TodoStartSeed extends StartTabSeed {
  workItemId: string;
  todoTitle: string;
}

/** How "Update it with an agent" or a to-do's Start opened the Start tab's
 *  box. `unsaved` holds the draft the seed made when the session's storage
 *  refused it: the box mounted for this opening opens on that draft instead
 *  of the storage's. */
export interface PageUpdateOpening {
  seed: StartTabSeed;
  unsaved: StartDraft | null;
  /** Counts the window's openings, so each one mounts a new form, even in a
   *  Start tab already on the page's project. */
  number: number;
}

/* Each opening applies once, to the form mounted for it: a later mount of the
   Start box reads the stored form and leaves focus where it is. */
const shownOpenings = new WeakSet<PageUpdateOpening>();
const takenFocusRequests = new WeakSet<StartFocusRequest>();
let openings = 0;

function seededDraft(seed: StartTabSeed): StartDraft {
  const draft = { ...freshDraft(seed.projectId), text: seed.text, updatePageId: seed.updatePageId };
  return seed.workItemId === undefined ? draft : {
    ...draft, workItemId: seed.workItemId, todoTitle: seed.todoTitle, noteBaseVersion: seed.noteBaseVersion, seedText: seed.text,
  };
}

/** The draft without the to-do it would start. */
function withoutTodo(draft: StartDraft): StartDraft {
  return { ...draft, workItemId: undefined, todoTitle: undefined, noteBaseVersion: undefined, seedText: undefined };
}

/** The draft on another project. The user's own picks stay, since every
 *  harness this shell runs starts in every project, and the new project's
 *  opening fills the rest. A picked model keeps the harness whose menu it
 *  came from. */
function onProject(draft: StartDraft, projectId: string | null): StartDraft {
  return withoutTodo({ ...draft, projectId, pick: draft.ownPicks ? draft.pick : DEFAULT_START_PICK, manualOpening: undefined,
    selectedHarness: draft.selectedHarness ?? (draft.ownPicks?.model ? draft.pick.harness ?? 'claude_code' : undefined),
    updatePageId: undefined, imageLinks: undefined });
}

/** Whether the draft holds nothing the user wrote or sent, so it can follow
 *  the project the user picks elsewhere in Factory. */
function blankDraft(draft: StartDraft): boolean {
  return !draft.text.trim() && !draft.request && !draft.receipt && draft.workItemId === undefined;
}

/** The saved draft, moved to Factory's project (factoryProject) when it is
 *  blank and Cowork can run that project. */
function followingDraft(draft: StartDraft, picked: string | null, projects: readonly { id: string }[]): StartDraft {
  const runs = picked !== null && (projects.length === 0 || projects.some(row => row.id === picked));
  return runs && picked !== draft.projectId && blankDraft(draft) ? onProject(draft, picked) : draft;
}

/** A page grant lasts only while the text still holds the page's address,
 *  and a to-do only while the text holds anything. */
function keptBindings(draft: StartDraft): StartDraft {
  const kept = { ...draft, updatePageId: keptUpdatePage(draft.text, draft.updatePageId) };
  return kept.workItemId !== undefined && !kept.text.trim() ? withoutTodo(kept) : kept;
}

/** Saves the draft for the next Start box of its store, or forgets an empty
 *  one. False when the session's storage refused. */
function storeDraft(key: string, draft: StartDraft): boolean {
  try {
    if (!draft.text && !draft.kind && !draft.request && !draft.selectedHarness && !draft.mode) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify(draft));
    return true;
  } catch {
    return false;
  }
}

/**
 * Puts the seed in the store's Start tab draft for the Start tab that mounts
 * next, and answers how that tab's box opens. For a page's grant, unsent text
 * stays after the seed's text, and so do its picks when it is on the seed's
 * project. A to-do's Start opens on its own text alone, since the Start saves
 * that text as the to-do's note: only a draft of the same to-do whose text
 * the user edited stays as it is, with the note version it was read from, and
 * any other draft gives way. Each seed replaces the page grant and the to-do
 * the draft held. A draft that holds a request, or a receipt whose first
 * agent holds no setup, is replaced: a work item its request created stays in
 * the Inbox. A draft whose first agent holds a setup stays as it is, as Start
 * another keeps it, and the answer is null. Nothing is sent: the user still
 * clicks Start.
 */
async function seedStartTab(storeKey: string, seed: StartTabSeed): Promise<PageUpdateOpening | null> {
  const key = draftStorageKey(storeKey, true);
  const saved = readDraft(key, seed.projectId);
  if (saved.receipt) {
    // Desktop main knows whether it still owns a prepared setup.
    try {
      if (await factoryLaunch.heldSetup(saved.receipt.proposal_ask_id)) return null;
    } catch {
      return null;
    }
  }
  const unsent = !saved.request && !saved.receipt && saved.text.trim() ? saved : null;
  let draft: StartDraft;
  if (!seed.updatePageId && seed.workItemId === undefined) {
    draft = seededDraft(seed);
  } else if (seed.workItemId !== undefined) {
    const edited = unsent && unsent.workItemId === seed.workItemId && unsent.text !== unsent.seedText ? unsent : null;
    draft = edited ? { ...edited, todoTitle: seed.todoTitle } : seededDraft(seed);
  } else {
    const typed = unsent && unsent.workItemId === undefined ? unsent : null;
    const text = typed && !typed.text.includes(seed.text) ? seed.text + '\n\n' + typed.text : typed?.text ?? seed.text;
    const kept = typed && typed.projectId === seed.projectId ? typed : seededDraft(seed);
    draft = { ...kept, text, updatePageId: seed.updatePageId };
  }
  draft = keptBindings(draft);
  return { seed, unsaved: storeDraft(key, draft) ? null : draft, number: ++openings };
}

/** "Update it with an agent": the page's address, project and grant. */
export function seedPageUpdateDraft(storeKey: string, seed: PageUpdateSeed): Promise<PageUpdateOpening | null> {
  return seedStartTab(storeKey, seed);
}

/** Seed a new Start draft with the sentence the recipient returned. */
export async function seedTrayDraft(storeKey: string, projectId: string, text: string, confirmReplace: () => Promise<boolean>,
  current: () => boolean): Promise<PageUpdateOpening | null | false> {
  const key = draftStorageKey(storeKey, true);
  const saved = readDraft(key, projectId);
  if (!saved.request && !saved.receipt && (saved.text || saved.kind || saved.selectedHarness || saved.mode)) {
    if (!await confirmReplace() || !current() || JSON.stringify(readDraft(key, projectId)) !== JSON.stringify(saved)) return false;
  }
  return seedStartTab(storeKey, { projectId, text });
}

/** A to-do's Start: its note, its project, and the to-do. */
export function seedTodoDraft(storeKey: string, seed: TodoStartSeed): Promise<PageUpdateOpening | null> {
  return seedStartTab(storeKey, seed);
}

/* The mounted Start boxes, each told when a to-do it may start is removed. */
const removedTodoListeners = new Set<(workItemId: string) => void>();

/** Clears the store's Start tab draft that would start the to-do
 *  `workItemId`, after Undo removed that to-do, in the storage and in each
 *  mounted box. A draft whose request was already sent stays as it is. */
export function forgetTodoDraft(storeKey: string, workItemId: string): void {
  const key = draftStorageKey(storeKey, true);
  const saved = readDraft(key, null);
  if (saved.workItemId === workItemId && !saved.request && !saved.receipt) storeDraft(key, freshDraft(saved.projectId));
  for (const listener of removedTodoListeners) listener(workItemId);
}

/** The draft the storage refused, or the saved draft, or a fresh draft. */
function readDraft(key: string, projectId: string | null, unsaved: StartDraft | null = null): StartDraft {
  let stored: unknown = null;
  try {
    stored = JSON.parse(sessionStorage.getItem(key) || 'null');
  } catch { /* Storage is optional in a restricted renderer. */ }
  return (unsaved && checkedDraft(unsaved)) ?? checkedDraft(stored) ?? freshDraft(projectId);
}

/** The draft `value` holds, with what no longer holds dropped, or null when
 *  it holds none. */
function checkedDraft(value: unknown): StartDraft | null {
  try {
    const draft = value as StartDraft | null;
    if (draft && (typeof draft.projectId === 'string' || draft.projectId === null) && typeof draft.text === 'string'
      && (draft.kind === null || WORK_KINDS.includes(draft.kind)) && validPick(draft.pick)) {
      const updatePageId = keptUpdatePage(draft.text, draft.updatePageId);
      const workItemId = typeof draft.workItemId === 'string' && draft.workItemId && draft.text.trim() ? draft.workItemId : undefined;
      const noteBaseVersion = workItemId !== undefined && Number.isSafeInteger(draft.noteBaseVersion) && draft.noteBaseVersion! >= 1
        ? draft.noteBaseVersion : undefined;
      const request = draft.request;
      const validRequest = request && typeof request.request_id === 'string' && request.request_id.length > 0 && request.project_id === draft.projectId
        && request.text === draft.text && request.work_kind === draft.kind && validPick(request.pick)
        && (request.mode === undefined || isOneOf(WORK_ITEM_MODES, request.mode))
        && request.update_page_id === updatePageId && request.work_item_id === workItemId && request.note_base_version === noteBaseVersion;
      const receipt = draft.receipt;
      // Before opening snapshots existed, manual edits started from the
      // selected harness default, even when they match today's kind row.
      let manualOpening = validStartPrefill(draft.manualOpening) ? draft.manualOpening : undefined;
      const legacyHarness = draft.pick.harness ?? 'claude_code';
      if (!validRequest && !manualOpening && !draft.ownPicks && !samePick(draft.pick, { ...DEFAULT_START_PICK, harness: legacyHarness })) {
        manualOpening = {
          prefill_source: 'harness_default',
          prefill: { ...DEFAULT_START_PICK, harness: legacyHarness, launch_mode: legacyHarness === 'claude_code' ? 'own_login' : null, mode: 'manual' },
        };
      }
      return {
        ...draft,
        updatePageId,
        workItemId,
        todoTitle: workItemId !== undefined ? (typeof draft.todoTitle === 'string' ? draft.todoTitle : '') : undefined,
        noteBaseVersion,
        seedText: workItemId !== undefined && typeof draft.seedText === 'string' ? draft.seedText : undefined,
        manualOpening,
        selectedClaudeMode: draft.selectedClaudeMode === 'mindshub' || draft.selectedClaudeMode === 'own_login' ? draft.selectedClaudeMode : undefined,
        /* A draft that names its own picks says itself whether the user picked the harness. An older one
           holds the user's harness only where it isn't the one a fresh draft opens on. */
        selectedHarness: isOneOf(START_HARNESSES, draft.selectedHarness) ? draft.selectedHarness
          : draft.ownPicks || draft.pick.harness === freshDraft(null).pick.harness ? undefined : draft.pick.harness,
        mode: isOneOf(WORK_ITEM_MODES, draft.mode) ? draft.mode : undefined,
        request: validRequest ? request : null,
        editedOpening: Number.isSafeInteger(draft.editedOpening) && draft.editedOpening! > 0 ? draft.editedOpening : undefined,
        kindPicked: draft.kindPicked === true || undefined,
        prepareTyped: draft.prepareTyped === true || undefined,
        ownPicks: draft.ownPicks && typeof draft.ownPicks === 'object'
          ? { ...(draft.ownPicks.model === true && { model: true }), ...(draft.ownPicks.effort === true && { effort: true }) } : undefined,
        imageLinks: Array.isArray(draft.imageLinks) && draft.imageLinks.length > 0
          && draft.imageLinks.every(link => typeof link === 'string' && link !== '') ? draft.imageLinks : undefined,
        receipt: validRequest && receipt && typeof receipt.id === 'string' && receipt.id.length > 0
          && typeof receipt.proposal_ask_id === 'string' && receipt.proposal_ask_id.length > 0 ? receipt : null,
      };
    }
  } catch { /* A saved draft can hold any JSON. */ }
  return null;
}

export interface FactoryStartBoxProps extends StartCatalog {
  projects: readonly ProjectChoice[];
  initialProjectId?: string | null;
  storeKey: string;
  /** A standalone Start tab and the Welcome composer can both stay mounted. */
  standalone?: boolean;
  onOpenSkills?: () => void;
  onOpenConnectors?: () => void;
  onOpenProjectConnections?: (project: ProjectChoice) => void;
  /** The accounts in Connect Apps and Data, or null until they are read. The Linear notice checks a ticket's project against them. */
  connectors?: ConnectorConnection[] | null;
  /** Opens the project's coordinator panel, from the line that says its coordinator didn't start. */
  onOpenCoordinator?: (projectId: string) => void;
  /** Opens a work item's page, from the line that says the to-do this box
   *  would start already started or closed. */
  onOpenItem?: (workItemId: string) => void;
  onStarted?: (workItemId: string, agent: FactoryAgentInfo) => void;
  /** Inside a page that gives its own heading and column, as Factory's Welcome tab does. */
  embedded?: boolean;
  /** Set on the Start tab "Update it with an agent" opened: its box opens with
   *  the caret in the text, after the page's address. */
  pageUpdate?: PageUpdateOpening | null;
  /** A new object each time Start work (⌘N) opens or focuses this tab: the box
   *  takes it once and moves the caret into its text. */
  focusRequest?: StartFocusRequest | null;
  /** False until the window's first read of the projects answers. The
   *  sample's offers wait for it, so Try it never shows for a project list
   *  that hasn't loaded. */
  projectsLoaded?: boolean;
}

export type StartFocusRequest = object;

/* The kind menu's value for no kind: Plan picks one as it hands off. */
const NO_KIND = 'no-kind';

/* The session of the project's coordinator as the sidecar has it now, as
   after Start started one, or null when it has none, it takes no typed line,
   as after the user stopped it, or the read fails. */
async function coordinatorSession(projectId: string, watchLevel: (sessionId: string | undefined) => string | null,
  signal: AbortSignal): Promise<string | null> {
  try {
    const { coordinator } = await readCoordinator(projectId, signal);
    return coordinatorTakesLine({ step: null, coordinator }, watchLevel(coordinator?.session_id)) ? coordinator?.session_id ?? null : null;
  } catch {
    return null;
  }
}

export function FactoryStartBox(props: FactoryStartBoxProps) {
  return <StartDraftForm key={`${props.storeKey}:${props.pageUpdate?.number ?? 0}`} {...props} />;
}

type AddToast = ReturnType<typeof useToastManager>['add'];

/* Hands the app's toast manager to a Start the coordinator prepares: the box
   leaves as the work item opens, and the prepare line's answer comes after.
   It mounts once Start's tooltip says the coordinator prepares the work, so
   a Start box rendered without the app's ToastProvider needs one only then. */
function ToastHandle({ handleRef }: { handleRef: RefObject<AddToast | null> }) {
  const { add } = useToastManager();
  useLayoutEffect(() => { handleRef.current = add; }, [add, handleRef]);
  return null;
}

interface CoordinatorMissed {
  readonly id: string;
  readonly label: string;
}

/* Closes each project's coordinator toast that still shows. A project shows
   one at a time, whichever Start box raised it. */
const missedToasts = new Map<string, () => void>();

/* Says in a toast that the project's coordinator didn't start, since a Start
   whose Start work launches moves to Start work's page, away from the line
   under the box. The toast stays until the user closes it or opens the panel,
   and a later failure in the project takes its place.
   It mounts only while a failure waits, so a Start box rendered without the
   app's ToastProvider needs one only when the coordinator fails. */
function CoordinatorMissedToast({ missed, onOpenCoordinator }: {
  missed: CoordinatorMissed;
  onOpenCoordinator?: (projectId: string) => void;
}) {
  const { t } = useTranslation('factory');
  const { add, close } = useToastManager();
  /* The app passes a new opener on each render, and the toast reads the
     latest one. The toast shows once per failure. */
  const open = useRef(onOpenCoordinator);
  useLayoutEffect(() => { open.current = onOpenCoordinator; }, [onOpenCoordinator]);
  const canOpen = onOpenCoordinator !== undefined;
  /* The failure this toast already showed: a change of opener, translator or
     toast manager, as when the view moves to Start work's page, adds none. */
  const shown = useRef<CoordinatorMissed | null>(null);
  useEffect(() => {
    if (shown.current === missed) return;
    shown.current = missed;
    missedToasts.get(missed.id)?.();
    const id = add({
      type: 'warning', timeout: 0, title: t('startBox.coordinator.missed', { project: missed.label }),
      ...(canOpen ? { actionProps: { children: t('startBox.coordinator.openPage'), onClick: () => {
        close(id);
        open.current?.(missed.id);
      } } } : {}),
    });
    missedToasts.set(missed.id, () => close(id));
  }, [missed, canOpen, add, close, t]);
  return null;
}

function StartDraftForm({
  projects, initialProjectId = null, storeKey, models, modelMeta, onStarted, onOpenSkills, onOpenCoordinator, onOpenItem, embedded = false,
  onOpenConnectors, onOpenProjectConnections, connectors = null,
  standalone = false, pageUpdate = null, focusRequest = null, projectsLoaded = true,
}: FactoryStartBoxProps) {
  const { t } = useTranslation('factory');
  const { t: writer } = useTranslation('factoryLibrary');
  const storageKey = draftStorageKey(storeKey, standalone);
  const [draft, setDraft] = useState(() => followingDraft(readDraft(
    storageKey, initialProjectId, pageUpdate && !shownOpenings.has(pageUpdate) ? pageUpdate.unsaved : null,
  ), readFactoryProject(storeKey), projects));
  const current = useRef(draft);
  const interaction = useRef(0);
  useLayoutEffect(() => () => { interaction.current++; }, []);
  const description = useRef<HTMLTextAreaElement>(null);
  const offReasonId = useId();
  /* Images the user pastes or drops into the text go to the box's project,
     and their links into the text. */
  const images = useStartImages({
    field: description,
    target: () => {
      const latest = current.current;
      const projectId = latest.projectId ?? initialProjectId;
      return { projectId: projects.some(row => row.id === projectId) ? projectId : null, text: latest.text, sent: latest.request !== null };
    },
    onReplace: (text, replacesText) => edit({ text }, replacesText),
    onLink: (text, link) => {
      const latest = current.current;
      save({ ...latest, text, imageLinks: [...(latest.imageLinks ?? []), link] });
    },
  });
  const [confirmProject, projectConfirmation] = useConfirm();
  /* Signed out, no work can start until the user signs in, which the line under the box offers. */
  const signedOut = useFactorySignedOut();
  const answering = useFactoryServiceAnswering();
  /* After the menu opens Start work, focus the text after the page's address. */
  useLayoutEffect(() => {
    const text = description.current;
    if (!pageUpdate || !text || shownOpenings.has(pageUpdate)) return;
    shownOpenings.add(pageUpdate);
    const address = text.value.indexOf(pageUpdate.seed.text);
    const caret = address < 0 ? text.value.length : address + pageUpdate.seed.text.length;
    text.focus();
    text.setSelectionRange(caret, caret);
  }, [pageUpdate]);
  useLayoutEffect(() => {
    const text = description.current;
    if (!focusRequest || !text || takenFocusRequests.has(focusRequest)) return;
    takenFocusRequests.add(focusRequest);
    text.focus();
  }, [focusRequest]);
  /* Set when the sample's offers changed the draft. The button the user
     clicked turns off or leaves, so focus moves to the end of the text, in
     the field a fill draws anew. */
  const focusTextAfterSample = useRef(false);
  useLayoutEffect(() => {
    if (!focusTextAfterSample.current) return;
    focusTextAfterSample.current = false;
    const text = description.current;
    text?.focus();
    text?.setSelectionRange(text.value.length, text.value.length);
  }, [draft]);
  const [generation, setGeneration] = useState(0);
  const [ambiguousRequest, setAmbiguousRequest] = useState<string | null>(draft.request && !draft.receipt ? draft.request.request_id : null);
  const [finishedReceipt, setFinishedReceipt] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const recovery = useFirstStart(draft.receipt?.id ?? null, refresh);
  const opening = recovery?.record?.ask_id === draft.receipt?.proposal_ask_id ? recovery?.record : null;
  /* The to-do this box would start, as the Inbox snapshot has it, and the
     project's coordinator's suggestion for it. The box opens on the
     suggested kind until the user picks from the kind menu, and a
     suggestion that arrives while the box is open fills only the picks the
     user hasn't changed. Once Start sends its request, the request holds
     what the box showed. */
  const snapshot = useInboxSnapshot();
  const addToast = useRef<AddToast | null>(null);
  const [preparing, setPreparing] = useState(false);
  const todo = draft.workItemId !== undefined ? snapshot?.work_items.find(item => item.id === draft.workItemId) : undefined;
  const suggestion = draft.request ? null : todo?.suggestion ?? null;
  const suggestedKind = suggestion?.work_kind && draft.kind === null && !draft.kindPicked ? suggestion.work_kind : null;
  const draftKind = draft.kind ?? suggestedKind;
  const shownKind = opening ? opening.work_kind : draftKind;
  const flow = shownKind ? flowFor(shownKind) : [];
  const firstAgent = flow[0] ?? 'start_work';
  /* Only Start work's card waits while the coordinator prepares the work
     item: PR review's first agent and Fix my PR's Review start on the box's
     click, as the sidecar records their go whatever the box sends. */
  const startsStartWork = firstAgent === 'start_work';
  /* Fix my PR's first agent, Review, takes the PR's branch at its launch
     (makesBranch). The work item exists only once the click's create
     answers, so the box checks the branch only after the branch route
     refused a launch: the branch line then says why, and keeps Start off
     until a check finds the checkout changed. */
  const [branchRefused, setBranchRefused] = useState(false);
  /* A Fix my PR the sidecar refused for its PR, with the draft it refused:
     the line shows, and Start stays off, until the text, kind or Project changes. */
  const [prRefusal, setPrRefusal] = useState<{ message: string; text: string; kind: WorkKind | null; projectId: string } | null>(null);
  /* The to-do the sidecar refused to start because it already started or
     closed. Start stays off while the draft still names it, so a second
     click can't make a new work item beside it; × on the to-do drops it. */
  const [refusedTodo, setRefusedTodo] = useState<string | null>(null);
  /* Whether the user selected the whole text, so the next edit replaces it. */
  const wholeTextSelected = useRef(false);
  const branch = useBranchLine(draft.receipt?.id, firstAgent, shownKind, branchRefused);
  const editedCurrentOpening = opening?.state === 'open' && draft.editedOpening === opening.opened_seq;
  const project = projects.find(row => row.id === (draft.projectId ?? initialProjectId)) ?? null;
  const hasDependencies = useSkillDependenciesSupported();
  const skillLayers = useSkillLayers({ projectId: project?.id ?? null, enabled: project !== null && !hasDependencies });
  const projectLabel = project ? project.display_name || project.name : '';
  const coordinator = useCoordinatorOnStart(project?.id ?? null);
  /* The project whose coordinator the last Start couldn't start or resume. */
  const [coordinatorMissed, setCoordinatorMissed] = useState<CoordinatorMissed | null>(null);
  const claude = factoryLaunch.supportsHostedClaude();
  const engine = factoryLaunch.supportsEngine?.() === true;
  /* Claude Code and the user's own Codex both run in terminal tabs. */
  const available = (harness: StartHarness | undefined) => isServiceHarness(harness) ? engine : claude;
  /* The harness the opening is read for: the user's pick, else the
     sidecar's choice where this shell runs every path, else the one kind of
     path it runs. */
  const selected = draft.selectedHarness && available(draft.selectedHarness) ? draft.selectedHarness : undefined;
  const harness = selected ?? (engine ? undefined : 'claude_code');
  const manualOpening = draft.manualOpening && available(draft.manualOpening.prefill.harness) ? draft.manualOpening : null;
  /* The read runs after an edit of the picks too: for the mode the
     project's next work item starts in, as the edited picks stay and the
     Mode pill follows a kind picked after them, and for a suggestion, which
     lays its picks over the kind's row. It runs again after a Mode pick in
     any Start box of the project (noteModePick). Signed out, the read would
     be refused for the reason the sign-in line gives, so it waits for the
     sign-in. */
  const resolution = useStartPrefill((claude || engine) && !draft.request && !signedOut ? project?.id ?? null : null, draftKind, harness,
    { serviceOnly: engine && !claude, followsModePicks: true });
  const draftOpening = suggestion ? resolution.opening : manualOpening ?? resolution.opening;
  /* The work item a sent request made, as the Inbox's snapshot holds it. */
  const sentItem = useInboxEntries().find(entry => draft.receipt && entry.item.id === draft.receipt.id)?.item;
  /* The mode the Mode pill shows. A sent request's Draft shows its work
     item's own mode from the snapshot, so a switch on the work item's page
     shows here too. Until the snapshot holds the item, it shows the mode of
     the opening its page reopened on a kind change, which keeps the Draft's
     mode (reopen_for_kind in cowork-server's cowork/factory/first_start.py),
     else the mode its request sent, else the mode in its opening. Before
     Start, the user's pick, else the mode the read answers: the project's
     last pick, else the kind's mode, else the mode for new work items. */
  const sentMode = draft.request && (sentItem?.mode ?? (opening?.opening && opening.work_kind !== draft.request.work_kind
    ? opening.opening.prefill.mode : draft.request.mode ?? draft.request.opening?.prefill.mode));
  const shownMode: WorkItemMode = sentMode ?? draft.mode ?? (resolution.opening ?? draftOpening)?.prefill.mode ?? 'manual';
  /* Edited picks keep the opening they were made on, whose mode can be
     another kind's or one from before a Mode pick, so with no pick of the
     user's the pill knows its mode only from the read, and Start waits for
     it. */
  const modeUnread = !draft.request && draft.mode === undefined && manualOpening !== null && !resolution.opening;
  /* A recommended opening shows as this box's menus offer it. The request
     still sends the opening as the sidecar answered it. */
  const rowPick = useOpeningPick(draftOpening ? openingPick(draftOpening, draft.selectedClaudeMode) : null,
    draftOpening?.prefill_source, { models, modelMeta });
  /* A recommended model the menus don't offer shows as the harness's own
     default, and the picks' source says so. */
  const draftSource = draftOpening?.prefill_source === 'recommended' && rowPick?.model !== draftOpening.prefill.model
    ? 'harness_default' : draftOpening?.prefill_source;
  const shownSource = opening ? opening.opening?.prefill_source
    : draft.request ? draft.request.opening?.prefill_source : draftSource;
  /* A request waiting for its receipt replays its own pick, and an unedited
     opening shows the sidecar's record. Any other pick is the one a Start box
     start sends. */
  const initialHarness = harness ?? (!claude && engine ? 'codex_engine' : 'claude_code');
  const levelsFor = (pick: FactoryStartPick) => startEffortLevels(pick, modelMeta);
  /* A harness's opening with the user's own picks for that harness over it,
     and the suggestion over the rest. */
  const layered = (row: FactoryStartPick) => startBoxPick(layeredPick(row, suggestion, heldPicks(row, draft.ownPicks, draft.pick), draft.pick, levelsFor));
  let shownPick: FactoryStartPick = layered({ ...DEFAULT_START_PICK, ...(initialHarness !== 'claude_code' && { harness: initialHarness }),
    ...(harness === 'claude_code' && draft.selectedClaudeMode === 'mindshub' && { launch_mode: 'mindshub' }) });
  if (draft.request && !draft.receipt) shownPick = draft.request.pick;
  else if (opening && !editedCurrentOpening) shownPick = opening.pick;
  else if (suggestion && rowPick) shownPick = layered(rowPick);
  else if (draft.request || manualOpening) shownPick = startBoxPick(draft.pick);
  else if (rowPick) shownPick = layered(rowPick);
  /* Which of the shown picks the user made, for a Start the coordinator
     prepares. A picked model names its harness, whose menu it came from. */
  const held = shownOwnPicks(shownPick, draft.ownPicks, draft.pick, levelsFor);
  const ownPicks: StartOwnPicks = { harness: selected !== undefined || held?.model === true, model: held?.model === true, effort: held?.effort === true };
  /* The "Suggested" tags: on the kind the box opened on for the
     suggestion, and on each pick that still holds the suggestion. Their
     tooltip names who suggested them. */
  const suggestionTip = t('startBox.coordinator.suggests', { project: projectLabel });
  const coordinatorTags: CoordinatorTags | undefined = suggestion && rowPick
    ? { ...suggestionHolds(shownPick, rowPick, suggestion, levelsFor), tip: suggestionTip } : undefined;
  const kindTagged = suggestedKind !== null && shownKind === suggestedKind;
  /* The coordinator's row's watch level in the Inbox snapshot, which says
     whether a Codex tab takes typed text. */
  const watchLevelOf = (sessionId: string | undefined) => (sessionId && snapshot?.sessions.find(row => row.session_id === sessionId)?.watch_level) || null;
  function save(changed: StartDraft) {
    const next = keptBindings(changed);
    /* An image still on its way belongs to the draft as it was: a change of
       project or a sent request drops it. */
    if (next.projectId !== current.current.projectId || (next.request && !current.current.request)) images.dropUploads();
    current.current = next;
    setDraft(next);
    // When the storage refuses, the in-memory draft still handles repeated clicks.
    storeDraft(storageKey, next);
  }
  function resetDraft(projectId: string | null) {
    setBranchRefused(false);
    images.dropUploads();
    save(freshDraft(projectId));
    setGeneration(value => value + 1);
  }
  async function startAnother() {
    const before = current.current;
    const attempt = ++interaction.current;
    if (before.receipt) {
      // A different view might have resumed the opening since the last read.
      // Desktop main knows whether it still owns a prepared setup.
      try {
        if (await factoryLaunch.heldSetup(before.receipt.proposal_ask_id)) {
          if (attempt === interaction.current) setRefresh(value => value + 1);
          return;
        }
      } catch {
        if (attempt === interaction.current) setRefresh(value => value + 1);
        return;
      }
    }
    if (attempt === interaction.current && current.current === before) {
      setCoordinatorMissed(null);
      resetDraft(before.projectId);
    }
  }

  /* Undo of a Capture removed the to-do this box would start, so the box
     clears that draft, as the storage's copy is cleared. */
  useEffect(() => {
    const forget = (workItemId: string) => {
      const before = current.current;
      if (before.workItemId !== workItemId || before.request || before.receipt) return;
      images.dropUploads();
      save(freshDraft(before.projectId));
      setGeneration(value => value + 1);
    };
    removedTodoListeners.add(forget);
    return () => { removedTodoListeners.delete(forget); };
  });

  /* A project the user picks in the other Start box or on the coordinator's
     page moves this box too, while it holds nothing the user wrote or sent. */
  useEffect(() => onFactoryProjectPicked(storeKey, projectId => {
    const before = current.current;
    const next = followingDraft(before, projectId, projects);
    if (next !== before) save(next);
  }));

  /* `replacesText` says the edit replaced the whole text, as typing or
     pasting over a selection of all of it does, which drops the to-do. */
  function edit(changes: Partial<Pick<StartDraft, 'text' | 'kind' | 'projectId' | 'pick'>>, replacesText = false) {
    const before = current.current;
    if (!before.request) {
      if (changes.text !== undefined && changes.text !== before.text) images.edited(before.text, changes.text);
      const projectChanged = changes.projectId !== undefined && changes.projectId !== before.projectId;
      const kindChanged = changes.kind !== undefined && changes.kind !== before.kind;
      if (projectChanged) {
        save(onProject({ ...before, ...changes }, changes.projectId ?? null));
        /* A project the user picks in the chip becomes Factory's project,
           which the other Start box, the Coordinator row and the Library open
           on. A starter example's move to the sample project is no pick. */
        if (changes.projectId) pickFactoryProject(storeKey, changes.projectId);
      } else if (kindChanged && !(before.kind === null && before.manualOpening)) {
        const replacingContext = before.kind !== null;
        save({ ...before, ...changes, pick: DEFAULT_START_PICK, manualOpening: undefined, ownPicks: undefined, kindPicked: true,
          selectedHarness: replacingContext ? undefined : before.selectedHarness,
          selectedClaudeMode: replacingContext ? undefined : before.selectedClaudeMode });
      } else if (changes.pick && ((changes.pick.harness ?? 'claude_code') !== (shownPick.harness ?? 'claude_code')
        || (changes.pick.launch_mode ?? 'own_login') !== (shownPick.launch_mode ?? 'own_login'))) {
        const selectedHarness = changes.pick.harness ?? 'claude_code';
        const sameHarnessOpening = selectedHarness === (shownPick.harness ?? 'claude_code') ? draftOpening : null;
        /* A switch of sign-in keeps the harness and the picks, so the model
           and the effort the user picked stay over a suggestion. Another
           harness reads its own opening. Picks the user changed, the model or
           the effort, keep the model where the new harness offers it too,
           and that model's effort. Picks the user didn't change are the old
           harness's opening, such as its recommended one, so they stay
           behind. */
        const keptPicks = ownPicks.model || ownPicks.effort ? switchedPicks(changes.pick) : undefined;
        if (available(selectedHarness)) save({ ...before, pick: sameHarnessOpening || keptPicks ? changes.pick : DEFAULT_START_PICK,
          manualOpening: sameHarnessOpening ?? undefined, selectedHarness, ownPicks: sameHarnessOpening ? before.ownPicks : keptPicks,
          selectedClaudeMode: selectedHarness === 'claude_code' ? changes.pick.launch_mode ?? 'own_login' : undefined });
      } else if (changes.pick && draftOpening) {
        save({ ...before, ...changes, projectId: project?.id ?? before.projectId, manualOpening: draftOpening,
          ownPicks: changedPicks(shownPick, changes.pick, before.ownPicks) });
      } else {
        save({ ...(replacesText ? withoutTodo(before) : before), ...changes,
          ...(changes.kind !== undefined && { kindPicked: true }) });
      }
    } else if (changes.pick && opening?.state === 'open') {
      save({ ...before, pick: changes.pick, editedOpening: opening.opened_seq });
    }
  }

  /* A pick in the project chip. While the text links images this box stored
     in the current project, a dialog asks first: confirming removes those
     links and changes the project, and cancelling keeps it. */
  async function pickProject(projectId: string | null) {
    const before = current.current;
    const linked = linkedImages(before.text, before.imageLinks);
    if (before.request || projectId === before.projectId || linked.length === 0) {
      edit({ projectId });
      return;
    }
    const words = imageWords().projectChange;
    const from = projects.find(row => row.id === (before.projectId ?? initialProjectId));
    const confirmed = await confirmProject({
      title: words.title, message: words.body(linked.length, from ? from.display_name || from.name : ''),
      confirmLabel: words.confirm, cancelLabel: words.cancel, destructive: true,
    });
    /* An upload that returned while the dialog showed wrote its link, which
       goes too. A box that changed project or sent meanwhile stays as it is. */
    const latest = current.current;
    if (!confirmed || latest.request || latest.projectId !== before.projectId) return;
    edit({ projectId, text: withoutImageLinks(latest.text, latest.imageLinks ?? []) });
  }

  /* × on the to-do: the draft starts a new work item from its text. */
  function dropTodo() {
    const before = current.current;
    if (!before.request) save(withoutTodo(before));
  }

  /* Try it and the starter examples set the sample up before they change
     the box. Each takes the draft at its click,
     and changes the box only while the draft is still that one and no start
     is under way, so an edit or a project switch made meanwhile stays.
     Start stays the user's click. */
  function afterSampleSetUp(change: (before: StartDraft, projectId: string) => void): AfterSampleSetUp {
    const before = current.current;
    return projectId => {
      if (current.current !== before || before.request) return false;
      change(before, projectId);
      focusTextAfterSample.current = true;
      return true;
    };
  }
  /* An example replaces the draft with its text and kind on the sample
     project. The user's mode stays, as through any change of kind or project,
     and so do a picked harness and sign-in, which a change from another kind
     drops, as in `edit`. */
  const fillExample = (example: StarterExample) => afterSampleSetUp((before, projectId) => {
    interaction.current++;
    images.dropUploads();
    const replacingContext = before.kind !== null && before.kind !== example.kind;
    save({ ...freshDraft(projectId), text: t(example.task), kind: example.kind, mode: before.mode,
      selectedHarness: replacingContext ? undefined : before.selectedHarness,
      selectedClaudeMode: replacingContext ? undefined : before.selectedClaudeMode });
    setGeneration(value => value + 1);
  });

  function started(agent: FactoryAgentInfo) {
    const intent = current.current;
    if (!intent.receipt || intent.receipt.id !== agent.workItemId) return;
    resetDraft(intent.projectId);
    onStarted?.(intent.receipt.id, agent);
  }

  /* The coordinator prepares the work item: Start work's card waits on its
     page, and the box opens a new draft. */
  function openPrepared(workItemId: string) {
    const intent = current.current;
    if (!intent.receipt || intent.receipt.id !== workItemId) return;
    resetDraft(intent.projectId);
    onOpenItem?.(workItemId);
  }

  async function start(pick: FactoryStartPick, memory_level: MemoryLevel | null, signal: AbortSignal, action: SetupAction | undefined, shownChecks: ShownChecks,
    codexCheckouts?: readonly CodexCheckout[]) {
    interaction.current++;
    setBranchRefused(false);
    branch.clearRefusal();
    const latest = current.current;
    const projectId = latest.projectId ?? initialProjectId;
    if (!projectId || !latest.text.trim()) throw new StartRequestError(t('startBox.createFailed'));
    if (!latest.request && !draftOpening) throw new StartRequestError(t('startBox.prefillUnavailable'));
    /* A first click brings the coordinator Start's tooltip names, once: a
       retry of the same request leaves it as it is. A step that changed
       since the tooltip drew waits for a click on the new one. */
    const firstClick = !latest.request && !latest.receipt;
    const confirmed: CoordinatorRead | null = firstClick ? await coordinator.confirm(coordinator.read?.step ?? null, signal) : null;
    if (firstClick && confirmed === null) {
      signal.throwIfAborted();
      throw new StartRequestError(t('startBox.coordinator.changed', { project: projectLabel }));
    }
    const coordinatorStep = confirmed?.step ?? null;
    let brought = true;
    if (coordinatorStep) {
      setCoordinatorMissed(null);
      /* The warnings shown are Claude Code's, as the coordinator's, only
         when the Start box starts Claude Code. */
      const seenWarnings = pick.harness === undefined || pick.harness === 'claude_code' ? shownChecks.acknowledgedWarnings : undefined;
      brought = await bringCoordinator(projectId, coordinatorStep, seenWarnings, { models, modelMeta });
      if (!brought) setCoordinatorMissed({ id: projectId, label: projectLabel });
      coordinator.reload();
      signal.throwIfAborted();
    }
    /* The coordinator prepares the new work item when it runs after the
       step and takes typed text, the first agent is Start work, and the box
       doesn't start a to-do it already suggested picks for. Otherwise the
       first agent starts at once. */
    const prepares = confirmed !== null && brought && startsStartWork && suggestion === null
      && coordinatorTakesLine(confirmed, watchLevelOf(confirmed.coordinator?.session_id));
    if (prepares || latest.request?.coordinator_prepares) setPreparing(true);
    const prepareTo = prepares ? confirmed.coordinator?.session_id ?? await coordinatorSession(projectId, watchLevelOf, signal) : null;
    signal.throwIfAborted();
    /* The Mode pill's mode goes as `mode` only when the user picked it.
       Without a pick, the request names the mode the pill shows as
       `shown_mode`, and the sidecar refuses the Start when the work item
       would start in another one (StartModeChanged). */
    let request = latest.request ?? {
      ...startRequestBody({
        projectId, text: latest.text, kind: draftKind, pick, opening: draftOpening, memoryLevel: memory_level,
        updatePageId: latest.updatePageId, workItemId: latest.workItemId, noteBaseVersion: latest.noteBaseVersion,
        coordinatorPrepares: prepareTo !== null, ownPicks: ownPicks.harness || ownPicks.effort ? ownPicks : undefined,
      }),
      ...(latest.mode ? { mode: latest.mode } : { shown_mode: shownMode }),
    };
    /* Whether this click sends again the request an earlier click sent. */
    let replay = latest.request !== null;
    let receipt = latest.receipt;
    if (!receipt) {
      if (!replay) save({ ...latest, projectId, pick, request, kind: request.work_kind });
      const label = project ? project.display_name || project.name : '';
      try {
        try {
          receipt = await createStartWorkItem(request, signal, label);
        } catch (error) {
          /* The project has no coordinator session at all, so none can
             prepare the work item, and the sidecar made nothing. The click
             starts Start work at once, as when the coordinator can't start:
             one new request that records the go takes the refused one's
             place in the draft, so no later click sends the refused body. */
          if (signal.aborted || !(error instanceof NoCoordinatorRefused) || !request.coordinator_prepares) throw error;
          request = withoutPreparing(request);
          replay = false;
          save({ ...latest, projectId, pick: request.pick, request, kind: request.work_kind });
          receipt = await createStartWorkItem(request, signal, label);
        }
      } catch (error) {
        /* Only a definitive refusal releases this submission for editing. A
           lost success reply must replay precisely the same request,
           including its ID. A refusal of the page would refuse every retry
           that names it, so the draft drops that page, and a to-do the
           sidecar no longer finds goes too. A to-do that already started or
           closed stays, with Start off, so the next click can't make a new
           work item beside it. The sidecar checks a shown mode only before
           it makes the work item, so that refusal says the request made
           nothing even on a replay: the draft drops it, the box reads the
           project's mode again, and the next click sends a new request with
           the mode the pill shows then. */
        if (!signal.aborted) {
          if ((!replay || error instanceof StartModeChanged) && error instanceof StartCreateRefused) {
            const refusal = error.refusal;
            const released = { ...latest, request: null };
            save(refusal === 'todo_gone' ? withoutTodo(released)
              : isOneOf(UPDATE_PAGE_REFUSALS, refusal) ? { ...released, updatePageId: undefined } : released);
            if (refusal === 'not_a_draft_todo' && latest.workItemId !== undefined) {
              setRefusedTodo(latest.workItemId);
              return null;
            }
          } else setAmbiguousRequest(request.request_id);
          if (error instanceof StartModeChanged) noteModePick(request.project_id);
          if (error instanceof PrFixRefused) {
            setPrRefusal({ message: error.message, text: request.text, kind: request.work_kind, projectId: request.project_id });
            return null;
          }
        }
        throw error;
      } finally {
        /* The project's next work item starts in a sent pick, so every Start
           box of the project reads its opening again. */
        if (request.mode) noteModePick(request.project_id);
      }
      signal.throwIfAborted();
      save({ ...current.current, receipt });
      /* The user made this work item here, so its create's own events, such
         as its first agent's proposal, never mark it New. A read that fails
         leaves the mark, which the user's next open of the item clears, and
         logs why. */
      markWorkItemRead(receipt.id, receipt.last_seq)
        .catch(error => diagnostic(LOGGER, 'WARNING', 'factory_start_mark_read_failed', error));
      // An ambiguous request can have been accepted and reopened elsewhere.
      // Render that opening before a new click authorizes it, even with identical picks.
      // A request the coordinator prepares records no go, so its card waits either way.
      if (replay && !request.coordinator_prepares) throw new StartRequestError(t('startBox.proposalChanged'));
    }
    const prepared = request.coordinator_prepares === true;
    try {
      const actual = await readFirstStart(receipt.id, signal);
      signal.throwIfAborted();
      if (!actual || actual.ask_id !== receipt.proposal_ask_id || actual.work_kind !== shownKind
        || (opening ? actual.opened_seq !== opening.opened_seq : !actual.original_opening)) {
        throw new StartRequestError(t('startBox.proposalChanged'));
      }
      /* The sidecar opened Start work's card with no go: the coordinator
         gets the prepare line once, the box opens the work item, and the
         user's Start on the card starts Start work. A click that lost this
         read, or a box that opens again on its saved receipt, finishes the
         step on its next click. The box types the line and drops the draft
         in one step, so a saved draft with the receipt and no `prepareTyped`
         never typed it. A draft with `prepareTyped` lost its drop, so the
         box can't know whether the line went: it opens the work item and
         types nothing. A card whose go the work item's page recorded since
         needs no line either. On a first click, an answered ask means the
         sidecar recorded the go, so the first agent starts here. */
      if (prepared && (actual.state === 'open' || replay)) {
        if (actual.state === 'open' && !current.current.prepareTyped) {
          const sessionId = prepareTo ?? await coordinatorSession(projectId, watchLevelOf, signal);
          signal.throwIfAborted();
          save({ ...current.current, prepareTyped: true });
          /* With no line typed, nothing prepares the work item, so the box
             says so as it opens the card, whose Start still works. */
          const unprepared = () => addToast.current?.({ title: t('startBox.coordinator.unprepared', { project: projectLabel }), type: 'warning' });
          if (!sessionId) unprepared();
          else {
            void askCoordinator({ sessionId, box: 'coordinator_prepare', workItemId: receipt.id })
              .then(({ kind }) => { if (kind === 'refused' || kind === 'failed') unprepared(); });
          }
        }
        openPrepared(receipt.id);
        return null;
      }
      if (actual.state === 'open') {
        if (!opening || opening.state !== 'open' || action) throw new StartRequestError(t('startBox.proposalChanged'));
        await postFirstStartAnswer(receipt.id, actual.ask_id, {
          decision: 'start', opened_seq: actual.opened_seq, pick, memory_level,
        }, signal);
      } else if (!samePick(actual.pick, pick) || opening?.state === 'open') {
        // A different view may have answered since this form was drawn. Show
        // its durable selection first and require a new click on those picks.
        throw new StartRequestError(t('startBox.proposalChanged'));
      }
      signal.throwIfAborted();
      /* The box never names the branch: Fix my PR's is the PR's, which the
         work item holds from its create. */
      const takesBranch = makesBranch(actual.flow_agent, actual.work_kind);
      const result = await factoryLaunch.launch(actual.ask_id, action, {
        expectedOpenedSeq: actual.opened_seq, ...shownChecks,
        ...launchHarness(pick, codexCheckouts, receipt.id),
        ...(takesBranch && { branch: { workItemId: receipt.id, flowAgent: actual.flow_agent, workKind: actual.work_kind, name: null } }),
      });
      /* The reopened ask's cards in the Inbox and on the work item show the
         checks its spawn refused, or Anton's refusal. */
      keepSpawnChecks(actual.ask_id, result);
      if (!signal.aborted) {
        if (result.ok) started(result.agent);
        else if (result.refusal.code === 'go_refused' && result.refusal.go === 'go_used') setFinishedReceipt(actual.ask_id);
        else if (result.refusal.code === 'branch_refused') {
          branch.refused(result.refusal.refusal);
          setBranchRefused(true);
        }
      }
      return result;
    } finally {
      if (!signal.aborted) setRefresh(value => value + 1);
    }
  }

  const proposalAskId = draft.receipt?.proposal_ask_id;
  /* Desktop keeps detailed spawn checks for the open ask. Its first-start
     record also carries the metering refusal across window restarts. */
  const spawnChecks = useSpawnChecks(opening?.state === 'open' ? opening.ask_id : null);
  const antonRefusal = useAntonRefusal(opening?.state === 'open' ? opening.ask_id : null, opening?.launch_failure_reason);
  const canStartAnother = !draft.receipt ? draft.request?.request_id === ambiguousRequest
    : recovery && !recovery.failed && !recovery.refreshing && !recovery.held
      && (!recovery.record || opening?.state === 'open' || finishedReceipt === draft.receipt.proposal_ask_id);
  const prRefused = prRefusal && prRefusal.text === draft.text && prRefusal.kind === draft.kind
    && prRefusal.projectId === (draft.projectId ?? initialProjectId) ? prRefusal : null;
  /* Before Start, a line for each of the first agent's skills, the kind's
     and then its own, that isn't the built-in in the picked project. None
     once Start sent its request, on a harness the skills don't reach, or
     until the read answers. */
  const skillLineList = project && !hasDependencies && !draft.request && skillLayers.load.status === 'ready'
    ? skillLines(skillLayers.load.layers, project.id, firstAgent, shownKind, shownPick.harness ?? 'claude_code') : [];
  const todoRefused = refusedTodo !== null && refusedTodo === draft.workItemId ? refusedTodo : null;
  const coordinatorStep = coordinator.read?.step ?? null;
  const coordinatorLine = coordinatorStep && !draft.request
    ? t(coordinatorStep.kind === 'start' ? 'startBox.coordinator.starts' : 'startBox.coordinator.resumes', { project: projectLabel })
    : null;
  /* Whenever the coordinator will prepare the new work item: it takes typed
     text, the first agent is Start work, and the to-do this box starts holds
     no suggestion of its. */
  const prepareLine = coordinator.read && !draft.request && startsStartWork && suggestion === null
    && coordinatorTakesLine(coordinator.read, watchLevelOf(coordinator.read.coordinator?.session_id))
    ? t('startBox.coordinator.prepares', { project: projectLabel }) : null;
  /* Why Start is off, when the user can fix it here. The box never asks for
     a kind: Start work picks one. A disabled Start takes no focus, so the
     box names a hidden copy of the reason as its description, or the
     signed-out line's own words. */
  let offReason: string | null = null;
  /* Start waits while an image is on its way, so its link is in the text Start sends. */
  const savingWords = images.saving ? imageWords().saving : null;
  if (signedOut) offReason = t('startBox.signedOut');
  else if (savingWords) offReason = savingWords;
  else if (!draft.request && !project) offReason = t('startBox.offReasons.project');
  else if (!draft.request && !draft.text.trim()) offReason = t('startBox.offReasons.text');
  /* Start's tooltip says why Start is off, which coordinator Start also
     starts or resumes, and that the coordinator prepares the new work item,
     as C-StartBox-k8a and the suggested Start box's board draw it. */
  const startTip = offReason || coordinatorLine || prepareLine
    ? <>{[offReason, coordinatorLine, prepareLine].filter(Boolean).map(line => <span key={line} className="block">{line}</span>)}</>
    : null;
  const kindTagId = useId();
  /* Under the box, only what holds in one state, most of it with a button:
     a coordinator that didn't start, the first agent's skill lines, a
     sign-out, a refused Fix my PR or to-do, and starting picks that didn't
     load. */
  const summary = <>
    {/* "Saving image" names Start's reason when it is the one, as the signed-out line does. */}
    {savingWords && <p role="status" id={offReason === savingWords ? offReasonId : undefined} className="factory-start__skill-line">{savingWords}</p>}
    {images.refusals.map(refusal => <div key={refusal.id} role="alert" className="factory-start__refusal">
      <X size={14} aria-hidden="true" /><span>{refusal.text}</span>
    </div>)}
    {coordinatorMissed !== null && <p role="status" className="factory-start__coordinator">
      {t('startBox.coordinator.missed', { project: coordinatorMissed.label })}{' '}
      {onOpenCoordinator
        ? <button type="button" className="factory-start__coordinator-open" onClick={() => onOpenCoordinator(coordinatorMissed.id)}>
          {t('startBox.coordinator.openPage')}</button>
        : t('startBox.coordinator.openPage')}</p>}
    {skillLineList.map(line => <p key={line.skill} className="factory-start__skill-line">{line.text}</p>)}
    {/* The board puts the sign-in line 12px further under the box than the column's gap. */}
    {signedOut && offReason ? <SignInLine text={offReason} id={offReasonId} margin="mt-3 mb-0" />
      : offReason && offReason !== savingWords && <p id={offReasonId} className="sr-only" role="status">{offReason}</p>}
    {prRefused && <div role="alert" className="factory-start__refusal">
      <X size={14} aria-hidden="true" /><span>{prRefused.message}</span>
    </div>}
    {todoRefused && <div role="alert" className="factory-start__refusal">
      <X size={14} aria-hidden="true" /><span>{t('startBox.errors.notADraftTodo')}{onOpenItem && <>{' '}
        <button type="button" className="factory-ask__link" onClick={() => onOpenItem(todoRefused)}>{t('startBox.todo.open')}</button>
      </>}</span>
    </div>}
    {/* A failed read shows only while Start waits on it: with no opening,
        as under a suggestion, or with the kind's mode unread. While Cowork's
        service doesn't answer, Factory says it is reconnecting, and the read
        runs again once the service answers. */}
    {resolution.failed && answering && (!draftOpening || modeUnread) && <p role="alert" className="factory-start__picks-failed">{t('startBox.prefillUnavailable')}{' '}
      <button type="button" className="factory-ask__link" onClick={resolution.retry}>{t('startBox.retry')}</button></p>}
  </>;

  const Frame = embedded ? 'div' : 'main';
  return <Frame className={embedded ? 'flex flex-col gap-3' : 'mx-auto flex w-full max-w-3xl flex-col gap-5 px-6 py-10'}>
    {!embedded && <h1 className="m-0 text-2xl font-semibold text-ink">{t('startBox.title')}</h1>}
    {/* Outside the composer, which a launch remounts with a new draft: the
        toast shows once per failure. */}
    {(preparing || prepareLine !== null) && <ToastHandle handleRef={addToast} />}
    {coordinatorMissed !== null && <CoordinatorMissedToast missed={coordinatorMissed} onOpenCoordinator={onOpenCoordinator} />}
    {projectConfirmation}
    <HostedStartComposer key={generation} projectId={project?.id ?? null} agent={writer('writers.' + firstAgent)} flowAgent={firstAgent} workKind={shownKind}
      startOff={branch.startOff || Boolean(prRefused) || Boolean(todoRefused) || signedOut || images.saving}
      models={models} modelMeta={modelMeta} pick={shownPick} onPick={pick => edit({ pick })}
      ready={Boolean(project && draft.text.trim() && (draft.request || (draftOpening && !modeUnread)) && (!draft.receipt || (opening && !recovery?.refreshing)))}
      freezeContext={Boolean(draft.request)}
      freezePick={Boolean(draft.request) && opening?.state !== 'open'}
      waitingForPrefill={!draft.request && !draftOpening}
      savedPick={draft.request && !draft.receipt ? 'request' : opening && opening.state !== 'open' ? 'approval' : undefined}
      heldRefusal={recovery?.held ?? spawnChecks ?? antonRefusal
        ?? (shownPick.launch_mode === 'mindshub' && opening?.state === 'open' && opening.launch_failure_reason === 'mindshub_cost_records_pending'
          ? { code: 'go_refused', go: 'mindshub_cost_records_pending' } : null)}
      onReread={proposalAskId ? () => dropSpawnChecks(proposalAskId) : undefined} onPendingConfirmed={started}
      failureMessage={t('startBox.createFailed')} onStart={start} summary={summary} startTip={startTip} coordinatorTags={coordinatorTags}
      pickSource={shownSource ? t('startBox.prefillSource.' + shownSource) : null}
      onNewDraft={canStartAnother ? startAnother : undefined}
      contextPills={<>
        {draft.workItemId !== undefined && <span className="factory-start__todo">
          <span className="factory-start__todo-title">{t('startBox.todo.starts', { title: draft.todoTitle ?? '' })}</span>
          <button type="button" className="factory-start__todo-drop" aria-label={t('startBox.todo.drop')} title={t('startBox.todo.drop')}
            onClick={dropTodo}><X size={12} aria-hidden="true" /></button>
        </span>}
        {/* A to-do's Start turns that to-do into the work item, and its note
            lives in its project, so the box offers that project alone. */}
        {kindTagged && <span id={kindTagId} hidden>{t('startBox.suggestedTip', { tip: suggestionTip })}</span>}
        <span className="factory-start__project">
          <ProjectPicker projects={draft.workItemId && project ? [project] : projects} project={project}
            onChange={(next: ProjectChoice | null) => { void pickProject(next?.id ?? null); }} />
        </span>
        <Select variant="pill" size="sm" className="factory-start__kind" showLabel={false} value={shownKind ?? NO_KIND}
          ariaLabel={shownKind ? t('startBox.kind') : t('startBox.noKindName')} title={shownKind ? t('startBox.kindLabels.' + shownKind) : t('startBox.noKindName')}
          trailing={kindTagged ? <SuggestedTag tip={suggestionTip} /> : undefined} aria-describedby={kindTagged ? kindTagId : undefined}
          menuWidth={340} menuMaxHeight={380} menuItemClassName="py-[6px] data-[highlighted]:text-ink" menuAlign="start" menuKeepSide menuLabel={t('startBox.kind')} onValueChange={value => {
            if (value === 'edit-in-skills') return onOpenSkills?.();
            if (value === NO_KIND) return edit({ kind: null });
            const kind = WORK_KINDS.find(entry => entry === value);
            if (kind) edit({ kind });
          }} options={[
            /* One line per option: the name, then at the right the agents a
               kind runs, or for "Plan decides" a short note whose whole sentence
               is the row's tooltip. The pill reads "Kind: <name>", as the Mode
               pill beside it reads "Mode: <name>": no kind reads "Kind: Plan
               decides", its own name (noKindName), which its aria-label and
               title read too. Edit in Skills stays at the list's foot while the
               kinds scroll. */
            { value: NO_KIND, label: t('startBox.noKind'), triggerLabel: t('startBox.noKindName'),
              title: t('startBox.noKindLead'), ...kindNote(t('startBox.noKindShort')) },
            { separator: true },
            ...WORK_KINDS.map(kind => ({ value: kind, label: t('startBox.kindLabels.' + kind),
              triggerLabel: t('startBox.kindPill', { kind: t('startBox.kindLabels.' + kind) }),
              ...kindNote(flowFor(kind).map(agent => writer('writers.' + agent)).join(' → ')) })),
            ...(onOpenSkills ? [
              { separator: true, pinned: true },
              {
                value: 'edit-in-skills',
                icon: <span className="inline-flex text-accent">{Ico.cube(14)}</span>,
                label: <span className="text-accent">{t('startBox.editInSkills')}</span>,
                meta: t('startBox.forThisProject'),
                metaClassName: 'text-ink-3',
                pinned: true,
              },
            ] : []),
          ]} />
        <ModePill mode={shownMode} onChange={mode => { if (!current.current.request) save({ ...current.current, mode }); }} />
      </>}>
      <textarea ref={description} className="factory-start__text"
        aria-label={t('startBox.description')} aria-describedby={offReason ? offReasonId : undefined} placeholder={t('startBox.placeholder')} value={draft.text}
        onSelect={event => {
          const field = event.currentTarget;
          wholeTextSelected.current = field.value !== '' && field.selectionStart === 0 && field.selectionEnd === field.value.length;
        }}
        onChange={event => {
          edit({ text: event.target.value }, wholeTextSelected.current);
          wholeTextSelected.current = false;
        }}
        onPaste={images.onPaste} onDragOver={images.onDragOver} onDrop={images.onDrop} />
      {!draft.request && project && onOpenConnectors && onOpenProjectConnections && hasLinearIssueLink(draft.text) &&
        <LinearConnectionNotice key={project.id} projectId={project.id} inventory={connectors}
          onConnect={onOpenConnectors} onSelect={() => onOpenProjectConnections(project)} />}
    </HostedStartComposer>
    {branchRefused && branch.active && project
      && <BranchLine line={branch} agent={writer('writers.' + firstAgent)} projectId={project.id} launching={false} />}
    {draft.receipt && recovery && (!opening || recovery.failed) && <p role="alert">{t('startBox.answerFailed')}{' '}
      <button type="button" className="factory-ask__link" onClick={() => setRefresh(value => value + 1)}>{t('startBox.retry')}</button></p>}
    {/* The sample clones into the home folder, which only the desktop has. */}
    {embedded && !isWeb && !draft.request && projectsLoaded && <SampleStarts projects={projects} pickedId={draft.projectId ?? initialProjectId}
      onExample={fillExample} />}
  </Frame>;
}

/* A kind menu row's note at its right, such as a kind's flow. The name keeps
   its width, and a long note ends in an ellipsis before it. */
function kindNote(note: string) {
  return {
    meta: <span className="truncate">{note}</span>,
    textClassName: 'flex-none',
    metaClassName: 'flex-1 min-w-0 justify-end text-[11.5px] text-ink-3',
  };
}
