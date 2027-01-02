/*
 * A to-do's Start. A to-do has no ask until its Start, so the Start on its
 * page's card makes two calls: a Create that turns the to-do into a work item
 * in place, which opens the first agent's ask with no go, and then the answer
 * to that ask, through the path every other Start uses. Repositories the user
 * changed on the card save to the to-do first, since the work item keeps the
 * to-do's own. A coordinator's pick of repositories can land around the
 * click, so the work item takes the ones the card showed back before the
 * answer, and an answer the sidecar refuses as `ask_reopened` goes once more,
 * to the new opening.
 *
 * A started run belongs to the window, not to the card, so a page change
 * between the two calls neither stops it nor starts another: a second Start
 * of the same to-do joins the run under way. When the first call went through
 * and a later one didn't, the to-do is a work item whose card holds its ask,
 * and that card's Start answers it. A first call whose reply was lost ends
 * the same way: the next Start finds the ask the to-do already has.
 */
import { useSyncExternalStore } from 'react';
import { diagnostic } from '../../../../shared/diagnostics';
import type { FactoryFirstStart, FactoryStartPick, FactoryStartRequest, MemoryLevel, StartOwnPicks, WorkItemMode, WorkKind } from '../../../../shared/factory-contract';
import type { LaunchResult } from '../../../../shared/factory-launch';
import { sharedTranslator } from '../../../lib/i18n';
import { getAskSnapshot, isAskReopened } from '../asks/useFactoryAsks';
import { holdsRepositories } from '../inbox/startCardReopen';
import { hasOpenClash, saveOpenPageEdit } from '../library/PageEditor';
import { readPage } from '../library/pages';
import { markWorkItemRead, patchWorkItem, type WorkItemPatch } from '../workItems';
import { readFirstStart } from './firstStart';
import { createStartWorkItem, StartCreateRefused, StartModeChanged, startRequestBody, StartRequestError } from './startRequest';

const LOGGER = 'renderer.factory';

const t = sharedTranslator('factory');
const inbox = sharedTranslator('factoryInbox');

/** A to-do's note: the body of its Library page and that page's head version. */
export interface TodoNote {
  body: string;
  version: number;
}

/** What the card showed at the Start click. */
export interface TodoStart {
  readonly item: { readonly id: string; readonly project_id: string; readonly title: string; readonly notes_page_id: string | null; readonly mode: WorkItemMode };
  readonly kind: WorkKind | null;
  readonly pick: FactoryStartPick;
  readonly ownPicks: StartOwnPicks | undefined;
  readonly memoryLevel: MemoryLevel | null;
  /** The card's repositories where they differ from the to-do's, else null. */
  readonly repositories: NonNullable<WorkItemPatch['repositories']> | null;
  /** The card's repositories. Empty only where the Project offers none, since the card keeps Start off otherwise. */
  readonly shownRepositories: NonNullable<WorkItemPatch['repositories']>;
  /** Sends the go to the opened ask. */
  readonly answer: (askId: string, openedSeq: number) => Promise<void | LaunchResult>;
}

/** The ask the Start answered, and its launch's result. */
export interface TodoStarted {
  readonly askId: string;
  readonly result: void | LaunchResult;
}

/* The to-do's note, or null when the sidecar couldn't read it or no longer
   has it. An editor open on the note saves first, once each image pasted or
   dropped into it has its link in the draft and a newer version on its way
   has joined it, and the save of one that just closed ends first, so the work
   item takes the note the user sees. Where the window still holds text the
   note lacks, as while a clash is open, nothing starts. */
async function readTodoNote(pageId: string, projectId: string, signal: AbortSignal): Promise<TodoNote | null> {
  if (!await saveOpenPageEdit(pageId)) {
    throw new StartRequestError(t(hasOpenClash(pageId) ? 'startBox.todo.noteClash' : 'startBox.todo.noteUnsaved'));
  }
  try {
    const page = await readPage(pageId, signal, projectId);
    return page ? { body: page.body_markdown, version: page.version } : null;
  } catch {
    return null;
  }
}

/** The Create that turns a to-do into a work item: the note as it reads, so an
    unchanged one writes no note version, with the version it was read from. A
    to-do with no note page, or an emptied note, sends its title, as the
    sidecar starts a note with the title when nothing else fills it. The
    sidecar refuses it when the to-do's mode is no longer the one its page
    showed (`shown_mode`). */
export function todoStartRequest(start: Omit<TodoStart, 'repositories' | 'shownRepositories' | 'answer'>, note: TodoNote | null): FactoryStartRequest {
  const { item } = start;
  return {
    ...startRequestBody({
      projectId: item.project_id, kind: start.kind, pick: start.pick, opening: null, memoryLevel: start.memoryLevel, workItemId: item.id,
      ownPicks: start.ownPicks,
      ...(note?.body.trim() ? { text: note.body, noteBaseVersion: note.version } : { text: item.title }),
    }),
    shown_mode: item.mode,
  };
}

/* Each to-do whose Start is under way. */
interface TodoRun {
  /** `creating` until the to-do is a work item whose ask can take the answer, then `answering`. */
  phase: 'creating' | 'answering';
  done: Promise<TodoStarted>;
}
const runs = new Map<string, TodoRun>();
const listeners = new Set<() => void>();
const changed = () => { for (const listener of listeners) listener(); };
function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Where the to-do's Start stands while one is under way, whichever card began it. */
export function useTodoStartPhase(workItemId: string | undefined): TodoRun['phase'] | null {
  return useSyncExternalStore(subscribe, () => (workItemId !== undefined && runs.get(workItemId)?.phase) || null);
}

/** Starts the to-do, or joins the Start of it already under way. */
export function startTodo(start: TodoStart): Promise<TodoStarted> {
  const { id } = start.item;
  const running = runs.get(id);
  if (running) return running.done;
  const done = run(start, () => {
    runs.set(id, { phase: 'answering', done });
    changed();
  }).finally(() => {
    runs.delete(id);
    changed();
  });
  runs.set(id, { phase: 'creating', done });
  changed();
  return done;
}

async function saveRepositories(id: string, repositories: NonNullable<WorkItemPatch['repositories']>): Promise<void> {
  try {
    await patchWorkItem(id, { repositories });
  } catch {
    throw new StartRequestError(inbox('workItemPage.startCard.repositories.failed'));
  }
}

/* The first agent's open ask, on the kind the card showed. `already` is why
   the Create was refused, which says it best when no ask waits. */
async function readShownKindOpening(start: TodoStart, signal: AbortSignal, already: StartCreateRefused | null): Promise<FactoryFirstStart> {
  const opening = await readFirstStart(start.item.id, signal);
  /* A to-do that closed has no ask, and one another Start took further isn't this click's to answer. */
  if (!opening || opening.state !== 'open') throw already ?? new StartRequestError(t('startBox.proposalChanged'));
  /* An earlier Start opened the ask on another kind than this card showed. */
  if (opening.work_kind !== start.kind) throw new StartRequestError(t('startBox.proposalChanged'));
  return opening;
}

/* That ask, on the repositories the card showed, which reopen it where the
   work item took others. The snapshot is read after the opening, so an ask
   that reopens in between refuses the answer to this opening. */
async function readShownOpening(start: TodoStart, signal: AbortSignal, already: StartCreateRefused | null): Promise<FactoryFirstStart> {
  const opening = await readShownKindOpening(start, signal, already);
  if (start.shownRepositories.length === 0) return opening;
  const ask = (await getAskSnapshot(signal)).open_asks.find(row => row.ask_id === opening.ask_id);
  if (!ask || holdsRepositories(ask, start.shownRepositories.map(repository => repository.resource_id))) return opening;
  await saveRepositories(start.item.id, start.shownRepositories);
  return readShownKindOpening(start, signal, already);
}

async function run(start: TodoStart, created: () => void): Promise<TodoStarted> {
  const { item } = start;
  const { signal } = new AbortController();
  if (start.repositories) await saveRepositories(item.id, start.repositories);
  /* A note the sidecar can't read starts nothing, since the title alone would replace it. */
  const note = item.notes_page_id ? await readTodoNote(item.notes_page_id, item.project_id, signal) : null;
  if (item.notes_page_id && !note) throw new StartRequestError(t('startBox.todo.noteUnreadable'));
  let already: StartCreateRefused | null = null;
  try {
    const receipt = await createStartWorkItem(todoStartRequest(start, note), signal, '');
    markWorkItemRead(receipt.id, receipt.last_seq)
      .catch(cause => diagnostic(LOGGER, 'WARNING', 'factory_start_mark_read_failed', cause));
  } catch (cause) {
    if (cause instanceof StartModeChanged) throw new StartRequestError(t('startBox.todo.modeChanged'));
    if (!(cause instanceof StartCreateRefused) || cause.refusal !== 'not_a_draft_todo') throw cause;
    already = cause;
  }
  const send = async ({ ask_id, opened_seq }: FactoryFirstStart): Promise<TodoStarted> => (
    { askId: ask_id, result: await start.answer(ask_id, opened_seq) });
  const opening = await readShownOpening(start, signal, already);
  created();
  try {
    return await send(opening);
  } catch (cause) {
    if (!isAskReopened(cause)) throw cause;
  }
  const reopened = await readShownOpening(start, signal, null);
  try {
    return await send(reopened);
  } catch (cause) {
    throw isAskReopened(cause) ? new StartRequestError(t('startBox.proposalChanged')) : cause;
  }
}
