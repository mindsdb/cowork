/*
 * The tray in a Library page's Comments and notes card: the notes in the
 * tray with their Send, which goes to the page's writer, the footer that
 * says what Send did, and the sends that left the tray, folded under Sent.
 */
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { isOneOf, type TrayNote, type TrayReason, type TrayReopenGo, type TrayReturned, type TraySendRow } from '../../../../shared/factory-contract';
import type { ScreenBlocker, TraySendFailure } from '../../../../shared/factory-tray';
import { currentLocale, useTranslation } from '../../../lib/i18n';
import { useConfirm } from '../../components/ConfirmModal';
import Button from '../../components/ui/Button';
import Collapsible from '../../components/ui/Collapsible';
import { MoreMenu } from '../../components/ui/MoreMenu';
import { shiftShortcut, shortcut } from '../../lib/shortcutLabel';
import { dateTitle, dayLabel } from '../inbox/inboxLabels';
import { useInboxSnapshot } from '../inbox/inboxSnapshot';
import { useNow } from '../inbox/useNow';
import { acceptsFactoryShortcut } from '../keys/factoryKeys';
import { openCapture } from '../capture/captureStore';
import { StaleBar } from '../StaleBar';
import { NoticeLine, OffLine, QueuedActions, QueuedNotesEditor, useMoreButton, useOffLine, type QueueAct } from '../queue/QueuedItem';
import { findItem, useSendQueue } from '../queue/sendQueueStore';
import {
  fileName, handleSession, isOpenSend, quoteContext, trayAgentName, type TrayRecipient,
  type TrayRowAnswer,
} from './trayModel';
import { STORE_FAILURES, TRAY_HOOKS_REFUSALS, type LibraryTray, type TrayNotice, type TrayRetryError } from './useLibraryTray';
import { SELECTION_KEYS } from './SelectionToolbar';
import { trayMarkdown } from './trayMarkdown';
import { clockTime } from './versionLabels';
import { queuedReason, useSendStatus } from './useSendStatus';
import { stalledLine, threadReturnKey } from './sendStateWords';
import { TraySendOptions } from './TraySendOptions';
import { useCliVersions } from '../useCliVersions';
import type { FactoryCliVersions } from '../../../../shared/factory-cli';
import { ThreadReply, TrayStartAction } from './SendThreads';
import { libraryFolderOverlapText, namedRefusalWords } from '../launch/LaunchChecks';

export { stalledLine };
import './tray.css';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

interface TrayCardBodyProps {
  tray: LibraryTray;
  /* The page's path, whose file name each row's file:line names. */
  path: string;
  project: string;
  workItem: string | null;
  showUserAddedNotice: boolean;
  onOpenThread?: (sendId: string) => void;
}

/* Where focus goes once an action took away the control that had it: the
   target, once `ready` says the tray shows the change. */
interface FocusLater {
  ready: () => boolean;
  target: () => HTMLElement | null;
}

/* Moves focus for the tray's own actions. A Send, Remove, Resolve or Back
   to tray removes or moves the control it was pressed on, so focus would
   fall to the page's body. It moves only while focus is still in the tray
   or already fell, so it never pulls focus from where the user went
   meanwhile. */
function useTrayFocus(box: RefObject<HTMLElement | null>) {
  const later = useRef<FocusLater | null>(null);
  const inTray = () => {
    const active = document.activeElement;
    return !active || active === document.body || Boolean(box.current?.contains(active));
  };
  const move = ({ target }: FocusLater) => {
    if (inTray()) target()?.focus();
  };
  useLayoutEffect(() => {
    const pending = later.current;
    if (!pending || !pending.ready()) return;
    later.current = null;
    move(pending);
  });
  const find = (selector: string, matches: (element: HTMLElement) => boolean = () => true) =>
    Array.from(box.current?.querySelectorAll<HTMLElement>(selector) ?? []).find(matches) ?? null;
  return {
    find,
    /* Moves focus to `target` once `ready` holds, now or after a later render. */
    when: (pending: FocusLater) => {
      if (pending.ready()) move(pending);
      else later.current = pending;
    },
  };
}

export type TrayFocus = ReturnType<typeof useTrayFocus>;

/* The Sent fold's toggle, and the title of the notes in the tray. */
const sentFoldOf = (focus: TrayFocus) => focus.find('[data-tray-sent] button[aria-expanded]');
const notesHeadOf = (focus: TrayFocus) => focus.find('[data-tray-notes]');

/* The card's tray. The tray's tab names what it shows open: "sent" unfolds
   Sent, and "notes" folds it, since the notes always show. Sent shows only
   once it holds a send, or while its tab is open (sentShown). */
export function TrayCardBody({ tray, path, project, workItem, showUserAddedNotice, onOpenThread }: TrayCardBodyProps) {
  const { t } = useTranslation('factory');
  const { t: library } = useTranslation('factoryLibrary');
  const snapshot = useInboxSnapshot();
  const box = useRef<HTMLDivElement>(null);
  const focus = useTrayFocus(box);
  /* A send from the tray: a typed or queued one, one the sidecar flagged
     while Cowork typed it, or one Proposed to an ended writer, moves the
     notes under Sent, which unfolds, and focus goes with them. */
  async function send(sendAnyway = false) {
    const outcome = await tray.send(sendAnyway);
    if (outcome?.kind === 'typed' || outcome?.kind === 'queued' || outcome?.kind === 'attention' || outcome?.kind === 'proposed') {
      focus.when({ ready: () => sentFoldOf(focus) !== null, target: () => sentFoldOf(focus) });
    }
  }
  /* Cmd+Enter sends from anywhere in the card but Sent, whose queued sends
     take their own keys. ] belongs to the whole panel (PagePanel). */
  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (!acceptsFactoryShortcut(event.nativeEvent)) return;
    const command = event.metaKey || event.ctrlKey;
    if (event.key === 'Enter' && command && !event.altKey && !event.shiftKey) {
      if (event.target instanceof Element && event.target.closest('[data-tray-sent]')) return;
      event.preventDefault();
      void send();
    }
  }
  /* Send goes to the page's writer, which the head's Send names. The head
     sits before the notes, as R8-Reader-Linear-v3 draws it, and its title
     is a label like the card titles, not a heading. Focus goes to it once
     notes come back to the tray. */
  const writer = tray.recipient;
  /* A Send to a coordinator that isn't running starts it first, and says so
     on its button and in the line under the head. */
  const startsCoordinator = tray.to === 'coordinator' && tray.coordinatorOff;
  const sendLabel = tray.startingCoordinator ? library('pageView.startingCoordinator') : tray.sending ? t('tray.sending')
    : startsCoordinator ? library('pageView.startCoordinatorAndSend') : writer.kind === 'none' ? t('tray.send')
      : library('pageView.sendTo', { agent: tray.to === 'coordinator' ? library('writers.coordinator') : trayAgentName(t, snapshot, writer.sessionId, writer.name) });
  return <div ref={box} data-tray="" className="library-tray">
    {/* The tray's keys bubble to this wrapper, which only catches them. */}
    <div role="presentation" className="contents" onKeyDown={onKeyDown}>
      {tray.failure && <p role="alert" className="m-0 font-body text-[12.5px] font-medium text-danger">{t('tray.failures.' + tray.failure)}</p>}
      <div className="library-tray-head">
        <p className="library-tray-head__title" tabIndex={-1} data-tray-notes="">{library('pageView.notesInTray')}</p>
        {tray.connected && <Button variant="primary" size="xs" disabled={tray.sending || !tray.canSend || tray.sendable.length === 0}
          title={shortcut('↵')} onClick={() => void send()}>{sendLabel}</Button>}
      </div>
      {startsCoordinator && tray.noteCount > 0 && <p role="status" className="m-0 font-body text-[12.5px] leading-normal text-warning-text">
        {library('trayDelivery.coordinatorOffNotice', { project })}
      </p>}
      {/* A Replace card past its offer holds Send to the coordinator until
          the user finishes it on the coordinator's page. */}
      {tray.to === 'coordinator' && tray.coordinatorReplacing && tray.noteCount > 0 && <p role="status"
        className="m-0 font-body text-[12.5px] leading-normal text-warning-text">
        {library('trayDelivery.coordinatorReplacingNotice', { project })}
      </p>}
      <NotesTab tray={tray} path={path} focus={focus} />
      {showUserAddedNotice && tray.notes.rows && tray.writer.kind === 'none' &&
        <p className="m-0 text-[12.5px] text-ink-2">{library('trayDelivery.noWriter')}</p>}
      {tray.connected && tray.noteCount > 0 && <TraySendOptions tray={tray} project={project} workItem={workItem} />}
      <SendFooter tray={tray} writer={writer} onSend={send} />
      {sentShown(tray) && <div data-tray-sent="">
        <Collapsible variant="compact" open={tray.tab === 'sent'} onOpenChange={open => tray.setTab(open ? 'sent' : 'notes')}
          title={<>{t('tray.sentTab')} <span className="library-tray-count">{sentCount(tray)}</span></>}>
          <div className="grid gap-2.5">
            <SentTab tray={tray} focus={focus} onOpenThread={onOpenThread} />
          </div>
        </Collapsible>
      </div>}
    </div>
  </div>;
}

function Placeholder({ label }: { label: string }) {
  return <div className="grid gap-[7px]">
    <span role="status" className="sr-only">{label}</span>
    {['w-[92%]', 'w-3/4', 'w-[92%]'].map((width, row) => <span key={row} aria-hidden="true" data-testid="tray-placeholder"
      className={`h-[9px] ${width} rounded-[5px] bg-surface-3 animate-pulse`} />)}
  </div>;
}

function LoadFailed({ message, retry }: { message: string; retry: () => void }) {
  const { t } = useTranslation('factory');
  return <div role="alert" className="grid justify-items-start gap-2">
    <span className="font-body text-[12.5px] font-medium text-danger">{message}</span>
    <Button size="sm" onClick={retry}>{t('tray.retry')}</Button>
  </div>;
}

function Empty({ title, body, focusable = false }: { title: string; body: string; focusable?: boolean }) {
  return <div className="grid gap-1 font-body">
    <p className="m-0 text-[13px] font-medium text-ink" tabIndex={focusable ? -1 : undefined}
      data-count-line={focusable ? '' : undefined}>{title}</p>
    <p className="m-0 text-[12.5px] text-ink-3">{body}</p>
  </div>;
}

function NotesTab({ tray, path, focus }: { tray: LibraryTray; path: string; focus: TrayFocus }) {
  const { t } = useTranslation('factory');
  const { rows, loadedAt, failed, reload } = tray.notes;
  if (failed) return <LoadFailed message={t('tray.loadError')} retry={reload} />;
  if (!rows) return <Placeholder label={t('tray.loading')} />;
  /* Remove takes its row away, so focus goes to the next row's Remove, or
     to the count line when no row follows. */
  async function remove(noteId: string, next: string | null) {
    if (!await tray.remove(noteId)) return;
    const row = (id: string) => (element: HTMLElement) => element.dataset.noteId === id;
    focus.when({
      ready: () => !focus.find('[data-note-id]', row(noteId)),
      target: () => (next ? focus.find('[data-note-id]', row(next))?.querySelector<HTMLElement>('[data-remove]') : null)
        ?? focus.find('[data-count-line]'),
    });
  }
  return <>
    {!tray.connected && loadedAt !== null && <StaleBar>{t('tray.reconnecting', { time: clockTime(loadedAt) })}</StaleBar>}
    {rows.length === 0 ? <Empty title={t('tray.emptyTitle')} body={t('tray.emptyBody', {
      highlight: shiftShortcut(SELECTION_KEYS.highlight), note: shiftShortcut(SELECTION_KEYS.note),
    })} focusable /> : <>
      <p className="m-0 font-body text-[12.5px] text-ink-3" tabIndex={-1} data-count-line="">{t('tray.countLine', { count: rows.length })}</p>
      <ol className="m-0 grid min-h-0 list-none grid-cols-1 gap-2 overflow-y-auto p-0">
        {rows.map((note, index) => <NoteRow key={note.note_id} note={note} number={index + 1} tray={tray} file={fileName(path)}
          onRemove={() => remove(note.note_id, rows[index + 1]?.note_id ?? null)} />)}
      </ol>
    </>}
  </>;
}

interface NoteRowProps {
  note: TrayNote;
  number: number;
  tray: LibraryTray;
  file: string;
  onRemove: () => void;
}

function NoteRow({ note, number, tray, file, onRemove }: NoteRowProps) {
  const { t } = useTranslation('factory');
  const placed = tray.placement(note.note_id);
  const { before, after, cutBefore, cutAfter } = quoteContext(note.anchor, placed);
  const quote = note.anchor.end_quote === null ? note.anchor.quote : `${note.anchor.quote}…${note.anchor.end_quote}`;
  const line = placed && (placed.outcome === 'found' || placed.outcome === 'moved') ? placed.line : note.anchor.block_line;
  const held = tray.isStale(note.note_id) ? 'stale'
    : placed?.outcome === 'changed' || placed?.outcome === 'removed' ? placed.outcome : null;
  return <li className="library-tray-row" data-note-id={note.note_id} data-held={held ?? undefined}>
    <span aria-hidden="true" className="library-tray-number">{number}</span>
    <div className="grid min-w-0 grid-cols-1 gap-1">
      <p className="m-0 break-words font-body text-[12.5px] text-ink-2">
        {cutBefore && '…'}{before}<strong className="font-semibold text-ink">{quote}</strong>{after}{cutAfter && '…'}
      </p>
      <p className="m-0 break-words font-mono text-[11.5px] text-ink-3">{file}:{line}</p>
      {note.note && <p className="m-0 whitespace-pre-wrap break-words font-body text-[12.5px] text-warning-text">{note.note}</p>}
      {held && <p className="m-0 font-body text-[12px] text-ink-3">{t('tray.held.' + held)}</p>}
      {/* Make a to-do opens Capture on the row's passage and note, and the
          note stays in the tray. It quotes the whole passage where the reader
          finds it, and marks the cut between a held long passage's two ends.
          A note a send carries can't leave the tray while that send goes out. */}
      <div className="library-tray-actions">
        <Button variant="link" aria-label={t('tray.makeTodoLabel', { number })} onClick={() => openCapture({
          quote: placed && (placed.outcome === 'found' || placed.outcome === 'moved') ? placed.passage
            : note.anchor.end_quote === null ? note.anchor.quote : `${note.anchor.quote} […] ${note.anchor.end_quote}`,
          note: note.note, origin: { page_id: note.anchor.page_id, session_id: null, url: null, line: line >= 1 ? line : null },
        })}>{t('tray.makeTodo')}</Button>
        <Button variant="link" data-remove=""
          disabled={!tray.connected || tray.busy.has(note.note_id) || tray.sendingNotes.has(note.note_id)}
          aria-label={t('tray.removeLabel', { number })} onClick={onRemove}>{t('tray.remove')}</Button>
      </div>
    </div>
  </li>;
}

/* The words for a send that desktop main's screen check held, by what the
   check saw in the writer's tab. A dialog and a menu take the same step. The
   "esc again to clear" hint shows only over an input that holds text, so it
   takes input_not_clear's own steps, as such an input does. Claude Code's
   "running UserPromptSubmit hooks" row held the send before Cowork typed
   anything, and a message a hook blocks comes back into the input when the
   row clears, so its words wait for the hooks and then ask the user to send
   or delete what came back. A screen that gave no answer in time says so
   and asks for a send again in a moment, since the next read may answer. A
   tab whose screen copy is missing or dropped, or whose terminal process
   went away, stays so until the agent restarts, so its words ask for a
   restart. */
const SCREEN_WORDS: Readonly<Record<ScreenBlocker, string>> = {
  dialog: 'tray.screen.menuOrDialog',
  menu: 'tray.screen.menuOrDialog',
  mode: 'tray.screen.mode',
  insert_unseen: 'tray.screen.insertUnseen',
  interrupting_enter: 'tray.screen.interruptingEnter',
  unrecognized: 'tray.screen.unrecognized',
  unread: 'tray.screen.unread',
  esc_hint: 'tray.reasons.input_not_clear',
  prompt_hooks: 'tray.screen.promptHooks',
  no_mirror: 'tray.screen.noMirror',
  mirror_dropped: 'tray.screen.mirrorDropped',
  host_gone: 'tray.screen.hostGone',
  tool_waits: 'tray.reasons.input_not_clear',
};

/* The screen holds whose words empty the input, or restart the agent, which
   empties it, so they still fit a send that may have left Cowork's words in
   the input. */
const CLEARS_LEFTOVER: ReadonlySet<ScreenBlocker> = new Set<ScreenBlocker>([
  'mode', 'insert_unseen', 'interrupting_enter', 'no_mirror', 'mirror_dropped', 'host_gone',
]);

type Translate = (key: string, vars?: Record<string, unknown>) => string;

/* The words for a send the sidecar held after it restarted, by what the
   writer's Agents row shows, which the agent list keeps reading below full
   watch. Any hook of the writer's brings its watch back to full, so each
   names the step that brings one without typing into an ask or starting a
   turn the user didn't mean: an answer to the open ask, the end of the
   running turn, or, at an idle writer, a message once its tab shows it idle
   with no dialog. The sidecar holds an idle writer's send only when its
   screen doesn't read idle, as with a draft in the input, a dialog that
   raised no hook, or a turn the agent list hasn't seen yet. A row in any
   other state takes no_input_state's own words. */
const RESTART_WORDS: Readonly<Partial<Record<TrayRowAnswer, string>>> = {
  idle: 'tray.watch.restarted',
  working: 'tray.watch.restartedWorking',
  needs_you: 'tray.watch.restartedAsk',
};

/* RESTART_WORDS' key for the writer. An open ask that waits on the user,
   which the Inbox snapshot lists while the row may still read working,
   takes the words that say to answer it. */
function restartWords(writer: Extract<TrayRecipient, { kind: 'writer' }>): string | undefined {
  if (writer.openAsk) return RESTART_WORDS.needs_you;
  return writer.row ? RESTART_WORDS[writer.row] : undefined;
}

/* The words a returned send shows, with the agent's name. A gone tab keeps
   its own words, since nothing in it is left to clear. Otherwise, by the
   first that applies:
   - A send Cowork's Stop cut short says whether Cowork's words may still be
     in the input, and asks for a message in the tab, since the key counter
     holds every send after the stop key until a prompt goes in.
   - A send whose typing stopped because the input didn't match what Cowork
     had typed (otherWords) says so, and asks the user to copy their own
     words before the steps that empty the input: the other words may be a
     prompt of the user's that a hook blocked and Claude Code put back.
   - A send that may have left Cowork's words in the input keeps the screen
     check's words only when they empty the input, and else takes
     input_not_clear's steps.
   - A screen hold shows the screen check's words.
   - no_input_state for a writer Cowork watches below full for a named cause
     says the cause and its step, since it holds every send until the cause
     ends: RESTART_WORDS for a sidecar restart, and for any other cause a
     restart of the agent, which picks up a fixed hook setup. `tAgents` reads
     the cause's words the Agents row shows.
   - Any other send shows its reason's words. */
function returnedText(t: Translate, tAgents: Translate, notice: Extract<TrayNotice, { kind: 'returned' }>, agent: string,
  writer: TrayRecipient): string {
  const vars = { agent };
  if (notice.reason !== 'tab_gone') {
    if (notice.stopped) return t(notice.leftover ? 'tray.stopped.leftover' : 'tray.stopped.cleared', vars);
    if (notice.otherWords) return t('tray.screen.otherWords', vars);
    if (notice.leftover) {
      return t(notice.screen && CLEARS_LEFTOVER.has(notice.screen) ? SCREEN_WORDS[notice.screen] : 'tray.reasons.input_not_clear', vars);
    }
  }
  if (notice.screen) return t(SCREEN_WORDS[notice.screen], vars);
  const cause = writer.kind === 'writer' ? writer.watchCause : null;
  if (notice.reason === 'no_input_state' && cause === 'sidecar_restarted' && writer.kind === 'writer') {
    return t(restartWords(writer) ?? 'tray.reasons.no_input_state', vars);
  }
  if (notice.reason === 'no_input_state' && cause) return t('tray.watch.hooks', { agent, cause: tAgents('watch.causes.' + cause) });
  return t('tray.reasons.' + notice.reason, vars);
}

/* The words a failed send shows. A page Cowork couldn't check fails the
   same way on every send, so its words say why and ask for no send again. */
function failedText(t: (key: string) => string, failure: TraySendFailure): string {
  return t(failure === 'page_check_failed' ? 'tray.reasons.page_check_failed' : 'tray.reasons.failed');
}

interface SendFooterProps {
  tray: LibraryTray;
  writer: TrayRecipient;
  onSend: (sendAnyway?: boolean) => void;
}

/* The footer under the notes: what the last Send did, why Send is off, and
   that Send waits while Cowork reconnects. It shows only with one of them. */
function SendFooter({ tray, writer, onSend }: SendFooterProps) {
  const { t } = useTranslation('factory');
  const { t: tAgents } = useTranslation('factoryAgents');
  const snapshot = useInboxSnapshot();
  /* A notice names the writer by its handle, or by nothing, as a refusal
     before the sidecar made a send does. */
  const agent = (handle: string | null) => {
    const named = handle || (writer.kind !== 'none' ? writer.name : null);
    return named ? trayAgentName(t, snapshot, handleSession(writer, named), named) : t('tray.writerFallback');
  };
  const notice = tray.notice;
  /* Send anyway answers only the send this window just made: a draft found
     before a reload may be long gone, and input_not_clear never offers it.
     Nor does a send that may have left Cowork's words in the input, since
     Send anyway types after whatever the input holds. */
  const anyway = notice?.kind === 'returned' && notice.reason === 'unsent_text' && notice.source === 'send' && !notice.leftover
    && notice.draftSessionId !== undefined && writer.kind === 'writer' && writer.sessionId === notice.draftSessionId && tray.connected;
  if (!notice && tray.connected) return null;
  return <div className="library-tray-footer">
    {notice && <div role="status" className="grid justify-items-start gap-1.5 font-body text-[12.5px] text-warning-text">
      <span>{notice.kind === 'failed' ? failedText(t, notice.failure)
        : returnedText(t, tAgents, notice, agent(notice.agent), writer)}</span>
      {anyway && <Button size="sm" disabled={tray.sending} onClick={() => onSend(true)}>{t('tray.sendAnyway')}</Button>}
    </div>}
    {!tray.connected && <p className="m-0 font-body text-[12px] leading-[18px] text-ink-3">{t('tray.sendWaits')}</p>}
  </div>;
}

/* The returns that keep a row in the Sent tab, with the words the row
   shows: the ones whose message Cowork typed and entered, and Back to tray.
   The message came back into the input or its turn stopped first
   (taken_back), a UserPromptSubmit hook of the user's stopped it
   (stopped_by_hook), the writer's launch ended or Cowork lost track of the
   send (not_delivered), as when the sidecar's sweep returns a send that
   stayed typed, or the user took the send back (taken_back_by_user). The
   sends list holds such a send while its notes are back in the tray and no
   newer send carries them (cowork-server's list_sends), so each return
   keeps its own row, whichever came back last. The not_delivered row says
   only what happened and that the notes are back, since the Notes tab's
   words carry the step. The other rows say all the Notes tab says: Claude
   Code keeps a message a hook stopped in the writer's conversation, so the
   writer may act on the notes, and a second send may give them to it
   twice. Any other reason held the send before Cowork pressed Enter, so its
   return gets no row. */
const SENT_RETURNS: Readonly<Partial<Record<TrayReason, string>>> = {
  taken_back: 'tray.reasons.taken_back',
  stopped_by_hook: 'tray.reasons.stopped_by_hook',
  not_delivered: 'tray.sent.notDelivered',
  taken_back_by_user: 'tray.reasons.taken_back_by_user',
};

/* The key of the words the Sent tab lists the send with as returned, or
   null when the send lists as it stands. A returned send the sends list
   holds takes SENT_RETURNS' words for its reason, or else the Notes tab's.
   A send a stale sends list still holds open takes the words of the return
   the notes list names for it, when that return keeps a row. */
function returnWords(tray: LibraryTray, send: TraySendRow): string | null {
  const reason = tray.returnOf(send);
  if (reason === null) return null;
  if (send.thread_id) return threadReturnKey(reason);
  return SENT_RETURNS[reason] ?? (send.state === 'returned' ? `tray.reasons.${reason}` : null);
}

/* A send the user can resolve or take back to the tray: an open one that
   desktop main is done with. The sidecar refuses Back to tray while the
   send is `sending`, and a `queued` send offers the queue's actions in
   their place. */
function resolvable(send: TraySendRow): boolean {
  return isOpenSend(send) && send.state !== 'sending' && send.state !== 'queued';
}

/* What the Sent tab lists, newest first: the open sends, among which a
   returned send keeps its place, so a row the user took back stays where
   the user pressed Back to tray, and the resolved ones. The return the
   notes list names keeps its own row (`returnedWords`) only while the sends
   list doesn't hold its send, as when a sends read failed before the
   sidecar made it. */
function sentLists(tray: LibraryTray, rows: readonly TraySendRow[]) {
  const newestFirst = [...rows].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const listed = newestFirst.filter(send => tray.listsAsOpen(send) || returnWords(tray, send) !== null);
  const resolved = newestFirst.filter(send => send.state === 'resolved');
  const returned = tray.listedReturn;
  const returnedWords = returned && !rows.some(send => send.send_id === returned.send_id)
    ? SENT_RETURNS[returned.reason] : undefined;
  return { listed, resolved, returned, returnedWords };
}

/* Whether the Sent fold shows: once it lists a send, while its tab is open,
   as right after a Send before the sends list reads the new send, and when
   the sends list failed, so its Retry shows. A page with nothing sent shows
   no fold, nor does one whose sends list hasn't answered yet. */
export function sentShown(tray: LibraryTray): boolean {
  const { rows, failed } = tray.sends;
  if (tray.tab === 'sent' || failed) return true;
  if (!rows) return false;
  const { listed, resolved, returnedWords } = sentLists(tray, rows);
  return listed.length > 0 || resolved.length > 0 || Boolean(returnedWords);
}

/* The number beside Sent: every row the Sent tab lists outside the
   Resolved fold, a returned send's row and the return the notes list names
   included, so the count always matches the rows. It reads 0 while the
   sends list hasn't answered yet. */
function sentCount(tray: LibraryTray): number {
  const { rows } = tray.sends;
  if (!rows) return 0;
  const { listed, returnedWords } = sentLists(tray, rows);
  return listed.length + (returnedWords ? 1 : 0);
}

function SentTab({ tray, focus, onOpenThread }: Pick<TrayCardBodyProps, 'tray' | 'onOpenThread'> & { focus: TrayFocus }) {
  const { t } = useTranslation('factory');
  const { t: library } = useTranslation('factoryLibrary');
  const [confirm, confirmation] = useConfirm();
  /* Only a Proposed send to a Claude Code or Codex tab writer turns its
     Reopen off for a missing CLI, so the tab reads the versions only while
     it lists one. */
  const cli = useCliVersions(tray.sends.rows?.some(send => send.state === 'proposed'
    && (send.harness === 'claude_code' || send.harness === 'codex_tab')) ?? false);
  const { rows, loadedAt, failed, reload } = tray.sends;
  if (failed) return <LoadFailed message={t('tray.sent.loadError')} retry={reload} />;
  if (!rows) return <Placeholder label={t('tray.sent.loading')} />;
  const { listed, resolved, returned, returnedWords } = sentLists(tray, rows);
  const actionable = (send: TraySendRow) => resolvable(send) && returnWords(tray, send) === null;
  /* Resolve folds its row under Resolved, so focus goes to the next open
     send's Resolve, or to the Sent fold's toggle when none follows. */
  async function resolve(sendId: string, next: string | null) {
    if (!await tray.resolve(sendId)) return;
    const row = (id: string) => (element: HTMLElement) => element.dataset.sendId === id;
    focus.when({
      ready: () => !focus.find('[data-open-sends] [data-send-id]', row(sendId)),
      target: () => (next ? focus.find('[data-open-sends] [data-send-id]', row(next))?.querySelector<HTMLElement>('[data-resolve]') : null)
        ?? sentFoldOf(focus),
    });
  }
  function focusReturn(sendId: string) {
    const threadId = rows?.find(send => send.send_id === sendId)?.thread_id;
    if (threadId) onOpenThread?.(threadId);
    else focus.when({ ready: () => true, target: () => notesHeadOf(focus) });
  }
  async function takeBack(sendId: string) {
    if (await tray.takeBack(sendId)) focusReturn(sendId);
  }
  /* A Retry or Ask again that gave the notes back folds Sent, and focus
     goes to the title of the notes in the tray, as after Back to tray. One
     that went takes the row's Retry away, so focus goes to the row's
     Resolve, or to the Sent fold's toggle while the send waits in the
     queue. One the sidecar flagged again keeps its Retry, which takes
     focus. One whose writer ended since takes the row's Retry away and
     waits, Proposed, so focus goes to the row's Reopen, or its Resolve
     while Reopen is off. */
  async function retry(sendId: string, transfer = false) {
    const outcome = await tray.retry(sendId, transfer);
    const row = () => focus.find('[data-open-sends] [data-send-id]', element => element.dataset.sendId === sendId);
    if (outcome?.kind === 'returned') focusReturn(sendId);
    else if (outcome?.kind === 'attention') {
      focus.when({ ready: () => true, target: () => row()?.querySelector<HTMLElement>('[data-retry], [data-resolve]') ?? sentFoldOf(focus) });
    } else if (outcome?.kind === 'already_retried') {
      focus.when({ ready: () => true, target: () => sentFoldOf(focus) });
    } else if (outcome?.kind === 'proposed') {
      focus.when({ ready: () => !row()?.querySelector('[data-retry]'),
        target: () => row()?.querySelector<HTMLElement>('[data-reopen]:not([disabled]), [data-resolve]') ?? sentFoldOf(focus) });
    } else if (outcome?.kind === 'typed' || outcome?.kind === 'queued' || outcome?.kind === 'already_transferred') {
      focus.when({ ready: () => !transfer || !row()?.matches('[data-transferable]'),
        target: () => row()?.querySelector<HTMLElement>('[data-resolve]') ?? sentFoldOf(focus) });
    }
  }
  /* A Proposed send's Reopen. One that went, as a reopened writer or notes
     typed into its live tab, takes the row's Reopen away, so focus goes to
     the row's Resolve, or to the Sent fold's toggle once the row left. One
     that gave the notes back folds Sent, and focus goes to the title of the
     notes in the tray. One that didn't go turned the row's Reopen off while
     it ran, so focus goes back to it once it is on again, or to the row's
     Resolve when the row no longer offers it. A Codex · MindsHub or Anton
     writer's Reopen opens its Chat, which takes focus. */
  async function reopen(sendId: string) {
    const outcome = await tray.reopen(sendId, title => confirm({ title, destructive: true }));
    if (!outcome || outcome.kind === 'composer') return;
    const row = () => focus.find('[data-open-sends] [data-send-id]', element => element.dataset.sendId === sendId);
    if (outcome.kind === 'returned') focusReturn(sendId);
    else if (outcome.kind === 'reopened' || outcome.kind === 'typed' || outcome.kind === 'queued' || outcome.kind === 'attention'
      || outcome.kind === 'transcript_missing') {
      /* While busy, both Reopen and Resolve are disabled. Wait for Resolve
         to be usable. A missing transcript leaves Reopen on for a recheck. */
      focus.when({
        ready: () => !row()?.querySelector('[data-resolve][disabled]')
          && (outcome.kind === 'transcript_missing' || !row()?.querySelector('[data-reopen]:not([disabled])')),
        target: () => row()?.querySelector<HTMLElement>('[data-resolve]') ?? sentFoldOf(focus),
      });
    } else {
      focus.when({ ready: () => !row()?.querySelector('[data-resolve][disabled]'),
        target: () => row()?.querySelector<HTMLElement>('[data-reopen]:not([disabled]), [data-resolve]') ?? sentFoldOf(focus) });
    }
  }
  /* Remove on a queued send folds Sent, and focus goes to the title of the
     notes in the tray, where its notes came back, as after Back to tray. */
  const queueAct: QueueAct = async action => {
    const outcome = await tray.queueAct(action);
    if (outcome.kind === 'removed') focusReturn(action.id);
    return outcome;
  };
  return <>
    {!tray.connected && loadedAt !== null && <StaleBar>{t('tray.sent.reconnecting', { time: clockTime(loadedAt) })}</StaleBar>}
    {listed.length === 0 && resolved.length === 0 && !returnedWords
      ? <Empty title={t('tray.sent.emptyTitle')} body={t('tray.sent.emptyBody')} />
      : <div className="grid min-h-0 gap-2 overflow-y-auto">
        {returned && returnedWords && <ul className="m-0 grid list-none gap-2 p-0">
          <ReturnedRow returned={returned} words={returnedWords} writer={tray.recipient} />
        </ul>}
        {listed.length > 0 && <ul data-open-sends="" className="m-0 grid list-none gap-2 p-0">
          {listed.map((send, index) => <SentRow key={send.send_id} send={send} tray={tray} cli={cli} onOpenThread={onOpenThread}
            onResolve={() => resolve(send.send_id, listed.slice(index + 1).find(actionable)?.send_id ?? null)}
            onTakeBack={() => takeBack(send.send_id)} onRetry={() => retry(send.send_id)} onTransfer={() => retry(send.send_id, true)}
            onReopen={() => { void reopen(send.send_id); }} onQueueAct={queueAct} />)}
        </ul>}
        {resolved.length > 0 && <Collapsible variant="compact" title={library('traySent.resolvedCount', { count: resolved.length })}>
          <ul className="m-0 grid list-none gap-2 p-0">
            {resolved.map(send => <SentRow key={send.send_id} send={send} tray={tray} />)}
          </ul>
        </Collapsible>}
      </div>}
    {confirmation}
  </>;
}

function sentAge(t: (key: string, vars?: Record<string, unknown>) => string, at: string, now: number): string {
  const elapsed = Math.max(0, now - Date.parse(at));
  if (elapsed < MINUTE) return t('tray.sent.justNow');
  if (elapsed < HOUR) return t('tray.sent.minutesAgo', { count: Math.floor(elapsed / MINUTE) });
  if (elapsed < DAY) return t('tray.sent.hoursAgo', { count: Math.floor(elapsed / HOUR) });
  return dayLabel(at, now, currentLocale());
}

/* A Sent row's head, as E-Sends-Back's .sdi .t1 draws it: the writer's
   name, the note count and the time on one line, centered and 8 px apart. */
const ROW_HEAD = 'm-0 flex items-center gap-2 font-body text-[12px] text-ink-3';
/* A Sent row's state line, as the board's .sdi .sx draws it: a flex line
   in its state's tone. The cyan is the boards' cyan-300 on the dark theme
   and the accent's dark shade on the light one, as the Library byline's
   link draws it. */
export const STATE_LINE = 'm-0 flex items-center gap-1.5 font-body text-[12.5px]';
const CYAN = 'text-accent-2 dark:text-cyan-300';
export const STATE_TONE: Partial<Record<TraySendRow['state'], string>> = {
  typed: CYAN, next_step: CYAN, read: CYAN, answered: 'text-[color:var(--success)]', resolved: 'text-ink-3',
  needs_attention: 'text-warning-text', proposed: 'text-warning-text',
};

interface SentRowProps extends Pick<TrayCardBodyProps, 'onOpenThread'> {
  send: TraySendRow;
  tray: LibraryTray;
  /* Each open row's actions, which a Resolved row doesn't take. */
  onResolve?: () => void;
  onTakeBack?: () => void;
  /* Retry on a `needs_attention` send, Ask again on a `finished_unanswered` one. */
  onRetry?: () => void;
  onTransfer?: () => void;
  /* Reopen on a `proposed` send, whose writer ended. */
  onReopen?: () => void;
  /* Desktop main's CLI versions, which turn a hosted writer's Reopen off
     while its harness isn't on this laptop. */
  cli?: FactoryCliVersions | null;
  /* The actions on a queued send, which only an open row takes. */
  onQueueAct?: QueueAct;
}

/* A send's row: who it went to, how many notes, when, and what the writer
   did with it. An open send desktop main is done with offers Resolve, then
   Back to tray, which wrap onto a second line when the row is too narrow.
   A queued send says why it waits on its state line, "Queued: …", as the
   board does, and offers the queue's actions instead (QueuedSend). So does a `sending` send that desktop main's queue still
   holds, as while a release check runs, so its line, its buttons and an
   open editor stay through the check. One the queue marks as typing reads
   "Sending…" and offers no action, though an editor already open stays.
   A send that came back says why with its return's words (returnWords), as
   the Notes tab does, offers neither, and draws the board's amber attention
   border (.sdi.att). So does a send that stalled after it left the tray
   with "Needs attention: …" and its reason's words. One whose reading turn
   ended unanswered reads "… finished without answering" in the plain state
   line's tone. Both offer Retry or Ask again before Resolve and Back to
   tray (stalledLine). A send to an ended writer reads "Proposed: …" with
   the attention border, as board E-Sends draws it, and offers "Reopen
   <agent>" and Send to the coordinator before Resolve and Back to tray.
   Reopen is off, with its reason under the state line, while the sidecar
   says why it can't reopen (TRAY_REOPEN_OFFS), naming the agent that holds
   the writer's branch when it knows it, or while the writer's CLI is
   missing, which wins over a transcript the sidecar marked gone. That
   transcript's reason leaves Reopen on, since Reopen checks the transcript
   again before it records the go. Reopen is gone once a reopen used the
   go: the row then reads "Reopening <agent>…" until the writer reads the
   notes, with neither Reopen nor Send to the coordinator, and with the
   sidecar's reason under it when one applies whatever the go's state, as a
   closed work item. A row that offers no Send to the coordinator, after a
   used go or in a project with no coordinator, words its reason and a
   refused Reopen's alert without the coordinator. A Reopen that a
   Library folder over the writer's agent config folders, an extra folder
   or a skill stopped names it in the row's alert, as the agent's page
   does, also once the send moves to Needs attention. A send queued for a
   coordinator that is gone (coordinatorGoneFor) never types: its state line
   says so in place of the queue's, with the attention border, and points to
   Remove, which gives its notes back to the tray. */
function SentRow({ send, tray, cli = null, onResolve, onTakeBack, onRetry, onTransfer, onReopen, onQueueAct, onOpenThread }: SentRowProps) {
  const { t } = useTranslation('factory');
  const { t: library } = useTranslation('factoryLibrary');
  const returned = returnWords(tray, send);
  const { agent, holder, now, proposed, off, reopenBlocked, stalled, typing, waits, shownState, reason, why, state } = useSendStatus(send, cli, returned);
  /* The row offers no Send to the coordinator, so its words name none. */
  const alone = !tray.canTransfer(send);
  const retryError = tray.retryError(send.send_id);
  const refusal = typeof retryError === 'object' && 'refusal' in retryError ? namedRefusalWords(retryError.refusal, agent, t) : null;
  const namedLine = typeof retryError === 'object' && 'overlap' in retryError ? libraryFolderOverlapText(retryError.overlap, t)
    : refusal && <>{refusal.title && <span className="block font-semibold">{refusal.title}</span>} {refusal.body}</>;
  const gone = waits && reason === 'stopped' && tray.connected && tray.coordinatorGoneFor(send);
  const tone = returned || gone ? 'text-warning-text' : STATE_TONE[shownState] ?? 'text-ink-2';
  const busy = tray.busy.has(send.send_id);
  const reopenOff = reopenBlocked || retryError === 'checkout_unavailable';
  /* Why Reopen is off: what the sidecar says of the send, or what the last click found. */
  const offCause = off ?? (retryError === 'checkout_unavailable' ? retryError : null);
  const offWords = offCause ? library((alone ? 'traySent.reopenOffAlone.' : 'traySent.reopenOff.')
    + (offCause === 'branch_held' && !proposed?.held_by ? 'branch_held_unnamed' : offCause), { agent, holder }) : undefined;
  /* The first way on that works, then Resolve, are the row's two buttons.
     Any other way on, and Back to tray, go in its ⋯ menu, where a Reopen
     that is off says why. */
  const reopen = proposed && proposed.go !== 'used' && onReopen && retryError !== 'refused' && { key: 'reopen',
    label: library('traySent.reopen', { agent }), onClick: onReopen };
  const starting = busy && tray.startingCoordinator;
  const [next, ...others] = [
    stalled && onRetry && retryError !== 'refused' && { key: 'retry',
      label: library(send.state === 'finished_unanswered' ? 'traySent.askAgain' : 'traySent.retry'), onClick: onRetry },
    !reopenOff && reopen,
    onTransfer && tray.canTransfer(send) && { key: 'transfer',
      label: starting ? library('pageView.startingCoordinator') : library('trayDelivery.transfer'), onClick: onTransfer },
    reopenOff && reopen,
  ].filter(action => !!action);
  const actions = !returned && resolvable(send) && tray.connected && (onResolve || onTakeBack) ? [
    next,
    onResolve && { key: 'resolve', label: t('tray.sent.resolve'), onClick: onResolve },
    ...others,
    onTakeBack && { key: 'take-back', label: send.thread_id ? library('margin.withdraw') : t('tray.sent.takeBack'), onClick: onTakeBack },
  ].filter(action => !!action) : [];
  /* The ⋯ menu closes on Send to the coordinator, so the row's state line
     says that the coordinator starts. */
  const startsUnseen = starting && actions.slice(2).some(({ key }) => key === 'transfer');
  return <li className="library-tray-sent" data-send-id={send.send_id}
    data-transferable={actions.some(({ key }) => key === 'transfer') ? '' : undefined}
    data-returned={returned ? tray.returnOf(send) ?? undefined : undefined}
    data-attention={returned || gone || (stalled && send.state === 'needs_attention') || send.state === 'proposed' ? '' : undefined}>
    <p className={ROW_HEAD}>
      <strong className="text-[13px] font-medium text-ink">{t('tray.sent.to', { agent })}</strong>
      <span>· {t('tray.sent.notes', { count: send.note_count })}</span>
      <time dateTime={send.created_at} title={dateTitle(send.created_at, currentLocale())} className="ml-auto shrink-0">{sentAge(t, send.created_at, now)}</time>
    </p>
    <p className={`${STATE_LINE} ${tone}`} data-reason={why ? reason ?? undefined : undefined}>
      {gone ? library('traySent.coordinatorGone', { agent }) : startsUnseen ? library('pageView.startingCoordinator') : state}
    </p>
    {off && <p className={`${STATE_LINE} text-ink-2`} data-reopen-off={off}>{offWords}</p>}
    {!returned && send.harness === 'anton' && send.state === 'read' && <p className={STATE_LINE}>{library('trayDelivery.typedChat')}</p>}
    {(waits || typing) && onQueueAct && <QueuedSend send={send} act={onQueueAct} typing={typing} />}
    {!returned && send.state === 'answered' && Boolean(send.passages?.length) && <>
      {send.reply && <div className="min-w-0 border-0 border-s-2 border-solid border-line-2 ps-2">
        <ThreadReply text={send.reply} />
      </div>}
      {send.answered_version !== null && <p className="m-0 text-[12.5px] text-ink-2">
        {library('versions.saved', { writer: agent, version: send.answered_version })}
      </p>}
      {onOpenThread && <Button size="sm" className="justify-self-start" onClick={() => onOpenThread(send.send_id)}>
        {t('tray.sent.openThread')}
      </Button>}
    </>}
    {/* A send that waits for its stopped coordinator offers its resume
        here, as the agent page's queue does. */}
    {waits && reason === 'stopped' && tray.connected && tray.resumesCoordinatorOf(send) && <Button size="sm"
      className="justify-self-start" data-resume-coordinator="" disabled={busy} onClick={() => void tray.startCoordinatorFor(send.send_id)}>
      {busy && tray.startingCoordinator ? library('pageView.startingCoordinator') : t('agent.resumeAgent', { agent })}
    </Button>}
    {waits && typeof retryError === 'string' && isOneOf(COORDINATOR_ERRORS, retryError) && <p role="alert"
      className="m-0 font-body text-[12.5px] font-medium text-danger">{library(coordinatorAlert(retryError))}</p>}
    {!returned && <TrayStartAction send={send} />}
    {stalled && retryError && <p role="alert" className="m-0 font-body text-[12.5px] font-medium text-danger">
      {typeof retryError === 'object' ? namedLine : isOneOf(STORE_FAILURES, retryError) ? t('tray.failures.' + retryError)
        : library(retryError === 'refused' ? 'traySent.retryRefused'
        : isOneOf(COORDINATOR_ERRORS, retryError) ? coordinatorAlert(retryError) : 'traySent.retryFailed')}
    </p>}
    {proposed && retryError && retryError !== off && <p role="alert" className="m-0 font-body text-[12.5px] font-medium text-danger">
      {typeof retryError === 'object' ? namedLine : isOneOf(STORE_FAILURES, retryError) ? t('tray.failures.' + retryError)
        : reopenAlert(retryError, proposed.go, alone, agent, t, library)}
    </p>}
    {actions.length > 0 && <div className="flex min-w-0 items-center gap-1.5">
      {actions.slice(0, 2).map(({ key, label, onClick }) => <Button key={key} size="sm" className="min-w-0" {...{ [`data-${key}`]: '' }}
        disabled={busy || (key === 'reopen' && reopenOff)} onClick={onClick}><span className="truncate">{label}</span></Button>)}
      <MoreMenu items={actions.slice(2).map(({ key, label, onClick }) => ({ id: key, label, onClick, disabled: busy || (key === 'reopen' && reopenOff),
        offReason: busy ? t('actionBusy') : offWords }))} />
    </div>}
  </li>;
}

/* A Sent row's errors for a click that brings the coordinator first. */
const COORDINATOR_ERRORS = ['coordinator', 'coordinator_starting', 'coordinator_replacing'] as const;

/* The row's alert for a bring that didn't come to `ready`: the coordinator
   didn't start, is still starting, or a Replace card holds sends to it. */
function coordinatorAlert(error: (typeof COORDINATOR_ERRORS)[number]): string {
  return error === 'coordinator_starting' ? 'traySent.coordinatorStarting'
    : error === 'coordinator_replacing' ? 'traySent.coordinatorReplacing' : 'traySent.coordinatorNotStarted';
}

/* A Proposed send's alert for a Reopen that didn't go. A go the reopen
   used reads as refused, since the row offers no Reopen on it then, as
   when the reopen's answer was lost after it used the go. A refusal names
   Send to the coordinator only while the row offers it (`alone` false). */
function reopenAlert(
  error: Exclude<TrayRetryError, object>, go: TrayReopenGo, alone: boolean, agent: string, t: Translate, library: Translate,
): string {
  if (isOneOf(COORDINATOR_ERRORS, error)) return library(coordinatorAlert(error));
  if (error === 'checkout_unavailable') return library((alone ? 'traySent.reopenOffAlone.' : 'traySent.reopenOff.') + error, { agent });
  if (error === 'anton_too_old') return t('launch.refusals.anton_too_old');
  if (error === 'window_proof_required') return library('traySent.reopenNotRecorded', { agent, reason: library('edit.reasons.window_proof_required') });
  if (isOneOf(TRAY_HOOKS_REFUSALS, error)) return library('traySent.reopenHooks.' + error, { agent });
  if (error !== 'refused' && go !== 'used') return library('traySent.reopenFailed', { agent });
  return library(alone ? 'traySent.reopenRefusedAlone' : 'traySent.reopenRefused', { agent });
}

/* A queued send's actions under its "Queued: …" line: the ones its reason
   offers (queuedReason), and under them, on a row of its own, the line that
   says why Send now stays off (useOffLine). Copy as
   Markdown copies its notes with their quotes and line links, and Edit
   opens a box for each note's own words under its quote. The sends list
   holds a queued send's notes, and none while a release check has it
   `sending`, so the row keeps the notes it last read queued meanwhile.
   While the queue types the send (`typing`), the row's state line reads
   "Sending…", and only an editor already open stays. */
function QueuedSend({ send, act, typing }: { send: TraySendRow; act: QueueAct; typing: boolean }) {
  const { t } = useTranslation('factory');
  const { store, state } = useSendQueue();
  const snapshot = useInboxSnapshot();
  const [editing, setEditing] = useState(false);
  const moreButton = useMoreButton(editing);
  const [notes, setNotes] = useState(send.notes);
  if (send.state === 'queued' && send.notes !== notes) setNotes(send.notes);
  const item = findItem(state.snapshot, send.send_id);
  const reason = queuedReason(send, item);
  const agent = trayAgentName(t, snapshot, send.session_id, send.agent_name);
  const off = useOffLine(agent, reason, item?.screen, item?.cause, item?.sendNowOff);
  const hasNotes = notes.length > 0;
  async function markdown(): Promise<string | null> {
    return hasNotes ? trayMarkdown(send.page_id, notes, line => t('sendQueue.lineLink', { line })) : null;
  }
  function edit() {
    if (hasNotes) setEditing(true);
    else store.notice(send.send_id, { kind: 'notes_unread' });
  }
  return <>
    {editing
      ? <QueuedNotesEditor id={send.send_id} notes={notes} onDone={() => setEditing(false)} act={act} />
      : !typing && <>
        <div className="flex gap-1.5">
          <QueuedActions id={send.send_id} reason={reason} screen={item?.screen} cause={item?.cause}
            sendNowOff={item?.sendNowOff} off={off} markdown={markdown} onEdit={edit} moreButton={moreButton} act={act} />
        </div>
        <OffLine line={off} />
      </>}
    <NoticeLine id={send.send_id} agent={agent} />
  </>;
}

/* The row of a return the notes list names with one of SENT_RETURNS, for a
   send the sends list doesn't hold: who it went to, when it came back, and
   `words`, the key of its words there, with the board's amber attention
   border, and how many notes it gave back, as a SentRow counts them. It
   offers no Resolve, since its notes are in the tray again. The return
   names the page's writer by its handle alone. */
function ReturnedRow({ returned, words, writer }: { returned: TrayReturned; words: string; writer: TrayRecipient }) {
  const { t } = useTranslation('factory');
  const now = useNow();
  const snapshot = useInboxSnapshot();
  const agent = trayAgentName(t, snapshot, handleSession(writer, returned.agent_name), returned.agent_name);
  return <li className="library-tray-sent" data-send-id={returned.send_id} data-attention="">
    <p className={ROW_HEAD}>
      <strong className="text-[13px] font-medium text-ink">{t('tray.sent.to', { agent })}</strong>
      <span>· {t('tray.sent.notes', { count: returned.note_count })}</span>
      <time dateTime={returned.returned_at} title={dateTitle(returned.returned_at, currentLocale())} className="ml-auto shrink-0">{sentAge(t, returned.returned_at, now)}</time>
    </p>
    <p className={`${STATE_LINE} text-warning-text`}>{t(words, { agent })}</p>
  </li>;
}
