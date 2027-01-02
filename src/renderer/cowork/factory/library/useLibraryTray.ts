/*
 * A Library page's tray: its notes and sends from the sidecar, where the
 * reader placed each note on the version it shows, who Send reaches, and the
 * actions the tray and the reader's keys take. A send goes through desktop
 * main (platform/host's factoryTray), which types it into the writer's
 * terminal, or queues it until the writer can take it. So does a Sent row's
 * Retry or Ask again. The actions on a queued send go to desktop main's
 * queue through the window's send queue store.
 */
import { useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import {
  TRAY_RETRY_STATES,
  TRAY_SEND_MAX_NOTES,
  isOneOf,
  TRAY_SENDING_TIMEOUT_SECONDS,
  type TrayAnchor,
  type TrayReopen,
  type TrayIntent,
  type TrayWriterHarness,
  type TrayWriterContext,
  type TrayRecipientKind,
  type TrayNote,
  type TrayNoteList,
  type TrayReason,
  type TrayReturned,
  type TrayRetryNote,
  type TraySendNote,
  type TraySendRow,
  type TraySendState,
} from '../../../../shared/factory-contract';
import type { LibraryFolderOverlap } from '../../../../shared/factory-launch';
import type { SendQueueAction, SendQueueActionOutcome } from '../../../../shared/factory-send-queue';
import {
  TRAY_SEND_REFUSALS, type ScreenBlocker, type TrayReopenOutcome, type TrayRetryOutcome, type TraySendFailure, type TraySendOutcome,
} from '../../../../shared/factory-tray';
import type { NamedLaunchRefusal } from '../launch/LaunchChecks';
import { sharedTranslator } from '../../../lib/i18n';
import { factoryLaunch, factoryTray } from '../../../platform/host';
import { openFactoryAgentPage } from '../agent/agentPage';
import { AskAnswerRefused, postFactoryAnswer } from '../asks/useFactoryAsks';
import { bindTrayReopenDraft, draftToReplace, releaseTrayReopenDraft, releaseTrayReopenDraftsOfPage, reopenDraftText } from './trayReopenDrafts';
import { coordinatorOf } from '../agents/agentsModel';
import { bringCoordinatorForSend, replaceHoldsSends, useCoordinatorOnStart, type SendBring } from '../coordinator/coordinatorOnStart';
import { WorkspaceViewShownContext } from '../workspace/workspaceViewContext';
import { useStartCatalog } from '../start/startCatalog';
import { INACTIVE_SESSION_STATES, type InboxSnapshot } from '../inbox/inboxModel';
import type { useAgentResume } from '../resume/AgentResume';
import { useSendQueueStore } from '../queue/sendQueueStore';
import type { ReaderTray } from './trayReader';
import type { DraftSave } from './traySurface';
import { hasOpenPageEdit, storeOpenPageEdit } from './PageEditor';
import { readRenderedSource } from './renderedSource';
import type { StoredBody } from './usePageSave';
import { THREAD_CHANGED } from './threadModel';
import { useWorktreeAuthority } from '../start/WorktreeCheck';
import {
  folderPaused,
  folderWriter,
  isOpenSend,
  trayAgentName,
  trayRecipient,
  writerSession,
  withFolder,
  type PageWriter,
  type TrayPlacement,
  type TrayPlacements,
  type TrayRecipient,
  placeTray,
} from './trayModel';
import { StaleTrayPreview, previewTray, createTrayNote, listTrayNotes, listTraySends, removeTrayNote, resolveTraySend, takeBackTraySend } from './trayRequests';

/* The window event this window sends after it adds or removes a note, so
   each reader of the page can refresh its notes. */
export const TRAY_NOTES_CHANGED = 'anton:library-tray-notes-changed';

export interface TrayNotesChangedDetail {
  pageId: string;
  /* The tray that made the change, which has already read its notes again. */
  source: string;
}

interface ListState<L> {
  pageId: string;
  data: L | null;
  loadedAt: number | null;
  failed: boolean;
}

export interface TrayList<T> {
  /* The page's rows from the last load that succeeded, with any change
     the tray made since. */
  rows: readonly T[] | null;
  /* When that load answered, in milliseconds since the epoch. */
  loadedAt: number | null;
  /* The load failed and no earlier list stands in for it. */
  failed: boolean;
  reload: () => void;
}

/* Loads one of the page's lists, and loads it again when the page changes,
   the connection comes back, a tray send from the page changed, or another
   pane changed the page's notes. A reload aborts a load still in flight, so
   a list read before a change never lands after it. A failed reload keeps
   the list it has. */
export function useTrayList<L>(pageId: string, load: (pageId: string, signal: AbortSignal) => Promise<L>,
  connected: boolean, changed: number, elsewhere: number, recipientRevision?: string) {
  const [state, setState] = useState<ListState<L>>({ pageId, data: null, loadedAt: null, failed: false });
  if (state.pageId !== pageId) setState({ pageId, data: null, loadedAt: null, failed: false });
  const [attempt, requestAgain] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const controller = new AbortController();
    load(pageId, controller.signal).then(data => {
      if (!controller.signal.aborted) setState({ pageId, data, loadedAt: Date.now(), failed: false });
    }).catch(() => {
      if (controller.signal.aborted) return;
      setState(current => current.pageId === pageId && current.data
        ? current : { pageId, data: null, loadedAt: null, failed: true });
    });
    return () => controller.abort();
  }, [pageId, load, connected, changed, elsewhere, attempt, recipientRevision]);
  const shown = state.pageId === pageId;
  const reload = useCallback(() => {
    setState(current => ({ ...current, failed: false }));
    requestAgain();
  }, []);
  return {
    data: shown ? state.data : null,
    loadedAt: shown ? state.loadedAt : null,
    failed: shown && state.failed,
    reload,
    /* Changes `forPage`'s list, if the tray still shows that page. */
    change: (forPage: string, update: (data: L) => L) => {
      setState(current => current.pageId === forPage && current.data ? { ...current, data: update(current.data) } : current);
    },
  };
}

export type TrayTab = 'notes' | 'sent';

/* Why the page's notes are in the tray after a send: the answer of a send
   this window made, or, after a reload, the reason the notes list gives for
   the page's latest return. A failed send may have left its notes with the
   sidecar in a `sending` send, and a typed send may never reach a prompt.
   The sidecar's sweep returns either at the first list read 120 s after its
   last change: the tray's read 121 s after it, or the read once Cowork
   reconnects. A returned send's `screen` names what desktop main's screen
   check saw in the writer's tab when it held the send with
   `input_not_clear` (TraySendOutcome's `screen`), and is null otherwise:
   for any other reason, for a hold of the key counter or the sidecar, for an
   input that held text, and for a reason the notes list gives, since the
   sidecar stores no detail. `stopped` says Cowork's Stop for the writer cut
   the typing short (the detail `stopped`), and `leftover` that some of
   Cowork's words may still sit in the writer's input. `otherWords` says the
   screen check stopped the typing, with no blocker, because the writer's
   input didn't hold what Cowork had typed so far, as when Claude Code puts
   a prompt a hook blocked back into it, or never showed all of it before
   Enter, so Cowork pressed no Enter (claude-screen.ts's readBoxWritten).
   All three are false for a reason the notes list gives. */
export type TrayNotice =
  | {
    kind: 'returned';
    reason: TrayReason;
    agent: string | null;
    source: 'send' | 'list';
    draftSessionId?: string;
    screen: ScreenBlocker | null;
    stopped: boolean;
    leftover: boolean;
    otherWords: boolean;
  }
  | { kind: 'failed'; failure: TraySendFailure };

/* Why an open edit of the page kept a send back: its draft clashes with
   someone else's version (`pageClash`), such a version can't join the draft
   yet (`pageNewer`), or the page didn't save (`pageUnsaved`). What goes to an
   agent quotes a version that holds the user's words. */
export const STORE_FAILURES = ['pageClash', 'pageNewer', 'pageUnsaved'] as const;
export type StoreFailure = (typeof STORE_FAILURES)[number];

const STORE_FAILURE_OF: Record<Exclude<DraftSave, 'saved'>, StoreFailure> = {
  clash: 'pageClash', newer: 'pageNewer', failed: 'pageUnsaved',
};

/* A version of the page as its open edit stored it, and what its rendered
   text needs beside the body. */
interface StoredText extends StoredBody {
  attachmentName?: string;
}

/* The page's newest stored text once its open edit saved, with any newer
   version that was on its way into the draft, null when no edit of it is open,
   or why the edit's words aren't stored. */
export async function storeForSend(pageId: string): Promise<StoredText | null | StoreFailure> {
  const edit = await storeOpenPageEdit(pageId);
  if (!edit) return null;
  if (edit.save === 'saved') return edit.stored && { ...edit.stored, attachmentName: edit.attachmentName };
  return STORE_FAILURE_OF[edit.save];
}

/* What the tray couldn't do. Send to a coordinator that isn't running
   keeps the notes in the tray when its start didn't go (`coordinator`),
   when the started coordinator didn't show in time (`coordinatorStarting`),
   or when a Replace card holds sends to it (`coordinatorReplacing`). A
   StoreFailure held the send back from an edit of the page, and
   `wordsChanged` means that edit no longer holds any note's words. */
export type TrayFailure = StoreFailure | 'wordsChanged' | 'save' | 'remove' | 'resolve' | 'takeBack' | 'coordinator' | 'coordinatorStarting' | 'coordinatorReplacing';

/* The tray's failure for a send's bring that didn't come to `ready`. */
export function bringFailure(bring: Exclude<SendBring, 'ready'>): TrayFailure {
  return bring === 'starting' ? 'coordinatorStarting' : bring === 'replacing' ? 'coordinatorReplacing' : 'coordinator';
}

/* Why a Codex tab writer's Reopen stopped before it used the go: its
   Codex doesn't trust Cowork's hooks, lists none of them, or couldn't say. */
export const TRAY_HOOKS_REFUSALS = ['hooks_untrusted', 'hooks_not_listed', 'hooks_unread'] as const;
export type TrayHooksRefusal = (typeof TRAY_HOOKS_REFUSALS)[number];

/* Why a Sent row's last Retry, Ask again or Reopen didn't go: `unavailable`
   for one that may go if tried again, and `refused` for a send the sidecar
   takes no retry of any more (`not_retryable`), whose row offers no Retry
   after it, or no reopen (the go's `moved_on`, an ask the go's route no
   longer knows, or the reopen's `reopen_unavailable`, `go_used` or
   `branch_not_held`). `anton_too_old`: the sidecar's Anton can't run the
   reopened writer. `window_proof_required`: the go's route refused the
   window's proof, so no go was recorded, and the row says why and keeps
   Reopen. A TrayHooksRefusal: the row says to trust Cowork's hooks in
   Codex's /hooks and Reopen again. `overlap`: a Library folder over one of
   the writer's agent config folders stopped its Reopen, and the row names
   both folders, as the agent's page does, so the user can move the config
   folder and try again. `refusal`: an extra folder or a skill stopped its
   Reopen, or the reopen send route refused a skill before it wrote
   anything, and the row names it with the agent page's words and keeps
   Reopen. A StoreFailure held it back from an edit of the page. */
export type TrayRetryError =
  | StoreFailure | 'unavailable' | 'refused' | 'coordinator' | 'coordinator_starting' | 'coordinator_replacing' | 'checkout_unavailable' | 'anton_too_old' | 'window_proof_required' | TrayHooksRefusal
  | { readonly overlap: LibraryFolderOverlap } | { readonly refusal: NamedLaunchRefusal };

/* A Sent row's alert for a bring that didn't come to `ready`: the
   coordinator didn't start, is still starting, or a Replace card holds it. */
function bringRetryError(bring: Exclude<SendBring, 'ready'>): TrayRetryError {
  return bring === 'starting' ? 'coordinator_starting' : bring === 'replacing' ? 'coordinator_replacing' : 'coordinator';
}

/* The row's alert for what a Reopen came to, or null for one that went or
   whose row's own lines say what happened, as `transcript_missing`. */
function reopenError(outcome: TrayReopenOutcome | { readonly kind: 'composer' }): TrayRetryError | null {
  if (outcome.kind === 'reopen_refused') {
    if (outcome.reason === 'checkout_unavailable') return outcome.reason;
    /* The reopen send route refuses a skill before it writes anything, so
       the go stays unused for the next Reopen. */
    return outcome.reason === 'skill_unavailable' || outcome.reason === 'team_sources_unreadable'
      ? { refusal: { code: 'go_refused', go: outcome.reason } } : 'refused';
  }
  if (outcome.kind === 'not_retryable') return 'refused';
  if (outcome.kind === 'failed') return 'unavailable';
  if (outcome.kind !== 'not_reopened') return null;
  switch (outcome.reason) {
    case 'library_folder_overlaps_config':
      return { overlap: outcome.overlap };
    case 'extra_folder_unavailable':
      return { refusal: outcome.folder === null ? { code: 'go_refused', go: outcome.reason } : { code: outcome.reason, folder: outcome.folder } };
    case 'skill_unavailable':
      return { refusal: outcome.skill === null ? { code: 'go_refused', go: outcome.reason } : { code: outcome.reason, skill: outcome.skill } };
    case 'skill_missing':
    case 'skill_cycle':
      return { refusal: { code: 'go_refused', go: outcome.reason, slug: outcome.slug, chain: outcome.chain } };
    case 'team_sources_unreadable':
      return { refusal: { code: 'go_refused', go: outcome.reason } };
    case 'hooks_untrusted':
    case 'hooks_not_listed':
    case 'hooks_unread':
      return outcome.reason;
    default:
      return 'unavailable';
  }
}

/* The row's alert for a go its route refused: a 409 (`moved_on`, the ask's
   state, or `anton_too_old`), a window whose proof it refused, or an ask it
   no longer knows. */
function goError(cause: unknown): TrayRetryError {
  if (!(cause instanceof AskAnswerRefused)) return 'unavailable';
  if (cause.status === 409 && cause.detail === 'checkout_unavailable') return cause.detail;
  if (cause.status === 409) return cause.detail === 'anton_too_old' ? 'anton_too_old' : 'refused';
  if (cause.status === 403 && cause.detail === 'window_proof_required') return 'window_proof_required';
  return cause.status === 404 ? 'refused' : 'unavailable';
}

/* The answer of the latest send this window made from a page. The tray
   keeps one per page, so an answer that lands after the user left the page
   shows when they come back. */
interface SendAnswer {
  /* Why the notes are in the tray, or null for a send in flight or typed. */
  notice: TrayNotice | null;
  /* The send that came back, or null when the sidecar made none, or the
     send is in flight or typed. */
  sendId: string | null;
  /* The send whose return the notes list named when this send started. */
  replaced: string | null;
  /* The notes the send took. */
  noteIds: ReadonlySet<string>;
}

/* Whether the sends list shows the answer's send past the return the
   answer names: in any state but `sending` or `queued`, unless it is that
   same return. A send that waits in desktop main's queue may still come
   back, as with `tab_gone`, so it hasn't moved on.
   The sends list holds a returned send while its notes are back in the tray
   (`list_sends` in cowork-server's cowork/factory/tray.py), so a send it
   holds `returned` for the answer's own reason hasn't moved on, and one
   returned for another reason, as by Back to tray, has. A list read before
   the answer can hold the send only as `sending`. */
function movedOn(send: TraySendRow, notice: TrayNotice): boolean {
  if (send.state === 'sending' || send.state === 'queued') return false;
  return !(send.state === 'returned' && notice.kind === 'returned' && send.reason === notice.reason);
}

/* Whether the page's answer still says why notes are in the tray. It goes
   once the sends list shows its send moved on from its return (movedOn).
   Otherwise the answer stands while one of its notes is in the tray. A
   failed send's notes may wait in a `sending` send until its sweep, so a
   failed answer also stands while the page has a `sending` send, or while
   its sends haven't loaded. A `queued` send doesn't count: its notes wait in
   desktop main's queue, which the Sent tab shows, and no sweep brings them
   back. */
function answerStands({ notice, sendId, noteIds }: SendAnswer, notes: readonly TrayNote[] | null,
  sends: readonly TraySendRow[] | null): boolean {
  if (notice === null) return false;
  if (sendId !== null && sends?.some(send => send.send_id === sendId && movedOn(send, notice))) return false;
  if (notes?.some(note => noteIds.has(note.note_id))) return true;
  return notice.kind === 'failed' && (sends === null || sends.some(send => send.state === 'sending'));
}

/* The notes a stale_passage answer named, with the version they were
   resolved on. They stay marked until the reader places them on a newer one. */
interface StaleNotes {
  version: number;
  ids: ReadonlySet<string>;
}

/* A note being saved, or one whose save failed, with the request_id it
   saves under until a save succeeds. */
interface PendingSave {
  requestId: string;
  /* The save in flight, or null after it failed. */
  saving: Promise<boolean> | null;
}

/* One key per note the user asked to save: the same page, passage and words.
   The words keep a note's save apart from a highlight's on the same passage. */
function saveKey(pageId: string, anchor: TrayAnchor, note: string | null): string {
  return JSON.stringify([pageId, anchor.version, anchor.block_line, anchor.quote, anchor.end_quote, anchor.prefix,
    anchor.suffix, note]);
}

/* The sends the sidecar's sweep returns with `not_delivered`
   TRAY_SENDING_TIMEOUT_SECONDS after their last change, on the next list
   read (`_return_lost_sends` in cowork-server's cowork/factory/tray.py): one
   still `sending`. A typed send no prompt holds moves to `needs_attention`
   by the sidecar's own check, which its `tray_send.changed` event brings,
   and a `queued` send isn't swept: its clock starts only once desktop main
   releases it and it moves to `sending`. */
const SWEPT_STATES: ReadonlySet<TraySendState> = new Set<TraySendState>(['sending']);
/* The tray reads its lists again 1 s after a swept send is due. */
const TRAY_SWEEP_RELOAD_MS = TRAY_SENDING_TIMEOUT_SECONDS * 1_000 + 1_000;
/* A list read past that time leaves the send as it was when the sidecar's
   sweep found the writer lock busy, so the tray reads them again this often
   until the send comes back or moves on. */
const TRAY_SWEEP_RETRY_MS = 10_000;

/* When the first of the page's swept sends is due for that read, or null. */
function sweepDue(sends: readonly TraySendRow[] | null): number | null {
  const due = (sends ?? []).filter(send => SWEPT_STATES.has(send.state))
    .map(send => Date.parse(send.updated_at) + TRAY_SWEEP_RELOAD_MS).filter(Number.isFinite);
  return due.length > 0 ? Math.min(...due) : null;
}

/* What desktop main's screen check saw when it held a send with
   `input_not_clear`, or null for any other answer. */
function screenHold(outcome: Extract<TraySendOutcome, { kind: 'returned' }>): ScreenBlocker | null {
  return outcome.reason === 'input_not_clear' && outcome.detail === 'screen' ? outcome.screen ?? null : null;
}

/* Whether desktop main's screen check stopped the typing part way because
   the input didn't hold what Cowork had typed so far: `input_not_clear` with
   the detail `screen`, no blocker and `leftover`. A screen that held the
   send before the first write leaves nothing of Cowork's, and one that
   blocked it names its blocker. */
function typedOver(outcome: Extract<TraySendOutcome, { kind: 'returned' }>): boolean {
  return outcome.reason === 'input_not_clear' && outcome.detail === 'screen' && outcome.screen === undefined
    && outcome.leftover === true;
}

/* Whether a Send to the coordinator moved the send, so it no longer waits
   on its writer's reopen. A failure or a refusal leaves it where it was,
   and so does a 422 refusal of the move other than `stale_passage`, which
   returns the send to the tray. A Codex · MindsHub coordinator's
   `queue_full` or `engine_unavailable` can also come after the move, and a
   failure can too. The next read of the page's sends then no longer lists
   the send as Proposed, which releases it (releaseTrayReopenDraftsOfPage). */
function movedSend(outcome: TrayRetryOutcome): boolean {
  if (outcome.kind === 'failed' || outcome.kind === 'not_retryable') return false;
  return !(outcome.kind === 'returned' && outcome.reason !== 'stale_passage' && isOneOf(TRAY_SEND_REFUSALS, outcome.reason));
}

/* Why a returned send's notes are in the tray, from its answer. */
function returnedNotice(outcome: Extract<TraySendOutcome, { kind: 'returned' }>): TrayNotice {
  return {
    kind: 'returned', reason: outcome.reason, agent: outcome.agentName, source: 'send', draftSessionId: outcome.draftSessionId, screen: screenHold(outcome),
    stopped: outcome.detail === 'stopped', leftover: outcome.leftover === true, otherWords: typedOver(outcome),
  };
}

/* Whether factory-m0 still holds the writer's input for its branch's
   folder, read at Send. A read that fails reads as no pause, since desktop
   main reads the folder's authority again before it types. */
async function stillPaused(sessionId: string): Promise<boolean> {
  try {
    return folderPaused(await factoryLaunch.worktreeAuthority(sessionId));
  } catch {
    return false;
  }
}

/* What the tray shows for its page that no list holds. `refusedTakeBack` is
   the send of the last Back to tray that failed. `retryErrors` holds each
   Sent row's last Retry or Ask again that didn't go. */
interface PageState {
  to: TrayRecipientKind | null;
  intent: TrayIntent;
  summary: string;
  pageId: string;
  tab: TrayTab;
  placements: TrayPlacements | null;
  failure: TrayFailure | null;
  refusedTakeBack: string | null;
  busy: ReadonlySet<string>;
  retryErrors: ReadonlyMap<string, TrayRetryError>;
}

function freshPage(pageId: string): PageState {
  return { pageId, to: null, intent: 'discuss', summary: '', tab: 'notes', placements: null, failure: null, refusedTakeBack: null, busy: new Set(), retryErrors: new Map() };
}

/* Whether a failed Back to tray's send came back anyway, as the sends list
   shows it now. The sidecar refuses Back to tray with send_not_open once a
   key, a restore or a stop returned the send, and a lost answer may hide a
   Back to tray that went through. The Sent tab's list holds a returned send
   as returned, and leaves it out once its notes left the tray again, so a
   send it no longer lists, or lists as returned, came back. A resolved send
   didn't, and one it still lists as open didn't yet. */
function cameBack(sendId: string, sends: readonly TraySendRow[] | null): boolean {
  if (sends === null) return false;
  const row = sends.find(send => send.send_id === sendId);
  return !row || row.state === 'returned';
}

/* Whether the user's Retry or Ask again can type the send again. */
export function retryable(send: TraySendRow): boolean {
  return (TRAY_RETRY_STATES as readonly TraySendState[]).includes(send.state);
}

function isPlaced(placement: TrayPlacement | undefined): boolean {
  return placement?.outcome === 'found' || placement?.outcome === 'moved';
}

/* A send's notes the reader found on the version it shows, which its Retry
   carries; none while the reader shows another page. */
function foundAgain(send: TraySendRow, placements: TrayPlacements | null): TrayRetryNote[] {
  if (!placements || placements.pageId !== send.page_id) return [];
  return (send.passages ?? []).flatMap(passage => {
    const line = placements.sent.get(passage.note_id);
    return line === undefined ? [] : [{ note_id: passage.note_id, resolved_version: placements.version, line }];
  });
}

/* The notes Send sends, each with the number the Notes tab shows it under:
   its place in the tray, counted from 1. */
function numberedBatch(rows: readonly TrayNote[], sendable: readonly TrayNote[], placements: TrayPlacements): TraySendNote[] {
  const numbers = new Map(rows.map((note, index) => [note.note_id, index + 1]));
  return sendable.slice(0, TRAY_SEND_MAX_NOTES).map(note => {
    const placed = placements.byNote.get(note.note_id) as Extract<TrayPlacement, { line: number }>;
    return { note_id: note.note_id, resolved_version: placements.version, line: placed.line, number: numbers.get(note.note_id)! };
  });
}

export interface LibraryTray {
  tab: TrayTab;
  setTab: (tab: TrayTab) => void;
  notes: TrayList<TrayNote>;
  sends: TrayList<TraySendRow>;
  noteCount: number;
  /* Whether the Sent tab lists the send among the open ones. */
  listsAsOpen: (send: TraySendRow) => boolean;
  /* The return the Sent tab may list the send with, or null for a send
     that hasn't come back. */
  returnOf: (send: TraySendRow) => TrayReason | null;
  /* Who Send reaches, named from the notes list once it answers. */
  recipient: TrayRecipient;
  writer: TrayRecipient;
  writerUnavailable: boolean;
  writerHarness?: TrayWriterHarness;
  coordinatorHarness?: TrayWriterHarness;
  coordinator: TrayRecipient;
  /* The project's coordinator isn't running: the project has none, or it
     stopped or failed and its process ended. A send to it starts it first
     (startCoordinator), and the send waits in its queue until it's ready. */
  coordinatorOff: boolean;
  /* The coordinator's Replace card is past its offer, so this page sends
     the coordinator nothing and starts nothing until the user finishes the
     card on the coordinator's page. */
  coordinatorReplacing: boolean;
  /* A send from this page is starting the coordinator. */
  startingCoordinator: boolean;
  /* Starts the coordinator for a send to it. `ready` once it runs or is on
     its way; otherwise the caller says why where the user sent from. */
  startCoordinator: () => Promise<SendBring>;
  /* Whether a click on the send's row resumes the send's own coordinator,
     which stopped or failed and whose process ended. */
  resumesCoordinatorOf: (send: TraySendRow) => boolean;
  /* Whether the send's own coordinator is gone, so a queue that waits for it
     never types the send: the read answered with another coordinator, or
     none. */
  coordinatorGoneFor: (send: TraySendRow) => boolean;
  /* A queued send's Start coordinator: resumes its coordinator, whose queue
     then types the send once the tab takes input. */
  startCoordinatorFor: (sendId: string) => Promise<void>;
  to: TrayRecipientKind;
  intent: TrayIntent;
  summary: string;
  setTo: (value: TrayRecipientKind) => void;
  setIntent: (value: TrayIntent) => void;
  setSummary: (value: string) => void;
  oversize: { length: number; limit: number } | null;
  previewFailed: boolean;
  retryPreview: () => void;
  /* Where the reader placed each note on the version it shows. */
  placement: (noteId: string) => TrayPlacement | undefined;
  isStale: (noteId: string) => boolean;
  /* The notes Send would send: each one the reader found on the version it shows. */
  sendable: TrayNote[];
  /* A send from this page is in flight. */
  sending: boolean;
  /* The notes that send carries, empty while none is in flight. */
  sendingNotes: ReadonlySet<string>;
  notice: TrayNotice | null;
  /* The return the notes list names, while the Notes tab shows its reason. */
  listedReturn: TrayReturned | null;
  failure: TrayFailure | null;
  busy: ReadonlySet<string>;
  /* False while Cowork reconnects: Send, Cmd+Enter, h, n and Remove wait. */
  connected: boolean;
  canSend: boolean;
  /* Resolves the send's answer, or null when no send started. */
  send: (sendAnyway?: boolean) => Promise<TraySendOutcome | null>;
  /* Each resolves true once the sidecar made the change. */
  remove: (noteId: string) => Promise<boolean>;
  resolve: (sendId: string) => Promise<boolean>;
  /* Back to tray: the send's notes come back to the tray, and the tray
     shows the Notes tab. */
  takeBack: (sendId: string) => Promise<boolean>;
  /* A Sent row's Retry (`needs_attention`) or Ask again
     (`finished_unanswered`), through desktop main. Resolves its answer, or
     null when no retry started. */
  canTransfer: (send: TraySendRow) => boolean;
  retry: (sendId: string, transfer?: boolean) => Promise<TrayRetryOutcome | null>;
  /* A Proposed send's Reopen: records the user's go, then reopens a Claude
     Code or Codex tab writer through desktop main, or opens a Codex ·
     MindsHub or Anton writer on its Chat with the notes in its composer.
     Resolves desktop main's outcome, `composer` for a Chat, or null when
     nothing went. `confirmReplace` asks before the notes replace a draft of
     the user's own in that composer; a No leaves everything as it was. */
  reopen: (sendId: string, confirmReplace: (title: string) => Promise<boolean>) => Promise<TrayReopenOutcome | { readonly kind: 'composer' | 'cancelled' } | null>;
  /* Why the send's last Retry or Ask again didn't go, if it didn't. */
  retryError: (sendId: string) => TrayRetryError | undefined;
  /* An action on a queued send. Remove brings its notes back to the tray
     with `removed_by_user`, and the tray shows the Notes tab. */
  queueAct: (action: SendQueueAction) => Promise<SendQueueActionOutcome>;
  /* What the reader's tray takes, but for ], which the page's right panel
     answers. */
  reader: Omit<ReaderTray, 'onToggle'>;
}

interface UseLibraryTrayOptions {
  requestResume: ReturnType<typeof useAgentResume>['requestResume'];
  pageId: string;
  connected: boolean;
  /* Counts the page's `tray_send.changed` events. */
  changed: number;
  projectId: string;
  /* The page record's writer, which names the writer until the notes list answers. */
  pageWriter: PageWriter;
  writerContext?: TrayWriterContext | null;
  /* The Inbox's snapshot, which holds the writer's state. */
  snapshot: InboxSnapshot | null;
  /* A send came back `stale_passage`: the page reads its head again. */
  onStalePage: () => void;
  /* Whether the page's right panel shows, whose Comments and notes card
     holds the tray. The page owns it. */
  panelOpen: boolean;
  /* Asks the page to show its right panel: a send's outcome and a highlight
     that failed to save need the user's eye there. */
  onShowPanel: () => void;
}

export function useLibraryTray({
  pageId, projectId, connected, changed, pageWriter, writerContext, snapshot, onStalePage, requestResume, panelOpen, onShowPanel,
}: UseLibraryTrayOptions): LibraryTray {
  const source = useId();
  const [elsewhere, changedElsewhere] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const onChanged = (event: Event) => {
      const detail = (event as CustomEvent<TrayNotesChangedDetail>).detail;
      if (detail?.pageId === pageId && detail.source !== source) changedElsewhere();
    };
    window.addEventListener(TRAY_NOTES_CHANGED, onChanged);
    return () => window.removeEventListener(TRAY_NOTES_CHANGED, onChanged);
  }, [pageId, source]);
  /* The sends list follows a note change too, since it holds a returned
     send only while its notes are in the tray. */
  const projectCoordinator = snapshot && coordinatorOf(snapshot.sessions, projectId);
  const coordinatorRevision = projectCoordinator && projectCoordinator.group !== 'ended' ? projectCoordinator.session_id : undefined;
  const notesList = useTrayList<TrayNoteList>(pageId, listTrayNotes, connected, changed, elsewhere, coordinatorRevision);
  const sendsList = useTrayList<readonly TraySendRow[]>(pageId, listTraySends, connected, changed, elsewhere);
  const notes: TrayList<TrayNote> = {
    rows: notesList.data?.notes ?? null, loadedAt: notesList.loadedAt, failed: notesList.failed, reload: notesList.reload,
  };
  const sends: TrayList<TraySendRow> = {
    rows: sendsList.data, loadedAt: sendsList.loadedAt, failed: sendsList.failed, reload: sendsList.reload,
  };
  const changeNotes = (forPage: string, update: (rows: readonly TrayNote[]) => readonly TrayNote[]) =>
    notesList.change(forPage, list => ({ ...list, notes: update(list.notes) }));

  const [page, setPage] = useState<PageState>(() => freshPage(pageId));
  if (page.pageId !== pageId) setPage(freshPage(pageId));
  const current = page.pageId === pageId ? page : freshPage(pageId);
  const update = (forPage: string, change: Partial<Omit<PageState, 'pageId'>> | ((state: PageState) => Partial<PageState>)) => {
    setPage(state => state.pageId === forPage ? { ...state, ...(typeof change === 'function' ? change(state) : change) } : state);
  };
  const [answers, setAnswers] = useState<ReadonlyMap<string, SendAnswer>>(new Map());
  const answer = (forPage: string, value: SendAnswer) => setAnswers(map => new Map(map).set(forPage, value));
  const [staleNotes, setStaleNotes] = useState<ReadonlyMap<string, StaleNotes>>(new Map());
  const markStale = useCallback((forPage: string, version: number, named: readonly string[]) => {
    setStaleNotes(map => {
      const prior = map.get(forPage);
      const ids = prior?.version === version ? [...prior.ids, ...named] : named;
      return new Map(map).set(forPage, { version, ids: new Set(ids) });
    });
  }, []);
  /* The pages with a send in flight. The ref, read and written in the same
     call, stops a second Send that fires before the tray renders again. */
  const inFlight = useRef(new Set<string>());
  const retrying = useRef(new Set<string>());
  const [sendingPages, setSendingPages] = useState<ReadonlySet<string>>(new Set());
  /* By saveKey, for as long as the tray is mounted. A second h or Highlight
     on a passage that is still saving joins that save, and a save again
     after a failure keeps its request_id, so the sidecar answers the note a
     lost answer made, never a second one, even once a notes list showed that
     note. The sidecar makes a new note for a repeated request_id whose note
     left the tray (cowork-server's create_note), so a save again after a
     send took the note makes a new one. */
  const pendingSaves = useRef(new Map<string, PendingSave>());
  const queue = useSendQueueStore();

  const { reload: reloadNotes } = notesList;
  const { reload: reloadSends } = sendsList;
  const due = sweepDue(sends.rows);
  /* Counts the sweep's reads, so each one sets the next timer even when the
     send's due time stays the same. */
  const [sweepReads, sweepRead] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (due === null) return;
    const wait = due - Date.now();
    const timer = window.setTimeout(() => {
      reloadNotes();
      reloadSends();
      sweepRead();
    }, wait > 0 ? wait : TRAY_SWEEP_RETRY_MS);
    return () => window.clearTimeout(timer);
  }, [pageId, due, sweepReads, reloadNotes, reloadSends]);

  /* Requests outlive neither the page component nor a send's page. */
  const controller = useRef<AbortController | null>(null);
  useEffect(() => {
    controller.current = new AbortController();
    return () => controller.current?.abort();
  }, []);
  const signal = () => controller.current?.signal ?? AbortSignal.abort();

  /* While the tray shows, it reads the folder authority of a writer that
     writes code, so a Send to a writer factory-m0 paused holds its notes,
     as the writer's own tab takes no input. */
  const listedWriter = trayRecipient(pageWriter, notesList.data === null ? undefined : notesList.data.writer, snapshot, writerContext === 'ended');
  const coordinator = trayRecipient({ sessionId: null, label: null }, notesList.data?.coordinator ?? null, snapshot);
  const closedReopen = notesList.data?.writer?.closed_item_reopen === true;
  const writer = closedReopen && listedWriter.kind === 'writer' ? { ...listedWriter, state: 'tab_gone' as const } : listedWriter;
  const writerGone = writer.kind === 'none' || notesList.data?.writer === null;
  const to = (current.to === 'writer' && writerGone ? null : current.to)
    ?? (writerGone || (listedWriter.kind === 'writer' && listedWriter.state === 'tab_gone') || writerContext === 'ended' ? 'coordinator' : 'writer');
  const listedRecipient = to === 'writer' ? writer : coordinator;
  const proposing = to === 'writer' && closedReopen;
  const folder = useWorktreeAuthority(panelOpen && !proposing ? folderWriter(listedRecipient, snapshot) : null);
  const recipient = proposing ? writer : withFolder(listedRecipient, snapshot, folder.call);
  /* A coordinator that isn't running takes a send only once a click starts
     it. The read is the Start box's, in a shell that runs Claude Code tabs;
     elsewhere a project with no coordinator keeps Send off. A page the
     workspace keeps mounted while another shows reads nothing, and reads
     again once it shows. It reads again, too, when the snapshot's
     coordinator comes to rest or leaves it, so a coordinator that stops or
     fails while the page shows brings the notice and the queued send's
     Resume without a focus. */
  const catalog = useStartCatalog();
  const shown = useContext(WorkspaceViewShownContext);
  const coordinatorRest = projectCoordinator
    ? `${projectCoordinator.session_id}:${projectCoordinator.state !== null && INACTIVE_SESSION_STATES.has(projectCoordinator.state)}` : null;
  const coordinatorOnStart = useCoordinatorOnStart(shown ? projectId : null, coordinatorRest);
  const coordinatorReplacing = replaceHoldsSends(coordinatorOnStart.read?.lifecycle);
  const coordinatorOff = !coordinatorReplacing && (coordinatorOnStart.read?.step ?? null) !== null;
  const startsCoordinator = to === 'coordinator' && coordinatorOff;
  /* How many starts each page has running: a tray Send and a thread's Reply
     can start the coordinator at the same time. */
  const [startingPages, setStartingPages] = useState<ReadonlyMap<string, number>>(new Map());
  const writerId = recipient.kind === 'writer' ? recipient.sessionId : null;
  const host = useRef({ onStalePage, onShowPanel, pageId, connected, writerId });
  useLayoutEffect(() => { host.current = { onStalePage, onShowPanel, pageId, connected, writerId }; });
  const stillShown = (forPage: string) => host.current.pageId === forPage;
  const pageAnswer = answers.get(pageId) ?? null;
  const placements = current.placements?.pageId === pageId ? current.placements : null;
  const placement = (noteId: string) => placements?.byNote.get(noteId);
  const stale = staleNotes.get(pageId) ?? null;
  const isStale = (noteId: string) => Boolean(stale && placements && placements.version <= stale.version && stale.ids.has(noteId));
  const sendable = (notes.rows ?? []).filter(note => {
    return isPlaced(placement(note.note_id)) && !isStale(note.note_id);
  });
  const noteCount = notes.rows?.length ?? 0;
  const destination = to === 'writer' ? notesList.data?.writer : notesList.data?.coordinator;
  const codex = destination?.harness === 'codex_tab' || destination?.harness === 'codex_engine';
  const selection = { to, intent: current.intent, summary: current.summary.trim() || null };
  const previewBody = connected && codex && placements && sendable.length > 0 ? JSON.stringify({
    page_id: pageId, ...selection, notes: numberedBatch(notes.rows ?? NO_NOTES, sendable, placements),
  }) : null;
  const [preview, setPreview] = useState<{ key: string; length: number; limit: number | null } | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewAttempt, retryPreview] = useReducer((n: number) => n + 1, 0);
  // A changed note can have the same id and location. Refresh its measurement
  // along with the list that supplied the note text.
  const previewVersion = placements?.version;
  const previewKey = previewBody === null ? null : JSON.stringify([previewBody, notes.loadedAt, destination?.session_id, destination?.harness]);
  useEffect(() => {
    if (!previewBody || !previewKey) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      previewTray(previewBody, controller.signal).then(size => {
        if (!controller.signal.aborted) {
          setPreview({ key: previewKey, ...size });
          setPreviewError(null);
        }
      }).catch(error => {
        if (controller.signal.aborted) return;
        setPreviewError(previewKey);
        if (error instanceof StaleTrayPreview && previewVersion !== undefined) {
          markStale(pageId, previewVersion, error.noteIds);
          host.current.onStalePage();
        }
      });
    }, 100);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [previewBody, previewKey, previewAttempt, pageId, previewVersion, markStale]);
  const size = preview && preview.key === previewKey ? preview : null;
  const oversize = size && size.limit !== null && size.length > size.limit ? { length: size.length, limit: size.limit } : null;
  const previewFailed = previewKey !== null && previewError === previewKey;
  const canSend = !(to === 'coordinator' && coordinatorReplacing) && (recipient.kind === 'writer' || startsCoordinator)
    && (!previewKey || Boolean(size && !oversize && !previewFailed));
  const sending = sendingPages.has(pageId);
  const sendingNotes = sending ? pageAnswer?.noteIds ?? NO_NOTE_IDS : NO_NOTE_IDS;
  /* The notes list names the page's latest return that gave back a note
     still in the tray. Its reason shows while the tray holds notes and no
     send from the page is in flight, unless this window's latest send from
     the page is that return, or started while the list named it. This
     window's own answer shows only while it stands. */
  const returned = notesList.data?.returned ?? null;
  const listed: TrayReturned | null = returned && noteCount > 0 && !sending
    && (!pageAnswer || (returned.send_id !== pageAnswer.sendId && returned.send_id !== pageAnswer.replaced)) ? returned : null;
  /* The sends list holds a returned send while its notes are back in the
     tray and no newer send carries them, but a sends read that failed after
     the return keeps the list from before it, where the send was still open.
     So while the tray shows the return the notes list names, the Sent tab
     leaves that send out of its open rows, lists and counts it once with
     that return, and never shows it twice. Once the tray hides that return,
     the send lists as the sends list holds it: a notes read that failed
     after the sidecar read the send again still names the return, and the
     send must not drop out. */
  const listsAsOpen = (send: TraySendRow) => isOpenSend(send) && send.send_id !== listed?.send_id;
  const returnOf = (send: TraySendRow): TrayReason | null => {
    if (send.state === 'returned') return send.reason;
    return send.send_id === listed?.send_id ? listed.reason : null;
  };
  const listedReturnId = listed?.send_id;
  const readerSends = useMemo(() => sendsList.data?.filter(send =>
    send.state !== 'returned' && send.send_id !== listedReturnId), [sendsList.data, listedReturnId]);
  /* A send the sidecar moved on from Proposed, by a reopen elsewhere, a
     launch end, a sweep or a Send to the coordinator, takes its notes out of
     its writer's composer once a read of the page's sends no longer lists
     it as Proposed. */
  useEffect(() => {
    if (sendsList.data) releaseTrayReopenDraftsOfPage(pageId, sendsList.data);
  }, [pageId, sendsList.data]);
  /* A refused Back to tray's alert goes once the send came back, as the
     sends list or the return the tray shows says. */
  const failure = current.failure === 'takeBack' && current.refusedTakeBack !== null
    && (cameBack(current.refusedTakeBack, sends.rows) || listed?.send_id === current.refusedTakeBack) ? null : current.failure;
  const notice: TrayNotice | null = listed
    ? {
      kind: 'returned', reason: listed.reason, agent: listed.agent_name, source: 'list', screen: null, stopped: false, leftover: false,
      otherWords: false,
    }
    : pageAnswer && answerStands(pageAnswer, notes.rows, sends.rows) ? pageAnswer.notice : null;

  /* Reads the notes again after this window changed them, and tells any other
     pane on the same page to do the same. */
  function notesChanged(forPage: string) {
    if (stillShown(forPage)) notes.reload();
    window.dispatchEvent(new CustomEvent<TrayNotesChangedDetail>(TRAY_NOTES_CHANGED, { detail: { pageId: forPage, source } }));
  }

  async function save(forPage: string, anchor: TrayAnchor, note: string | null, requestId: string): Promise<boolean> {
    try {
      const saved = await createTrayNote({ page_id: forPage, anchor, note, request_id: requestId }, signal());
      changeNotes(forPage, rows => rows.some(row => row.note_id === saved.note_id) ? rows : [...rows, saved]);
      update(forPage, { failure: null });
      notesChanged(forPage);
      return true;
    } catch {
      update(forPage, { failure: 'save' });
      return false;
    }
  }

  function create(anchor: TrayAnchor, note: string | null): Promise<boolean> {
    const forPage = pageId;
    const key = saveKey(forPage, anchor, note);
    const pending = pendingSaves.current.get(key);
    if (pending?.saving) return pending.saving;
    const requestId = pending?.requestId ?? crypto.randomUUID();
    const saving = save(forPage, anchor, note, requestId).then(saved => {
      if (saved) pendingSaves.current.delete(key);
      else pendingSaves.current.set(key, { requestId, saving: null });
      return saved;
    });
    pendingSaves.current.set(key, { requestId, saving });
    return saving;
  }

  async function remove(noteId: string): Promise<boolean> {
    const forPage = pageId;
    if (!connected) return false;
    update(forPage, state => ({ busy: new Set([...state.busy, noteId]), failure: null }));
    try {
      await removeTrayNote(noteId, signal());
      changeNotes(forPage, rows => rows.filter(row => row.note_id !== noteId));
      notesChanged(forPage);
      /* A returned send leaves the sends list once its notes left the tray. */
      if (stillShown(forPage)) sends.reload();
      return true;
    } catch {
      update(forPage, { failure: 'remove' });
      return false;
    } finally {
      update(forPage, state => ({ busy: new Set([...state.busy].filter(id => id !== noteId)) }));
    }
  }

  /* A send whose notes are bound to its writer's composer for a reopen
     takes them out of it once Resolve, Back to tray or Send to the
     coordinator moved it. */
  async function resolve(sendId: string): Promise<boolean> {
    const forPage = pageId;
    if (!connected) return false;
    const row = sends.rows?.find(send => send.send_id === sendId);
    update(forPage, state => ({ busy: new Set([...state.busy, sendId]), failure: null }));
    try {
      await resolveTraySend(sendId, signal());
      if (row) releaseTrayReopenDraft(row.session_id, sendId);
      const at = new Date().toISOString();
      sendsList.change(forPage, rows => rows.map(row => row.send_id === sendId ? { ...row, state: 'resolved', resolved_at: at } : row));
      if (stillShown(forPage)) sends.reload();
      return true;
    } catch {
      update(forPage, { failure: 'resolve' });
      return false;
    } finally {
      update(forPage, state => ({ busy: new Set([...state.busy].filter(id => id !== sendId)) }));
    }
  }

  /* Back to tray. The sidecar returns the send's notes to the tray with
     `taken_back_by_user` and closes the send for good, so the tray shows
     the Notes tab with that return first in its footer, and the Sent tab
     keeps the send's row with the same words. The tray marks both lists so
     before their reads answer, and drops the page's last answer, whose send
     the notes list may have named when it started. A refusal reads the
     notes and sends again, since the send moved on meanwhile, and its alert
     goes once the sends show the send came back (cameBack), or the tray
     shows its return, as the Notes tab then says. */
  async function takeBack(sendId: string): Promise<boolean> {
    const forPage = pageId;
    const row = sends.rows?.find(send => send.send_id === sendId);
    if (!connected || !row) return false;
    update(forPage, state => ({ busy: new Set([...state.busy, sendId]), failure: null }));
    try {
      await takeBackTraySend(sendId, signal());
      recordReturn(forPage, row, 'taken_back_by_user');
      if (stillShown(forPage)) sends.reload();
      return true;
    } catch {
      update(forPage, { failure: 'takeBack', refusedTakeBack: sendId });
      if (stillShown(forPage)) {
        notes.reload();
        sends.reload();
      }
      return false;
    } finally {
      update(forPage, state => ({ busy: new Set([...state.busy].filter(id => id !== sendId)) }));
    }
  }

  function recordReturn(forPage: string, row: TraySendRow, reason: 'taken_back_by_user' | 'removed_by_user') {
    releaseTrayReopenDraft(row.session_id, row.send_id);
    const at = new Date().toISOString();
    sendsList.change(forPage, rows => rows.map(send => send.send_id === row.send_id
      ? { ...send, state: 'returned', reason, closed: true, notes: [], updated_at: at } : send));
    if (row.thread_id) {
      window.dispatchEvent(new CustomEvent(THREAD_CHANGED, { detail: forPage }));
      return;
    }
    notesList.change(forPage, list => ({
      ...list,
      returned: { send_id: row.send_id, agent_name: row.agent_name, reason, returned_at: at, note_count: row.note_count },
    }));
    setAnswers(map => {
      const next = new Map(map);
      next.delete(forPage);
      return next;
    });
    update(forPage, { tab: 'notes' });
    notesChanged(forPage);
  }

  /* An action on a queued send, through desktop main's queue. Remove closes
     the send for good with `removed_by_user` and brings its notes back to
     the tray, so the tray marks both lists so before their reads answer, as
     Back to tray does, drops the page's last answer, and shows the Notes
     tab. Every outcome reads the sends again, since an edit, a typing or a
     refusal for a send that left the queue changed what the list holds. */
  async function queueAct(action: SendQueueAction): Promise<SendQueueActionOutcome> {
    const forPage = pageId;
    const row = sends.rows?.find(send => send.send_id === action.id);
    const outcome = await queue.act(action.action === 'remove' && row ? { ...action, sessionId: row.session_id } : action);
    if (signal().aborted) return outcome;
    if (outcome.kind === 'removed' && row) {
      recordReturn(forPage, row, 'removed_by_user');
    }
    if (stillShown(forPage)) sends.reload();
    return outcome;
  }

  /* Starts the coordinator for a send from this page: the tray's Send, a
     thread's Reply or a Sent row's Send to the coordinator. Each says in its
     own place when it couldn't. */
  async function startCoordinator(): Promise<SendBring> {
    const forPage = pageId;
    const count = (delta: number) => setStartingPages(pages => {
      const next = new Map(pages);
      const left = (next.get(forPage) ?? 0) + delta;
      if (left > 0) next.set(forPage, left);
      else next.delete(forPage);
      return next;
    });
    count(1);
    const bring = await bringCoordinatorForSend(projectId, catalog, signal()).catch((): SendBring => 'failed');
    if (signal().aborted) return 'failed';
    count(-1);
    coordinatorOnStart.reload();
    notes.reload();
    return bring;
  }

  /* The read resumes the send's own coordinator: one that stopped or failed
     and whose process ended. Its Retry goes to that coordinator, so the
     click resumes it first, and a queued send to it offers Start. */
  function resumesCoordinatorOf(send: TraySendRow): boolean {
    const step = coordinatorOnStart.read?.step;
    return send.to === 'coordinator' && !coordinatorReplacing && step?.kind === 'resume' && step.session.session_id === send.session_id;
  }

  /* The read's coordinator is another session, or none, as after a
     coordinator that exited at its folder-trust prompt before it ever ran,
     which the sidecar doesn't keep. Only a read that answered says so: a
     failed one carries no lifecycle. */
  function coordinatorGoneFor(send: TraySendRow): boolean {
    const read = coordinatorOnStart.read;
    return send.to === 'coordinator' && !coordinatorReplacing && read !== null && read.lifecycle !== undefined
      && read.coordinator?.session_id !== send.session_id;
  }

  async function startCoordinatorFor(sendId: string): Promise<void> {
    const forPage = pageId;
    const row = sends.rows?.find(send => send.send_id === sendId);
    if (!connected || !row || !resumesCoordinatorOf(row) || current.busy.has(sendId) || retrying.current.has(sendId)) return;
    retrying.current.add(sendId);
    update(forPage, state => ({ busy: new Set([...state.busy, sendId]), retryErrors: new Map([...state.retryErrors].filter(([id]) => id !== sendId)) }));
    const bring = await startCoordinator();
    retrying.current.delete(sendId);
    if (signal().aborted) return;
    update(forPage, state => ({
      busy: new Set([...state.busy].filter(id => id !== sendId)),
      retryErrors: bring === 'ready' ? state.retryErrors : new Map(state.retryErrors).set(sendId, bringRetryError(bring)),
    }));
    if (stillShown(forPage)) sends.reload();
  }

  /* Where the page's notes and sent passages are, once an open edit of the
     page has saved: on the text it stored, or as the page last placed them
     when that is still the newest. */
  async function storedPlacements(forPage: string): Promise<TrayPlacements | null | StoreFailure> {
    const stored = await storeForSend(forPage);
    if (typeof stored === 'string') return stored;
    if (!stored || placements?.version === stored.version) return placements;
    const { rendered } = readRenderedSource(stored.body, { attachmentName: stored.attachmentName });
    return placeTray(forPage, stored.version, rendered, notes.rows ?? NO_NOTES, sends.rows ?? []);
  }

  async function send(sendAnyway = false): Promise<TraySendOutcome | null> {
    const forPage = pageId;
    if (!connected || !canSend || inFlight.current.has(forPage) || !placements || sendable.length === 0) return null;
    if (!hasOpenPageEdit(forPage)) return sendFrom(placements, sendAnyway);
    inFlight.current.add(forPage);
    setSendingPages(pages => new Set(pages).add(forPage));
    const placed = await storedPlacements(forPage);
    inFlight.current.delete(forPage);
    if (signal().aborted) return null;
    if (placed === null || typeof placed === 'string' || !stillShown(forPage)) {
      setSendingPages(pages => new Set([...pages].filter(id => id !== forPage)));
      if (typeof placed === 'string') {
        update(forPage, { failure: placed, tab: 'notes' });
        if (stillShown(forPage)) host.current.onShowPanel();
      }
      return null;
    }
    return sendFrom(placed, sendAnyway);
  }

  async function sendFrom(placed: TrayPlacements, sendAnyway: boolean): Promise<TraySendOutcome | null> {
    const forPage = pageId;
    const version = placed.version;
    /* The save may have changed a note's own words, and such a note stays. */
    const batch = numberedBatch(notes.rows ?? NO_NOTES, sendable.filter(note => isPlaced(placed.byNote.get(note.note_id))), placed);
    if (batch.length === 0) {
      setSendingPages(pages => new Set([...pages].filter(id => id !== forPage)));
      update(forPage, { failure: 'wordsChanged', tab: 'notes' });
      host.current.onShowPanel();
      return null;
    }
    const replaced = notesList.data?.returned?.send_id ?? null;
    const noteIds: ReadonlySet<string> = new Set(batch.map(note => note.note_id));
    let target = listedRecipient;
    let paused = recipient.kind === 'writer' && recipient.state === 'paused' ? recipient : null;
    inFlight.current.add(forPage);
    setSendingPages(pages => new Set(pages).add(forPage));
    /* A new send takes the place of the page's last answer. While it is in
       flight, and once it is typed, the tray shows no answer, and the return
       the notes list named when it started stays hidden, even when the notes
       read after it fails. A later return the list names shows. */
    answer(forPage, { notice: null, sendId: null, replaced, noteIds });
    // A refusal such as unsent text offers another try with this recipient.
    update(forPage, { failure: null, to });
    /* A writer factory-m0 paused takes no typing. Send reads its folder's
       authority again first, and while factory-m0 still holds the writer, it
       holds the notes here with `writer_paused`, as desktop main would. A
       writer the user resumed in its tab takes the send at once. */
    let outcome: TraySendOutcome;
    try {
      // Close may have finished since the tray drew its Resume or folder hold.
      // Re-read the writer before taking either action. The server decides again at Send.
      if (to === 'writer' && target.kind === 'writer'
        && (proposing || paused || target.state === 'resume' || target.state === 'resumeWithCoordinator')) {
        const fresh = (await listTrayNotes(forPage, signal())).writer;
        if (signal().aborted || !stillShown(forPage) || !host.current.connected || host.current.writerId !== target.sessionId) return null;
        if (fresh?.session_id !== target.sessionId) {
          notes.reload();
          return null;
        }
        target = trayRecipient(pageWriter, fresh, snapshot, writerContext === 'ended');
        if (target.kind !== 'writer') return null;
        if (fresh.closed_item_reopen) {
          target = { ...target, state: 'tab_gone' };
          paused = null;
        } else if (proposing && folderWriter(target, snapshot)) {
          paused = target;
        }
      }
      if (startsCoordinator) {
        const bring = await startCoordinator();
        if (bring !== 'ready') {
          if (!signal().aborted) update(forPage, { failure: bringFailure(bring) });
          return null;
        }
      }
      if (paused && await stillPaused(paused.sessionId)) {
        outcome = { kind: 'returned', sendId: null, agentName: paused.name, reason: 'writer_paused', staleNoteIds: [] };
      } else {
        /* The coordinator a send just started needs no Resume of its own. */
        if (!startsCoordinator && target.kind === 'writer' && (target.state === 'resume' || target.state === 'resumeWithCoordinator')) {
          const stopped = target;
          const current = () => !signal().aborted && stillShown(forPage) && host.current.connected
            && host.current.writerId === stopped.sessionId;
          if (!current()) return null;
          const resumed = await requestResume(stopped.sessionId, { origin: 'send',
            expectedCoordinator: paused ? undefined : stopped.coordinatorId ?? null,
            anchor: document.activeElement instanceof HTMLElement ? document.activeElement : null });
          if (!resumed || !current()) return null;
        }
        outcome = await factoryTray.send({
          pageId: forPage, notes: batch, harness: destination?.harness, ...selection, sendAnyway,
          ...(sendAnyway && notice?.kind === 'returned' && { confirmedSessionId: notice.draftSessionId }),
        });
      }
    } catch {
      outcome = { kind: 'failed', failure: 'unavailable' };
    } finally {
      inFlight.current.delete(forPage);
      if (!signal().aborted) setSendingPages(pages => new Set([...pages].filter(id => id !== forPage)));
    }
    if (paused) folder.refresh();
    if (signal().aborted) return null;
    showOutcome(forPage, outcome, replaced, noteIds, version, true);
    return outcome;
  }

  /* Shows a send's outcome, or a Retry's: a typed or queued send in the
     Sent tab, and a returned or failed one in the Notes tab, with its
     answer. The tray opens on every outcome, so a Cmd+Enter from the reader
     shows where its notes went, as the tab it opens on says. A queued send
     holds its notes as a typed one does, so they leave the tray and the Sent
     tab lists the send. `version` is the page version the notes were
     resolved on, which a stale_passage return marks them stale for. */
  function showOutcome(forPage: string, outcome: TraySendOutcome, replaced: string | null, noteIds: ReadonlySet<string>,
    version: number, newSend = false) {
    const shown = stillShown(forPage);
    if (outcome.kind === 'already_dispatched') {
      if (shown) sends.reload();
      return;
    }
    /* The panel shows on every outcome, so a Cmd+Enter from the reader shows
       where its notes went, as the tab the tray opens on says. */
    /* A queued send, or one the sidecar flagged while Cowork typed it, holds
       its notes as a typed one does, so they leave the tray and the Sent tab
       lists the send. */
    if (outcome.kind === 'typed' || outcome.kind === 'queued' || outcome.kind === 'attention' || outcome.kind === 'proposed') {
      changeNotes(forPage, rows => rows.filter(row => !noteIds.has(row.note_id)));
      update(forPage, newSend ? { tab: 'sent', to: null, intent: 'discuss', summary: '' } : { tab: 'sent' });
      if (shown) host.current.onShowPanel();
    } else {
      answer(forPage, outcome.kind === 'failed' ? { notice: { kind: 'failed', failure: outcome.failure }, sendId: null, replaced, noteIds } : {
        notice: returnedNotice(outcome),
        sendId: outcome.sendId,
        replaced,
        noteIds,
      });
      if (outcome.kind === 'returned' && outcome.reason === 'stale_passage') {
        markStale(forPage, version, outcome.staleNoteIds);
      }
      /* The reason shows in the Notes tab, wherever the send started. */
      update(forPage, { tab: 'notes' });
      if (shown) host.current.onShowPanel();
      if (shown && outcome.kind === 'returned' && outcome.reason === 'stale_passage') host.current.onStalePage();
    }
    if (shown) {
      notes.reload();
      sends.reload();
    }
  }

  /* A Sent row's Retry or Ask again. Desktop main types the send again
     under its own id, queues it, or gives its notes back, as for a new
     send: a typed or queued retry stays in the Sent tab, and a returned one
     shows its reason in the Notes tab. A retry that didn't go keeps the
     row's alert (retryError) until the next try, and one the sidecar
     refuses for good takes the row's Retry away. */
  function canTransfer(send: TraySendRow): boolean {
    if (send.to === 'coordinator' || coordinatorReplacing || (coordinator.kind === 'none' && !coordinatorOff)) return false;
    /* A send that waits on the go to reopen its ended writer, until a
       reopen used the go: the reopened writer reads the notes then, so the
       coordinator never gets them too. */
    if (send.state === 'proposed') return send.reopen?.go !== 'used';
    if (send.state !== 'needs_attention') return false;
    if (send.reason === 'writer_ended' || writerSession(snapshot, send.session_id)?.state === 'done') return true;
    const listed = notesList.data?.writer;
    return listed?.session_id === send.session_id && (listed.state === 'done' || writerContext === 'ended');
  }

  async function retry(sendId: string, transfer = false): Promise<TrayRetryOutcome | null> {
    const forPage = pageId;
    const row = sends.rows?.find(send => send.send_id === sendId);
    if (!connected || !row || !(retryable(row) || (transfer && row.state === 'proposed')) || current.busy.has(sendId)) return null;
    if (retrying.current.has(sendId) || (transfer && !canTransfer(row))) return null;
    retrying.current.add(sendId);
    const withoutError = (errors: ReadonlyMap<string, TrayRetryError>) => {
      const next = new Map(errors);
      next.delete(sendId);
      return next;
    };
    update(forPage, state => ({ busy: new Set([...state.busy, sendId]), retryErrors: withoutError(state.retryErrors) }));
    let outcome: TrayRetryOutcome;
    const placed = hasOpenPageEdit(forPage) ? await storedPlacements(forPage) : placements;
    if (typeof placed === 'string') {
      retrying.current.delete(sendId);
      if (signal().aborted) return null;
      update(forPage, state => ({ busy: new Set([...state.busy].filter(id => id !== sendId)),
        retryErrors: new Map(state.retryErrors).set(sendId, placed) }));
      return null;
    }
    /* A move to a coordinator that isn't running starts it first, and a
       Retry to a coordinator that stopped resumes it first. */
    if (transfer ? coordinatorOff : resumesCoordinatorOf(row)) {
      const bring = await startCoordinator();
      if (bring !== 'ready') {
        retrying.current.delete(sendId);
        if (signal().aborted) return null;
        update(forPage, state => ({ busy: new Set([...state.busy].filter(id => id !== sendId)),
          retryErrors: new Map(state.retryErrors).set(sendId, bringRetryError(bring)) }));
        return null;
      }
    }
    try {
      outcome = transfer ? await factoryTray.transfer({
        sendId, pageId: forPage, noteCount: row.note_count, notes: foundAgain(row, placed), harness: notesList.data?.coordinator?.harness,
      }) : await factoryTray.retry({
        sendId, sessionId: row.session_id, pageId: forPage, noteCount: row.note_count, notes: foundAgain(row, placed),
        harness: row.harness ?? [notesList.data?.writer, notesList.data?.coordinator].find(who => who?.session_id === row.session_id)?.harness
          ?? writerSession(snapshot, row.session_id)?.harness ?? undefined,
      });
    } catch {
      outcome = { kind: 'failed', failure: 'unavailable' };
    }
    retrying.current.delete(sendId);
    update(forPage, state => ({ busy: new Set([...state.busy].filter(id => id !== sendId)) }));
    if (transfer && movedSend(outcome)) releaseTrayReopenDraft(row.session_id, sendId);
    if (signal().aborted) return null;
    if (outcome.kind === 'already_transferred' || outcome.kind === 'already_retried') {
      if (stillShown(forPage)) {
        sends.reload();
        notes.reload();
      }
      return outcome;
    }
    if (outcome.kind === 'not_retryable' || outcome.kind === 'failed') {
      const error: TrayRetryError = outcome.kind === 'not_retryable' ? 'refused' : 'unavailable';
      update(forPage, state => ({ retryErrors: new Map(state.retryErrors).set(sendId, error) }));
      if (stillShown(forPage)) sends.reload();
      return outcome;
    }
    showSentAgain(forPage, row, outcome);
    return outcome;
  }

  /* A Sent row's send that went again, as a Retry's or a reopen's: it shows
     as a new send's outcome does. A stale_passage return marks the notes
     stale for the version the send carried them from, so a reader that
     already shows a newer one places them there unmarked. */
  function showSentAgain(forPage: string, row: TraySendRow, outcome: TraySendOutcome) {
    if (row.thread_id) {
      window.dispatchEvent(new CustomEvent(THREAD_CHANGED, { detail: forPage }));
      if (stillShown(forPage)) sends.reload();
      return;
    }
    const passages = row.passages ?? [];
    const version = passages.length > 0 ? Math.max(...passages.map(passage => passage.resolved_version)) : placements?.version ?? 0;
    showOutcome(forPage, outcome, notesList.data?.returned?.send_id ?? null, new Set(passages.map(passage => passage.note_id)), version);
  }

  /* The writer's harness, from the row, the notes list or the snapshot. */
  function harnessOf(row: TraySendRow): TrayWriterHarness | undefined {
    return row.harness ?? [notesList.data?.writer, notesList.data?.coordinator].find(who => who?.session_id === row.session_id)?.harness
      ?? writerSession(snapshot, row.session_id)?.harness ?? undefined;
  }

  /* A Claude Code or Codex tab writer's reopen, with the newest launch its
     Agents row names. Desktop main checks the writer's conversation first:
     one that is gone, or a check that got no answer, records no go. Once
     the check passes, the window records the go, also when it is already
     recorded and unused, as after a reopen whose launch failed, which
     clears a transcript the sidecar marked gone for this send. Then desktop
     main reopens the writer. */
  async function reopenHosted(
    row: TraySendRow, go: TrayReopen, harness: 'claude_code' | 'codex_tab', notes: readonly TrayRetryNote[],
  ): Promise<TrayReopenOutcome> {
    const launchSeq = writerSession(snapshot, row.session_id)?.launch_seq;
    if (!launchSeq) return { kind: 'failed', failure: 'unavailable' };
    const checked = await factoryTray.reopenCheck({ harness, sessionId: row.session_id, launchSeq });
    if (checked.kind !== 'checked') return checked;
    await postFactoryAnswer(go.ask_id, { decision: 'reopen', opened_seq: go.opened_seq }, signal());
    return factoryTray.reopen({
      harness, sendId: row.send_id, sessionId: row.session_id, pageId: row.page_id, noteCount: row.note_count, notes, launchSeq,
    });
  }

  /* A Proposed send's Reopen. A Claude Code or Codex tab writer reopens
     through desktop main (reopenHosted), and a transcript the sidecar
     marked gone leaves its Reopen on, as a check of it again. A Codex ·
     MindsHub or Anton writer records the go unless it is already recorded
     and unused, and opens on its Chat with the notes bound to its
     composer, whose Send reopens it (trayReopenDrafts.ts). Either way the
     reopen carries the send's notes the reader finds again at the click, as
     a Retry does. A writer whose tab is live again takes the notes as a
     Retry does, whose outcome shows as a Retry's. A refused go or reopen
     keeps the row's alert until the next try. */
  async function reopen(sendId: string, confirmReplace: (title: string) => Promise<boolean>): Promise<TrayReopenOutcome | { readonly kind: 'composer' | 'cancelled' } | null> {
    const forPage = pageId;
    const row = sends.rows?.find(send => send.send_id === sendId);
    const go = row?.state === 'proposed' ? row.reopen : undefined;
    const harness = row && harnessOf(row);
    const off = go?.off && go.off !== 'transcript_missing';
    if (!connected || !row || !go || off || go.go === 'used' || !harness || current.busy.has(sendId) || retrying.current.has(sendId)) return null;
    const lineLabel = (line: number) => sharedTranslator('factory')('sendQueue.lineLink', { line });
    const composer = harness === 'codex_engine' || harness === 'anton' ? { harness, text: reopenDraftText(row, lineLabel) } : null;
    const draft = composer && draftToReplace(row.session_id, composer.harness, composer.text);
    if (draft) {
      const agent = trayAgentName(sharedTranslator('factory'), snapshot, row.session_id, row.agent_name);
      const title = sharedTranslator('factoryLibrary')(draft === 'files' ? 'trayDelivery.replaceAttachedDraft' : 'trayDelivery.replaceReopenDraft', { agent });
      if (!await confirmReplace(title)) return { kind: 'cancelled' };
    }
    if (retrying.current.has(sendId)) return null;
    retrying.current.add(sendId);
    const settle = (error: TrayRetryError | null) => update(forPage, state => {
      const retryErrors = new Map(state.retryErrors);
      if (error) retryErrors.set(sendId, error);
      else retryErrors.delete(sendId);
      return { busy: new Set([...state.busy].filter(id => id !== sendId)), retryErrors };
    });
    update(forPage, state => ({ busy: new Set([...state.busy, sendId]) }));
    let outcome: TrayReopenOutcome | { readonly kind: 'composer' } = { kind: 'failed', failure: 'unavailable' };
    let error: TrayRetryError | null;
    const placed = hasOpenPageEdit(forPage) ? await storedPlacements(forPage) : placements;
    if (typeof placed === 'string') {
      retrying.current.delete(sendId);
      if (!signal().aborted) settle(placed);
      return null;
    }
    const notes = foundAgain(row, placed);
    try {
      if (harness === 'claude_code' || harness === 'codex_tab') outcome = await reopenHosted(row, go, harness, notes);
      else if (composer) {
        if (go.go === 'open') await postFactoryAnswer(go.ask_id, { decision: 'reopen', opened_seq: go.opened_seq }, signal());
        bindTrayReopenDraft({
          sessionId: row.session_id, sendId, pageId: row.page_id, noteCount: row.note_count, harness: composer.harness, text: composer.text,
          notes,
        });
        openFactoryAgentPage(row.session_id);
        outcome = { kind: 'composer' };
      }
      error = reopenError(outcome);
    } catch (cause) {
      error = goError(cause);
    }
    retrying.current.delete(sendId);
    settle(error);
    if (signal().aborted) return null;
    if (outcome.kind === 'typed' || outcome.kind === 'queued' || outcome.kind === 'attention' || outcome.kind === 'returned') {
      showSentAgain(forPage, row, outcome);
    } else if (stillShown(forPage)) sends.reload();
    return outcome;
  }

  function configure(change: Partial<Pick<PageState, 'to' | 'intent' | 'summary'>>) {
    if (notice?.kind === 'returned' && notice.source === 'send' && notice.reason === 'unsent_text') {
      setAnswers(map => {
        const next = new Map(map);
        next.delete(pageId);
        return next;
      });
    }
    update(pageId, change);
  }

  const reader: Omit<ReaderTray, 'onToggle'> = {
    pageId,
    connected,
    notes: notes.rows ?? NO_NOTES,
    sends: readerSends,
    onResolveSend: resolve,
    onHighlight: async anchor => {
      const forPage = pageId;
      const saved = await create(anchor, null);
      if (!saved && stillShown(forPage)) host.current.onShowPanel();
      return saved;
    },
    onNote: (anchor, note) => create(anchor, note),
    onSend: () => { void send(); },
    onPlaced: placed => {
      if (placed.pageId === pageId) update(pageId, { placements: placed });
    },
  };

  return {
    tab: current.tab,
    setTab: tab => update(pageId, { tab }),
    notes,
    sends,
    noteCount,
    listsAsOpen,
    returnOf,
    recipient,
    writerUnavailable: writerGone, writerHarness: notesList.data?.writer?.harness, coordinatorHarness: notesList.data?.coordinator?.harness,
    writer, coordinator, coordinatorOff, coordinatorReplacing, startingCoordinator: startingPages.has(pageId), startCoordinator,
    resumesCoordinatorOf, coordinatorGoneFor, startCoordinatorFor,
    to, intent: current.intent, summary: current.summary, oversize, previewFailed, retryPreview,
    setTo: value => configure({ to: value }),
    setIntent: value => configure({ intent: value }),
    setSummary: value => configure({ summary: value }),
    placement,
    isStale,
    sendable,
    sending,
    sendingNotes,
    notice,
    listedReturn: listed,
    failure,
    busy: current.busy,
    connected,
    canSend,
    send,
    remove,
    resolve,
    takeBack,
    retry,
    reopen,
    canTransfer,
    retryError: sendId => current.retryErrors.get(sendId),
    queueAct,
    reader,
  };
}

const NO_NOTES: readonly TrayNote[] = [];
const NO_NOTE_IDS: ReadonlySet<string> = new Set();
