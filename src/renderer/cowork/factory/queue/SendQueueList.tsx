/*
 * A hosted tab's queue: "Queued for {agent}:" and each waiting item, oldest
 * first, under the agent's row in Agents, at the foot of its Terminal, and
 * in the coordinator's panel. It shows nothing while the queue is empty. An
 * item quotes the user's own words: a text send's text, and a tray send's
 * notes (queuedWords). An item a release types now reads "Sending…" and
 * offers no action, and an editor already open on it stays. Its lines name
 * the agent as its tab, its Agents row and End agent's confirm do
 * (agentTitle), such as "Build", and by the handle desktop main names, such
 * as build-3f9a1c2e, only while the Inbox snapshot doesn't list the agent.
 */
import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { isOneOf, type TraySendRowNote } from '../../../../shared/factory-contract';
import { FIXED_LINE_BOXES, type QueuedItem as QueuedItemRecord } from '../../../../shared/factory-send-queue';
import { useTranslation } from '../../../lib/i18n';
import { agentTitle } from '../agents/agentsLabels';
import type { InboxAgent, WatchCause } from '../inbox/inboxModel';
import { trayMarkdown } from '../library/trayMarkdown';
import { writerWatchCause } from '../library/trayModel';
import { listTraySends } from '../library/trayRequests';
import { focusIfLost, NoticeLine, OffLine, QueuedActions, QueuedNotesEditor, QueuedTextEditor, ReasonLine, useMoreButton, useOffLine, type QueueAct } from './QueuedItem';
import { NoteResumeButton, offersNoteResume, type NoteResumeRow } from '../resume/NoteResumeButton';
import { queuedWords } from './queueModel';
import { queueOf, useSendQueue, type SendQueueStore } from './sendQueueStore';
import './send-queue.css';

const NOTES_TIMEOUT_MS = 10_000;
/* How long a read that finds the send `sending` waits before it reads the
   sends list again. */
const NOTES_RETRY_MS = 500;
/* A row whose read failed, as while the sidecar restarts, reads again this
   many times, this far apart, so its words still show. */
const NOTES_REREADS = 5;
const NOTES_REREAD_MS = 3_000;

/* A queued tray send's notes, read from the sidecar's sends list, which
   holds them while the send waits. A release check moves the send to
   `sending`, which lists no notes, until desktop main holds it again or
   types it, so a read that finds it `sending` reads again. Null when a read
   fails, the send left the queue, or it stays `sending` past the read's
   time. */
async function queuedNotes(pageId: string, sendId: string): Promise<readonly TraySendRowNote[] | null> {
  const signal = AbortSignal.timeout(NOTES_TIMEOUT_MS);
  try {
    for (;;) {
      const sends = await listTraySends(pageId, signal);
      const send = sends.find(candidate => candidate.send_id === sendId);
      if (send?.state === 'queued') return send.notes;
      if (send?.state !== 'sending') return null;
      await new Promise(resolve => { setTimeout(resolve, NOTES_RETRY_MS); });
      signal.throwIfAborted();
    }
  } catch {
    return null;
  }
}

/* A queued tray send's notes, read when its row shows and again after each
   edit desktop main took from the window, so the row quotes the words the
   send carries now. Null for a text send, and until a read answers; a read
   that fails keeps the notes read before and reads again (NOTES_REREADS). */
function useShownNotes(item: QueuedItemRecord): readonly TraySendRowNote[] | null {
  const { state } = useSendQueue();
  const edits = state.edits.get(item.id) ?? 0;
  const pageId = item.kind === 'tray' ? item.pageId : null;
  const [notes, setNotes] = useState<readonly TraySendRowNote[] | null>(null);
  useEffect(() => {
    if (pageId === null) return undefined;
    let live = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const read = (left: number) => {
      void queuedNotes(pageId, item.id).then(notes => {
        if (!live) return;
        if (notes) setNotes(notes);
        else if (left > 0) retry = setTimeout(() => read(left - 1), NOTES_REREAD_MS);
      });
    };
    read(NOTES_REREADS);
    return () => { live = false; clearTimeout(retry); };
  }, [pageId, item.id, edits]);
  return notes;
}

/* An item's words, whole, in a box that scrolls once they run past its
   height (send-queue.css). While it scrolls it is a tab stop with a name, so
   the keyboard can scroll it, as ScrollBox is; words that fit take none. */
function QueuedWords({ words, agent }: { words: readonly string[]; agent: string }) {
  const { t } = useTranslation('factory');
  const box = useRef<HTMLParagraphElement>(null);
  const [scrolls, setScrolls] = useState(false);
  const all = words.join('\n');
  useEffect(() => {
    const node = box.current;
    if (!node) return undefined;
    const measure = () => setScrolls(node.scrollHeight > node.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [all]);
  const stop = scrolls ? { tabIndex: 0, role: 'group', 'aria-label': t('sendQueue.textLabel', { agent }) } : null;
  return <p ref={box} className="factory-send-queue__text" title={all || undefined} {...stop}>
    {words.map((said, index) => <Fragment key={index}>{index > 0 && ' '}<q>{said}</q></Fragment>)}
  </p>;
}

/* Moves focus to the next item's ⋯ button, or the last one's, once the
   user's Remove, Send now or Send anyway took its own item and its buttons
   with it. An action that left the item queued moves no focus when the item
   goes later. */
function useFocusAfterLeave(items: readonly QueuedItemRecord[], act: QueueAct) {
  const list = useRef<HTMLOListElement>(null);
  const leaving = useRef<{ id: string; index: number } | null>(null);
  useLayoutEffect(() => {
    const gone = leaving.current;
    if (!gone || items.some(item => item.id === gone.id)) return;
    leaving.current = null;
    const row = list.current?.children[Math.min(gone.index, items.length - 1)];
    focusIfLost(row?.querySelector<HTMLElement>('[aria-haspopup="menu"]'));
  }, [items]);
  const actThenFocus: QueueAct = async action => {
    if (action.action !== 'remove' && action.action !== 'send_now' && action.action !== 'send_anyway') return act(action);
    leaving.current = { id: action.id, index: items.findIndex(item => item.id === action.id) };
    const outcome = await act(action);
    if (outcome.kind !== 'removed' && outcome.kind !== 'typed' && leaving.current?.id === action.id) leaving.current = null;
    return outcome;
  };
  return { list, act: actThenFocus };
}

const NO_ITEMS: readonly QueuedItemRecord[] = [];

function QueueRow({ item, agent, store, act, watchCause, resume }: {
  item: QueuedItemRecord; agent: string; store: SendQueueStore; act: QueueAct; watchCause: WatchCause | null;
  /* The agent's row when its note Resume applies (offersNoteResume), else null. */
  resume: NoteResumeRow | null;
}) {
  const { t } = useTranslation('factory');
  /* Edit's state: closed, a text send's editor, or a tray send's editor
     over the notes read when Edit was pressed. */
  const [editing, setEditing] = useState<'text' | readonly TraySendRowNote[] | null>(null);
  const moreButton = useMoreButton(editing !== null);
  const typing = item.typing === true;
  /* The row offers its actions while no editor is open and the item isn't
     typing, and the line that says why Send now stays off goes with them. */
  const offers = editing === null && !typing;
  const off = useOffLine(agent, item.reason, item.screen, item.cause, item.sendNowOff);
  const notes = useShownNotes(item);
  const words = item.kind === 'text' ? [item.text] : notes ? queuedWords(notes) : [];
  const lineLabel = (line: number) => t('sendQueue.lineLink', { line });

  async function markdown(): Promise<string | null> {
    if (item.kind === 'text') return item.text;
    const notes = await queuedNotes(item.pageId, item.id);
    return notes && trayMarkdown(item.pageId, notes, lineLabel);
  }

  async function edit() {
    if (item.kind === 'text') {
      setEditing('text');
      return;
    }
    store.notice(item.id, null);
    const notes = await queuedNotes(item.pageId, item.id);
    if (notes) setEditing(notes);
    else store.notice(item.id, { kind: 'notes_unread' });
  }

  return <li data-queued-id={item.id} data-reason={item.reason} data-typing={typing ? '' : undefined}>
    <div className="factory-send-queue__item">
      <div className="factory-send-queue__said">
        <QueuedWords words={words} agent={agent} />
        {typing
          ? <p className="factory-send-queue__line">{t('sendQueue.sending')}</p>
          : item.reason === 'stopped' && resume
            ? <div className="factory-send-queue__hold">
              <ReasonLine reason={item.reason} agent={agent} watchCause={watchCause} screen={item.screen} cause={item.cause} />
              <NoteResumeButton agent={resume} name={agent} size="xs" />
            </div>
            : <ReasonLine reason={item.reason} agent={agent} watchCause={watchCause} screen={item.screen} cause={item.cause} />}
        {offers && <OffLine line={off} />}
      </div>
      {(offers || item.kind === 'tray') && <div className="factory-send-queue__actions">
        {item.kind === 'tray' && <small>{t('sendQueue.itemNotes', { count: item.noteCount })}</small>}
        {offers && <QueuedActions id={item.id} reason={item.reason} screen={item.screen} cause={item.cause}
          sendNowOff={item.sendNowOff} off={off} markdown={markdown}
          onEdit={item.kind === 'text' && isOneOf(FIXED_LINE_BOXES, item.box) ? undefined : () => { void edit(); }} moreButton={moreButton} act={act} />}
      </div>}
    </div>
    {editing === 'text' && item.kind === 'text'
      && <QueuedTextEditor id={item.id} text={item.text} agent={agent} onDone={() => setEditing(null)} />}
    {editing !== null && editing !== 'text'
      && <QueuedNotesEditor id={item.id} notes={editing} onDone={() => setEditing(null)} />}
    <NoticeLine id={item.id} agent={agent} />
  </li>;
}

interface SendQueueListProps {
  sessionId: string | null | undefined;
  /* The agent's row in the Inbox snapshot, whose watch cause an item's line
     names. Null or undefined while the snapshot doesn't list the agent. */
  session: InboxAgent | null | undefined;
  /* An item held until the agent resumes offers the agent's note Resume
     beside its line (NoteResumeButton). Off where the view offers its own
     way back, as the coordinator's Restart card does. */
  offersResume?: boolean;
  className?: string;
}

export function SendQueueList({ sessionId, session, offersResume = true, className }: SendQueueListProps) {
  const { t } = useTranslation('factory');
  const { store, state } = useSendQueue();
  const headingId = useId();
  const queue = sessionId ? queueOf(state, sessionId) : null;
  const { list, act } = useFocusAfterLeave(queue?.items ?? NO_ITEMS, store.act);
  if (!queue) return null;
  const watchCause = writerWatchCause(session ?? null);
  const agent = session ? agentTitle(t, session) : queue.agentName;
  const resume = offersResume && offersNoteResume(session) ? session : null;
  return <section className={className ? `factory-send-queue ${className}` : 'factory-send-queue'} aria-labelledby={headingId}
    data-send-queue={queue.sessionId}>
    <h3 id={headingId} className="factory-send-queue__heading">{t('sendQueue.heading', { agent })}</h3>
    <ol ref={list} className="factory-send-queue__items">
      {queue.items.map(item => <QueueRow key={item.id} item={item} agent={agent} store={store} act={act} watchCause={watchCause} resume={resume} />)}
    </ol>
  </section>;
}
