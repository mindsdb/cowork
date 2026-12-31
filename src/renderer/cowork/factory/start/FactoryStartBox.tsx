import { X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { flushSync } from 'react-dom';
import { diagnostic } from '../../../../shared/diagnostics';
import {
  firstAgentFor, isOneOf, isServiceHarness, keptUpdatePage, START_HARNESSES, START_REFUSALS as UPDATE_PAGE_REFUSALS, TICKET_REF_RESULTS, WORK_ITEM_MODES, WORK_KINDS,
  type FactoryStartPick, type FactoryStartRequest, type StartHarness, type StartOwnPicks, type UnlinkedTicket, type WorkItemMode, type WorkKind,
} from '../../../../shared/factory-contract';
import { factoryLaunch, isWeb } from '../../../platform/host';
import { useTranslation } from '../../../lib/i18n';
import { useConfirm } from '../../components/ConfirmModal';
import { ComposerFrame } from '../../components/chat/ComposerFrame';
// @ts-expect-error ProjectPicker.jsx has no declaration file.
import ProjectPicker from '../../components/ProjectPicker';
import Ico from '../../components/Icons';
import Button from '../../components/ui/Button';
import Select from '../../components/ui/Select';
import { Tooltip } from '../../components/ui/Tooltip';
import { useKeysGiveWay } from '../../components/ui/useKeysGiveWay';
import { shortcut, shortcutAria } from '../../lib/shortcutLabel';
import { isRowStartKey } from '../asks/AskRow';
import { focusAskOnceMounted, focusOpenAsk } from '../asks/focusAsk';
import { prepareWithCoordinator } from '../coordinator/askCoordinator';
import { flowFor } from '../flow';
import { markWorkItemRead } from '../workItems';
import { imageWords } from '../library/imageIntake';
import { onFactoryProjectPicked, pickFactoryProject, readFactoryProject } from '../factoryProject';
import { samePick, startBoxPick, validStartPrefill, validPick, type ResolvedStartPrefill } from './firstStart';
import { noteModePick, useStartPrefill } from './useStartPrefill';
import { useFactoryServiceAnswering, useFactorySignedOut } from '../account/useFactoryAccount';
import { SignInLine } from '../account/FactorySignIn';
import { createStartWorkItem, PrFixRefused, StartCreateRefused, StartModeChanged, startRequestBody, StartRequestError, StartTicketsUnlinked } from './startRequest';
import { changedPicks, heldPicks, layeredPick, shownOwnPicks, switchedPicks, type OwnPicks } from './coordinatorSuggestion';
import { DEFAULT_START_PICK, keepClaudeAlias, resolveClaudeAlias, StartPicks, startEffortLevels, supportedStartPick, useOpeningPick, type StartCatalog } from './StartPicks';
import { ModePill } from './ModePill';
import type { ConnectorConnection } from '../../api';
import { hasLinearIssueLink, LinearConnectionNotice } from './LinearConnectionNotice';
import { SampleStarts, type AfterSampleSetUp } from './SampleStarts';
import type { StarterExample } from './starterExamples';
import { linkedImages, useStartImages, withoutImageLinks } from './startBoxImages';
import '../parts/parts.css';
import './start-box.css';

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
   *  Create send it as `mode`. It stays through a change of kind or project.
   *  Without it, the pill shows the mode the project's next work item starts
   *  in, from the read, and Create sends that mode as `shown_mode`. */
  mode?: WorkItemMode;
  /** The request a Create sent, kept until the sidecar answers it. A lost
   *  answer leaves it here, so the next click sends the same request, which
   *  makes no second work item. */
  request: FactoryStartRequest | null;
  /** The Library page whose "Update it with an agent" opened this draft. Only
   *  that action sets it. The draft drops it when its text stops naming the
   *  page or its project changes, and nothing typed brings it back. */
  updatePageId?: string;
  /** The picks the user changed in this box, or kept through a change of
   *  harness. The opening of a new harness or project leaves them as they
   *  are. */
  ownPicks?: OwnPicks;
  /** The links to images this box stored in the draft's project and wrote
   *  into its text, in the order they went in. A change of project asks
   *  before it removes those the text still holds. */
  imageLinks?: string[];
}

/* The pick an opening's row puts in the box, on the Claude path the user
   picked when the row runs Claude Code. */
function openingPick(opening: ResolvedStartPrefill, claudeMode: StartDraft['selectedClaudeMode']): FactoryStartPick {
  const { harness, launch_mode, effort, ultracode } = opening.prefill;
  const model = opening.model_alias ?? opening.prefill.model;
  const hosted = harness === 'claude_code' && (claudeMode ?? launch_mode) === 'mindshub';
  return { ...(harness !== 'claude_code' && { harness }), ...(hosted && { launch_mode: 'mindshub' as const }), model, effort, ultracode };
}

function freshDraft(projectId: string | null): StartDraft {
  const pick = !factoryLaunch.supportsHostedClaude() && factoryLaunch.supportsEngine?.()
    ? { ...DEFAULT_START_PICK, harness: 'codex_engine' as const } : DEFAULT_START_PICK;
  return { projectId, text: '', kind: null, pick, request: null };
}

/* Every Start box of an account edits one draft. */
function draftStorageKey(storeKey: string): string {
  return 'factory.startTab.' + storeKey;
}

/** What an opening puts in New work item's box: its text and project, and
 *  maybe a Library page as the grant. */
interface StartTabSeed {
  projectId: string;
  text: string;
  updatePageId?: string;
}

/** What "Update it with an agent" puts in the Start box: the page's address as
 *  the text, the page's project, and the page itself as the grant. */
export interface PageUpdateSeed extends StartTabSeed {
  updatePageId: string;
}

/** How "Update it with an agent" or a tray's start line opened New work
 *  item's box. `unsaved` holds the draft the seed made when the session's
 *  storage refused it: the box mounted for this opening opens on that draft
 *  instead of the storage's. */
export interface PageUpdateOpening {
  seed: StartTabSeed;
  unsaved: StartDraft | null;
  /** Counts the window's openings, so each one mounts a new form, even in a
   *  New work item already on the page's project. */
  number: number;
}

/* Each opening applies once, to the form mounted for it: a later mount of the
   Start box reads the stored form and leaves focus where it is. */
const shownOpenings = new WeakSet<PageUpdateOpening>();
const takenFocusRequests = new WeakSet<StartFocusRequest>();
let openings = 0;

function seededDraft(seed: StartTabSeed): StartDraft {
  return { ...freshDraft(seed.projectId), text: seed.text, updatePageId: seed.updatePageId };
}

/** The draft on another project. The user's own picks stay, since every
 *  harness this shell runs starts in every project, and the new project's
 *  opening fills the rest. A picked model keeps the harness whose menu it
 *  came from. */
function onProject(draft: StartDraft, projectId: string | null): StartDraft {
  return { ...draft, projectId, pick: draft.ownPicks ? draft.pick : DEFAULT_START_PICK, manualOpening: undefined,
    selectedHarness: draft.selectedHarness ?? (draft.ownPicks?.model ? draft.pick.harness ?? 'claude_code' : undefined),
    updatePageId: undefined, imageLinks: undefined };
}

/** Whether the draft holds nothing the user wrote or sent, so it can follow
 *  the project the user picks elsewhere in Factory. */
function blankDraft(draft: StartDraft): boolean {
  return !draft.text.trim() && !draft.request;
}

/** The saved draft, moved to Factory's project (factoryProject) when it is
 *  blank and Cowork can run that project. */
function followingDraft(draft: StartDraft, picked: string | null, projects: readonly { id: string }[]): StartDraft {
  const runs = picked !== null && (projects.length === 0 || projects.some(row => row.id === picked));
  return runs && picked !== draft.projectId && blankDraft(draft) ? onProject(draft, picked) : draft;
}

/** A page grant lasts only while the text still holds the page's address. */
function keptBindings(draft: StartDraft): StartDraft {
  return { ...draft, updatePageId: keptUpdatePage(draft.text, draft.updatePageId) };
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
 * Puts the seed in the store's New work item draft for the box that mounts
 * next, and answers how that box opens. For a page's grant, unsent text
 * stays after the seed's text, and so do its picks when it is on the seed's
 * project. A tray's start line opens on its own text alone. Each seed
 * replaces the page grant the draft held. A draft that holds a request is
 * replaced: a work item its request created stays in the Inbox. Nothing is
 * sent: the user still clicks Create.
 */
function seedStartTab(storeKey: string, seed: StartTabSeed): PageUpdateOpening {
  const key = draftStorageKey(storeKey);
  const saved = readDraft(key, seed.projectId);
  let draft = seededDraft(seed);
  if (seed.updatePageId && !saved.request && saved.text.trim()) {
    const text = saved.text.includes(seed.text) ? saved.text : seed.text + '\n\n' + saved.text;
    draft = { ...(saved.projectId === seed.projectId ? saved : draft), text, updatePageId: seed.updatePageId };
  }
  draft = keptBindings(draft);
  return { seed, unsaved: storeDraft(key, draft) ? null : draft, number: ++openings };
}

/** "Update it with an agent": the page's address, project and grant. */
export function seedPageUpdateDraft(storeKey: string, seed: PageUpdateSeed): PageUpdateOpening {
  return seedStartTab(storeKey, seed);
}

/** Seeds a new draft with the start line the user picked on a tray's answer.
 *  False when the user keeps the draft the box holds, or `current` says a
 *  newer request took this one's place. */
export async function seedTrayDraft(storeKey: string, projectId: string, text: string, confirmReplace: () => Promise<boolean>,
  current: () => boolean): Promise<PageUpdateOpening | false> {
  const key = draftStorageKey(storeKey);
  const saved = readDraft(key, projectId);
  if (!saved.request && (saved.text || saved.kind || saved.selectedHarness || saved.mode)) {
    if (!await confirmReplace() || !current() || JSON.stringify(readDraft(key, projectId)) !== JSON.stringify(saved)) return false;
  }
  return seedStartTab(storeKey, { projectId, text });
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
 *  it holds none. A saved request is sent again only when its Create starts
 *  no agent (`coordinator_prepares`) and makes a new work item. Any other
 *  one, and one whose draft also holds a receipt or a to-do, is dropped, and
 *  the draft keeps its text. */
function checkedDraft(value: unknown): StartDraft | null {
  try {
    const draft = value as (StartDraft & { receipt?: unknown; workItemId?: unknown }) | null;
    if (draft && (typeof draft.projectId === 'string' || draft.projectId === null) && typeof draft.text === 'string'
      && (draft.kind === null || WORK_KINDS.includes(draft.kind)) && validPick(draft.pick)) {
      const updatePageId = keptUpdatePage(draft.text, draft.updatePageId);
      const request = draft.request;
      const validRequest = request && request.coordinator_prepares === true && !draft.receipt && !draft.workItemId && typeof request.request_id === 'string' && request.request_id.length > 0 && request.project_id === draft.projectId
        && request.text === draft.text && request.work_kind === draft.kind && validPick(request.pick)
        && (request.mode === undefined || isOneOf(WORK_ITEM_MODES, request.mode))
        && request.update_page_id === updatePageId && request.work_item_id === undefined;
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
        projectId: draft.projectId,
        text: draft.text,
        kind: draft.kind,
        pick: draft.pick,
        updatePageId,
        manualOpening,
        selectedClaudeMode: draft.selectedClaudeMode === 'mindshub' || draft.selectedClaudeMode === 'own_login' ? draft.selectedClaudeMode : undefined,
        /* A draft that names its own picks says itself whether the user picked the harness. An older one
           holds the user's harness only where it isn't the one a fresh draft opens on. */
        selectedHarness: isOneOf(START_HARNESSES, draft.selectedHarness) ? draft.selectedHarness
          : draft.ownPicks || draft.pick.harness === freshDraft(null).pick.harness ? undefined : draft.pick.harness,
        mode: isOneOf(WORK_ITEM_MODES, draft.mode) ? draft.mode : undefined,
        request: validRequest ? request : null,
        ownPicks: draft.ownPicks && typeof draft.ownPicks === 'object'
          ? { ...(draft.ownPicks.model === true && { model: true }), ...(draft.ownPicks.effort === true && { effort: true }) } : undefined,
        imageLinks: Array.isArray(draft.imageLinks) && draft.imageLinks.length > 0
          && draft.imageLinks.every(link => typeof link === 'string' && link !== '') ? draft.imageLinks : undefined,
      };
    }
  } catch { /* A saved draft can hold any JSON. */ }
  return null;
}

export interface FactoryStartBoxProps extends StartCatalog {
  projects: readonly ProjectChoice[];
  initialProjectId?: string | null;
  storeKey: string;
  onOpenSkills?: () => void;
  onOpenConnectors?: () => void;
  onOpenProjectConnections?: (project: ProjectChoice) => void;
  /** The accounts in Connect Apps and Data, or null until they are read. The Linear notice checks a ticket's project against them. */
  connectors?: ConnectorConnection[] | null;
  /** Opens the page of the work item a Create made. */
  onOpenItem?: (workItemId: string) => void;
  /** Inside a page that gives its own heading and column, as New work item does. */
  embedded?: boolean;
  /** Set on the New work item "Update it with an agent" or a tray's start line
   *  opened: its box opens with the caret in the text, after the seed's text. */
  pageUpdate?: PageUpdateOpening | null;
  /** A new object each time New (⌘N) opens or focuses this tab: the box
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

/* Create's tooltip as the board draws Start's: its foot 19 px over the
   button's top, and its right edge 19 px past the button's, 5 px past the
   box's. */
const CREATE_TIP_GAP = 18;
const CREATE_TIP_SHIFT = -19;

export function FactoryStartBox(props: FactoryStartBoxProps) {
  return <StartDraftForm key={`${props.storeKey}:${props.pageUpdate?.number ?? 0}`} {...props} />;
}

function StartDraftForm({
  projects, initialProjectId = null, storeKey, models, modelMeta, onOpenSkills, onOpenItem, embedded = false,
  onOpenConnectors, onOpenProjectConnections, connectors = null,
  pageUpdate = null, focusRequest = null, projectsLoaded = true,
}: FactoryStartBoxProps) {
  const { t } = useTranslation('factory');
  const { t: writer } = useTranslation('factoryLibrary');
  const storageKey = draftStorageKey(storeKey);
  const [draft, setDraft] = useState(() => followingDraft(readDraft(
    storageKey, initialProjectId, pageUpdate && !shownOpenings.has(pageUpdate) ? pageUpdate.unsaved : null,
  ), readFactoryProject(storeKey), projects));
  const current = useRef(draft);
  /* Aborts a Create under way when the box leaves. Its request stays in the
     saved draft, so the next box's Create sends it again. */
  const lifetime = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => { controller.abort(); };
  }, []);
  /* True from the click until its Create ends, before `busy` renders. */
  const creating = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  /* A change of harness waits for Codex's models, and Create waits for it. */
  const [switching, setSwitching] = useState(false);
  const [foot, setFoot] = useState<HTMLElement | null>(null);
  const keysOut = useKeysGiveWay(foot);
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
    onReplace: text => edit({ text }),
    onLink: (text, link) => {
      const latest = current.current;
      save({ ...latest, text, imageLinks: [...(latest.imageLinks ?? []), link] });
    },
  });
  const [confirmProject, projectConfirmation] = useConfirm();
  /* Signed out, no work item can be made until the user signs in, which the line under the box offers. */
  const signedOut = useFactorySignedOut();
  const answering = useFactoryServiceAnswering();
  /* After the menu opens New work item, focus the text after the page's address. */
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
  const shownKind = draft.kind;
  /* A Fix my PR the sidecar refused for its PR, with the draft it refused:
     the line shows, and Create stays off, until the text, kind or Project changes. */
  const [prRefusal, setPrRefusal] = useState<{ message: string; text: string; kind: WorkKind | null; projectId: string } | null>(null);
  /* The ticket ids the sidecar couldn't link, with the draft it refused: the
     lines show, and the next Create names the ids as `shown_ticket_refs`,
     only while the text and the Project are still those. Create stays on. */
  const [unlinked, setUnlinked] = useState<{ tickets: readonly UnlinkedTicket[]; text: string; projectId: string } | null>(null);
  const unlinkedIn = (box: StartDraft) => (unlinked && unlinked.text === box.text
    && unlinked.projectId === (box.projectId ?? initialProjectId) ? unlinked.tickets : []);
  /* The control that held focus at the click of a Create refused for its
     ticket ids. The click turned it off, so focus fell to the page's body. */
  const refocus = useRef<HTMLElement | null>(null);
  const project = projects.find(row => row.id === (draft.projectId ?? initialProjectId)) ?? null;
  const projectLabel = project ? project.display_name || project.name : '';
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
  /* The read runs after an edit of the picks too, for the mode the project's
     next work item starts in: the edited picks stay, and the Mode pill
     follows a kind picked after them. It runs again after a Mode pick in any
     Start box of the project (noteModePick), and after a save of "Mode for
     new work items" in Settings (noteModeSetting). Signed out, the read would
     be refused for the reason the sign-in line gives, so it waits for the
     sign-in. */
  const resolution = useStartPrefill(!draft.request && !signedOut ? project?.id ?? null : null, shownKind, harness,
    { serviceOnly: engine && !claude, followsModePicks: true });
  const draftOpening = manualOpening ?? resolution.opening;
  /* The mode the Mode pill shows: the one a sent request names, or else the
     user's pick, else the mode the read answers: Auto while the mode for new
     work items is Auto, else the project's last pick, else the kind's mode,
     else Manual. */
  const sentMode = draft.request && (draft.request.mode ?? draft.request.shown_mode);
  const shownMode: WorkItemMode = sentMode ?? draft.mode ?? (resolution.opening ?? draftOpening)?.prefill.mode ?? 'manual';
  /* Edited picks keep the opening they were made on, whose mode can be
     another kind's or one from before a Mode pick, so with no pick of the
     user's the pill knows its mode only from the read, and Create waits for
     it. */
  const modeUnread = !draft.request && draft.mode === undefined && manualOpening !== null && !resolution.opening;
  /* A recommended opening shows as this box's menus offer it. The request
     still sends the opening as the sidecar answered it. */
  const rowPick = useOpeningPick(draftOpening ? openingPick(draftOpening, draft.selectedClaudeMode) : null,
    draftOpening?.prefill_source, { models, modelMeta });
  /* A recommended model the menus don't offer shows as the harness's own
     default, and the picks' source says so. */
  const draftSource = draftOpening?.prefill_source === 'recommended' && !rowPick?.model && draftOpening.prefill.model !== null
    ? 'harness_default' : draftOpening?.prefill_source;
  const shownSource = draft.request ? draft.request.opening?.prefill_source : draftSource;
  const initialHarness = harness ?? (!claude && engine ? 'codex_engine' : 'claude_code');
  const levelsFor = (pick: FactoryStartPick) => startEffortLevels(pick, modelMeta);
  /* A harness's opening with the user's own picks for that harness over it. */
  const layered = (row: FactoryStartPick) => startBoxPick(layeredPick(row, null, heldPicks(row, draft.ownPicks, draft.pick), draft.pick, levelsFor));
  let shownPick: FactoryStartPick = layered({ ...DEFAULT_START_PICK, ...(initialHarness !== 'claude_code' && { harness: initialHarness }),
    ...(harness === 'claude_code' && draft.selectedClaudeMode === 'mindshub' && { launch_mode: 'mindshub' }) });
  /* A request waiting for its answer shows the pick it sent. */
  if (draft.request) shownPick = draft.request.pick;
  else {
    if (manualOpening) shownPick = startBoxPick(draft.pick);
    else if (rowPick) shownPick = layered(rowPick);
    shownPick = resolveClaudeAlias(shownPick, { models, modelMeta }, draftOpening?.prefill.model);
  }
  /* No terminal starts here, so the menus offer every pick, and the first
     agent's card fits it to this computer's Claude Code. While the model
     menu loads, no effort can be checked against it, so the pick stays. */
  if (!draft.request && !modelMeta?.modelsLoading) shownPick = supportedStartPick(shownPick, modelMeta, true);
  /* Which of the shown picks the user made, which the first agent's card
     opens on. A picked model names its harness, whose menu it came from. */
  const held = shownOwnPicks(shownPick, draft.ownPicks, draft.pick, levelsFor);
  const ownPicks: StartOwnPicks = { harness: selected !== undefined || held?.model === true, model: held?.model === true, effort: held?.effort === true };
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
    setError('');
    setUnlinked(null);
    images.dropUploads();
    save(freshDraft(projectId));
    setGeneration(value => value + 1);
  }
  /* A project the user picks in the side bar's switcher or on the Projects
     page moves this box too, while it holds nothing the user wrote or sent. */
  useEffect(() => onFactoryProjectPicked(storeKey, projectId => {
    const before = current.current;
    const next = followingDraft(before, projectId, projects);
    if (next !== before) save(next);
  }));

  function edit(changes: Partial<Pick<StartDraft, 'text' | 'kind' | 'projectId' | 'pick'>>) {
    const before = current.current;
    if (before.request) return;
    setError('');
    if (changes.text !== undefined && changes.text !== before.text) images.edited(before.text, changes.text);
    const projectChanged = changes.projectId !== undefined && changes.projectId !== before.projectId;
    const kindChanged = changes.kind !== undefined && changes.kind !== before.kind;
    const selectedPick = manualOpening || ownPicks.model ? before.pick
      : draftOpening && openingPick(draftOpening, before.selectedClaudeMode);
    if (projectChanged) {
      save(onProject({ ...before, ...changes }, changes.projectId ?? null));
      /* A project the user picks in the chip becomes Factory's project,
         which the Coordinator row and the Library open on. A starter
         example's move to the sample project is no pick. */
      if (changes.projectId) pickFactoryProject(storeKey, changes.projectId);
    } else if (kindChanged && !(before.kind === null && before.manualOpening)) {
      const replacingContext = before.kind !== null;
      save({ ...before, ...changes, pick: DEFAULT_START_PICK, manualOpening: undefined, ownPicks: undefined,
        selectedHarness: replacingContext ? undefined : before.selectedHarness,
        selectedClaudeMode: replacingContext ? undefined : before.selectedClaudeMode });
    } else if (changes.pick && ((changes.pick.harness ?? 'claude_code') !== (shownPick.harness ?? 'claude_code')
      || (changes.pick.launch_mode ?? 'own_login') !== (shownPick.launch_mode ?? 'own_login'))) {
      const selectedHarness = changes.pick.harness ?? 'claude_code';
      const sameHarnessOpening = selectedHarness === (shownPick.harness ?? 'claude_code') ? draftOpening : null;
      /* A switch of sign-in keeps the harness and the picks, so the model
         and the effort the user picked stay. Another harness reads its own
         opening. Picks the user changed, the model or the effort, keep the
         model where the new harness offers it too, and that model's effort.
         Picks the user didn't change are the old harness's opening, such as
         its recommended one, so they stay behind. */
      const keptPicks = ownPicks.model || ownPicks.effort ? switchedPicks(changes.pick) : undefined;
      const pick = sameHarnessOpening ? keepClaudeAlias(selectedPick, shownPick, changes.pick)
        : keptPicks ? changes.pick : DEFAULT_START_PICK;
      if (available(selectedHarness)) save({ ...before, pick,
        manualOpening: sameHarnessOpening ?? undefined, selectedHarness, ownPicks: sameHarnessOpening ? before.ownPicks : keptPicks,
        selectedClaudeMode: selectedHarness === 'claude_code' ? changes.pick.launch_mode ?? 'own_login' : undefined });
    } else if (changes.pick && draftOpening) {
      save({ ...before, ...changes, projectId: project?.id ?? before.projectId, manualOpening: draftOpening,
        pick: keepClaudeAlias(selectedPick, shownPick, changes.pick), ownPicks: changedPicks(shownPick, changes.pick, before.ownPicks) });
    } else {
      save({ ...before, ...changes });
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

  /* Try it and the starter examples set the sample up before they change
     the box. Each takes the draft at its click, and changes the box only
     while the draft is still that one and no Create is under way, so an edit
     or a project switch made meanwhile stays. Create stays the user's
     click. */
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
    images.dropUploads();
    setError('');
    const replacingContext = before.kind !== null && before.kind !== example.kind;
    save({ ...freshDraft(projectId), text: t(example.task), kind: example.kind, mode: before.mode,
      selectedHarness: replacingContext ? undefined : before.selectedHarness,
      selectedClaudeMode: replacingContext ? undefined : before.selectedClaudeMode });
    setGeneration(value => value + 1);
  });

  /* The answered Create: the box opens a new draft, and the work item's page
     takes its place. Focus goes to the first agent's card once it shows, so
     the user's next ⌘↵ presses its Start. */
  function opened(workItemId: string, askId: string, projectId: string) {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    /* The page mounts before the wait begins, so the focus its view takes
       doesn't end it. */
    flushSync(() => {
      resetDraft(projectId);
      onOpenItem?.(workItemId);
    });
    if (onOpenItem) focusAskOnceMounted(() => focusOpenAsk(askId));
  }

  /* Makes the work item and starts no agent: its first agent's card waits for
     the user's Start, for every kind of work. The project's coordinator then
     comes in the background and prepares the card's picks for Plan. */
  async function create() {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || creating.current || !canCreate) return;
    const latest = current.current;
    const projectId = latest.projectId ?? initialProjectId;
    if (!projectId || (!latest.request && !draftOpening)) return;
    const focused = document.activeElement;
    creating.current = true;
    setBusy(true);
    setError('');
    /* Whether this click sends again the request an earlier click sent. */
    const replay = latest.request !== null;
    /* The Mode pill's mode goes as `mode` only when the user picked it.
       Without a pick, the request names the mode the pill shows as
       `shown_mode`, and the sidecar refuses the Create when the work item
       would start in another one (StartModeChanged). */
    const request = latest.request ?? {
      ...startRequestBody({
        projectId, text: latest.text, kind: latest.kind, pick: shownPick, opening: draftOpening, memoryLevel: null,
        updatePageId: latest.updatePageId, ownPicks: ownPicks.harness || ownPicks.effort ? ownPicks : undefined,
        shownTicketRefs: unlinkedIn(latest).map(ticket => ticket.ref),
      }),
      ...(latest.mode ? { mode: latest.mode } : { shown_mode: shownMode }),
    };
    if (!replay) save({ ...latest, projectId, request });
    try {
      const receipt = await createStartWorkItem(request, signal, projectLabel);
      if (signal.aborted) return;
      /* The user made this work item here, so its create's own events, such
         as its first agent's proposal, never mark it New. A read that fails
         leaves the mark, which the user's next open of the item clears, and
         logs why. */
      markWorkItemRead(receipt.id, receipt.last_seq)
        .catch(cause => diagnostic(LOGGER, 'WARNING', 'factory_start_mark_read_failed', cause));
      opened(receipt.id, receipt.proposal_ask_id, request.project_id);
      /* The prepare line names Plan, so no other first agent gets one. */
      if (firstAgentFor(request.work_kind) === 'start_work') {
        void prepareWithCoordinator({ projectId: request.project_id, workItemId: receipt.id, catalog: { models, modelMeta } });
      }
    } catch (cause) {
      if (signal.aborted) return;
      /* Only a definitive refusal releases this submission for editing. A
         lost success reply must replay precisely the same request, including
         its ID. A refusal of the page would refuse every retry that names it,
         so the draft drops that page. The sidecar checks a shown mode only
         before it makes the work item, so that refusal says the request made
         nothing even on a replay: the draft drops it, the box reads the
         project's mode again, and the next click sends a new request with
         the mode the pill shows then. It checks the ticket ids only before
         that too, so their refusal releases a replay the same way. */
      if ((!replay || cause instanceof StartModeChanged || cause instanceof StartTicketsUnlinked) && cause instanceof StartCreateRefused) {
        save({ ...latest, request: null, ...(isOneOf(UPDATE_PAGE_REFUSALS, cause.refusal) && { updatePageId: undefined }) });
      }
      if (cause instanceof StartModeChanged) noteModePick(request.project_id);
      if (cause instanceof PrFixRefused) {
        setPrRefusal({ message: cause.message, text: request.text, kind: request.work_kind, projectId: request.project_id });
      } else if (cause instanceof StartTicketsUnlinked) {
        setUnlinked({ tickets: cause.tickets, text: request.text, projectId: request.project_id });
        refocus.current = focused instanceof HTMLElement ? focused : null;
      } else setError(cause instanceof StartRequestError ? cause.message : t('startBox.createFailed'));
    } finally {
      creating.current = false;
      /* While the mode for new work items is Manual, the project keeps a sent
         pick and its next work item starts in it, so every Start box of the
         project reads its opening again. */
      if (request.mode) noteModePick(request.project_id);
      if (!signal.aborted) setBusy(false);
    }
  }

  const prRefused = prRefusal && prRefusal.text === draft.text && prRefusal.kind === draft.kind
    && prRefusal.projectId === (draft.projectId ?? initialProjectId) ? prRefusal : null;
  /* Create needs a project and a text, and nothing of the coordinator, a
     clone or an agent's sign-in: the first agent's card reads those. */
  const canCreate = !busy && !switching && !signedOut && !images.saving && !prRefused && Boolean(project && draft.text.trim())
    && (draft.request !== null || (draftOpening !== null && !modeUnread));
  /* Focus goes back once the control is on again, so a second ⌘↵ needs no
     pointer. Create turns on only after the box reads its picks again. Focus
     the user moved meanwhile stays. */
  useLayoutEffect(() => {
    const control = refocus.current;
    if (!control || busy) return;
    const fell = document.activeElement === null || document.activeElement === document.body;
    if (fell && control.isConnected && control.matches(':disabled')) return;
    refocus.current = null;
    if (fell) control.focus();
  }, [busy, canCreate]);
  const unlinkedTickets = unlinkedIn(draft);
  const unlinkedId = useId();
  /* While a request waits for its answer, the box shows what it sent. */
  const frozen = busy || draft.request !== null;
  /* Why Create is off, when the user can fix it here. The box never asks for
     a kind: Plan picks one. Create names a hidden copy of the reason as its
     description, or the signed-out line's own words, and so does the text. */
  let offReason: string | null = null;
  /* Create waits while an image is on its way, so its link is in the text Create sends. */
  const savingWords = images.saving ? imageWords().saving : null;
  if (signedOut) offReason = t('startBox.signedOut');
  else if (savingWords) offReason = savingWords;
  else if (!draft.request && !project) offReason = t('startBox.offReasons.project');
  else if (!draft.request && !draft.text.trim()) offReason = t('startBox.offReasons.text');
  const tipId = useId();
  const runsOnId = useId();
  const sourceId = useId();
  const pickSource = shownSource ? t('startBox.prefillSource.' + shownSource) : null;
  const picks = <div role="group" aria-labelledby={runsOnId} aria-describedby={pickSource ? sourceId : undefined}
    className="factory-start__agent-picks factory-start__pick-group">
    <span id={runsOnId} className="factory-start__runs-on">{t('startBox.runsOn')}</span>
    <StartPicks agent={writer('writers.' + firstAgentFor(shownKind))} pick={shownPick} onChange={pick => edit({ pick })} onSwitching={setSwitching}
      supported={claude} engineSupported={engine} disabled={frozen} waitingForPrefill={!draft.request && !draftOpening} flexibleUltracode
      models={models} modelMeta={modelMeta} />
  </div>;
  /* With a tooltip, a turned-off Create stays focusable and hoverable
     (aria-disabled), so the keyboard and the pointer both open it. */
  const createButton = <Button type="button" className="factory-start__go" data-factory-create="" aria-keyshortcuts={shortcutAria('Enter')} variant="primary" size="sm"
    disabled={!canCreate} aria-busy={busy || undefined} focusableWhenDisabled={Boolean(offReason)} aria-describedby={offReason ? tipId : undefined}
    onClick={() => { void create(); }}>
    {t('startBox.create')}<kbd aria-hidden="true" className="ml-1 text-xs opacity-75">{shortcut('↵')}</kbd>
  </Button>;
  /* ⌘↵ from any control in the box creates the work item. A key held down
     counts once. */
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!isRowStartKey(event)) return;
    event.preventDefault();
    event.stopPropagation();
    void create();
  };

  const Frame = embedded ? 'div' : 'main';
  return <Frame className={embedded ? 'flex flex-col gap-3' : 'mx-auto flex w-full max-w-3xl flex-col gap-5 px-6 py-10'}>
    {!embedded && <h1 className="m-0 text-2xl font-semibold text-ink">{t('startBox.title')}</h1>}
    {projectConfirmation}
    <div role="presentation" className="flex flex-col gap-3" onKeyDown={onKeyDown}>
      <ComposerFrame key={generation} className="factory-start__frame factory-start__frame--box p-3">
        <fieldset className="m-0 min-w-0 border-0 p-0" disabled={frozen}>
          <textarea ref={description} className="factory-start__text"
            aria-label={t('startBox.description')} aria-describedby={[offReason && offReasonId, unlinkedTickets.length > 0 && unlinkedId].filter(Boolean).join(' ') || undefined} placeholder={t('startBox.placeholder')} value={draft.text}
            onChange={event => edit({ text: event.target.value })}
            onPaste={images.onPaste} onDragOver={images.onDragOver} onDrop={images.onDrop} />
          {!draft.request && project && onOpenConnectors && onOpenProjectConnections
            && (hasLinearIssueLink(draft.text) || unlinkedTickets.some(ticket => ticket.result === 'could_not_check')) &&
            <LinearConnectionNotice key={project.id} projectId={project.id} inventory={connectors}
              onConnect={onOpenConnectors} onSelect={() => onOpenProjectConnections(project)} />}
        </fieldset>
        {/* A body and a foot at every width. The body's row holds the context picks under the text. The
            foot runs from edge to edge of the frame under a rule, and holds "Runs on", the first agent's
            picks and Create at its right end. No pick shortens: the body's row wraps, and a narrow box
            wraps the foot, with Create at the right of the last line. */}
        <div className="factory-start__context">
          <fieldset className="factory-start__pick-group m-0 border-0 p-0" disabled={frozen}>
            <span className="factory-start__project">
              <ProjectPicker projects={projects} project={project}
                onChange={(next: ProjectChoice | null) => { void pickProject(next?.id ?? null); }} />
            </span>
            <Select variant="pill" size="sm" className="factory-start__kind" showLabel={false} value={shownKind ?? NO_KIND}
              ariaLabel={shownKind ? t('startBox.kind') : t('startBox.noKindName')} title={shownKind ? t('startBox.kindLabels.' + shownKind) : t('startBox.noKindName')}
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
          </fieldset>
        </div>
        <div ref={setFoot} className="factory-start__foot" data-keys-out={keysOut ? '' : undefined}>
          {pickSource ? <Tooltip content={pickSource}>{picks}</Tooltip> : picks}
          {pickSource && <span id={sourceId} hidden>{pickSource}</span>}
          {/* The tooltip opens above Create, flush with its right edge, as the board draws it. */}
          {offReason ? <Tooltip content={offReason} side="top" align="end" sideOffset={CREATE_TIP_GAP} alignOffset={CREATE_TIP_SHIFT}>{createButton}</Tooltip>
            : createButton}
          {offReason && <span id={tipId} hidden>{offReason}</span>}
        </div>
      </ComposerFrame>
      {/* Under the box, only what holds in one state, most of it with a button. "Saving image" names
          Create's reason when it is the one, as the signed-out line does. */}
      {savingWords && <p role="status" id={offReason === savingWords ? offReasonId : undefined} className="factory-start__saving">{savingWords}</p>}
      {images.refusals.map(refusal => <div key={refusal.id} role="alert" className="factory-start__refusal">
        <X size={14} aria-hidden="true" /><span>{refusal.text}</span>
      </div>)}
      {/* The board puts the sign-in line 12px further under the box than the column's gap. */}
      {signedOut && offReason ? <SignInLine text={offReason} id={offReasonId} margin="mt-3 mb-0" />
        : offReason && offReason !== savingWords && <p id={offReasonId} className="sr-only" role="status">{offReason}</p>}
      {prRefused && <div role="alert" className="factory-start__refusal">
        <X size={14} aria-hidden="true" /><span>{prRefused.message}</span>
      </div>}
      {unlinkedTickets.length > 0 && <div id={unlinkedId} role="alert" className="factory-start__refusal">
        <X size={14} aria-hidden="true" />
        <div className="factory-start__refusal-lines">
          {TICKET_REF_RESULTS.flatMap(result => unlinkedTickets.filter(ticket => ticket.result === result))
            .map(({ ref, result }) => <span key={ref}>{t('startBox.unlinkedTickets.' + result, { ref })}</span>)}
          <span>{t('startBox.unlinkedTickets.createAgain', { count: unlinkedTickets.length })}</span>
        </div>
      </div>}
      {/* A failed read shows only while Create waits on it: with no opening, or
          with the kind's mode unread. While Cowork's service doesn't answer,
          Factory says it is reconnecting, and the read runs again once the
          service answers. */}
      {resolution.failed && answering && (!draftOpening || modeUnread) && <p role="alert" className="factory-start__picks-failed">{t('startBox.prefillUnavailable')}{' '}
        <Button variant="link" onClick={resolution.retry}>{t('startBox.retry')}</Button></p>}
      {error && <p role="alert">{error}</p>}
      {/* A request with no answer can have made its work item, which the Inbox
          then shows, so only this button gives the box a new draft. */}
      {draft.request && !busy && <div><Button type="button" variant="subtle" size="sm"
        onClick={() => resetDraft(draft.projectId)}>{t('startBox.newDraft')}</Button></div>}
    </div>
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
