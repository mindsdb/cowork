/*
 * A hosted tab's queue: "Queued for {agent}:" and each waiting item, oldest
 * first, under the agent's row in Agents, at the foot of its Terminal, and
 * in the coordinator's panel. It shows nothing while the queue is empty.
 */
import { useId, useState } from 'react';
import type { TraySendRowNote } from '../../../../shared/factory-contract';
import type { QueuedItem as QueuedItemRecord } from '../../../../shared/factory-send-queue';
import { useTranslation } from '../../../lib/i18n';
import type { InboxAgent, WatchCause } from '../inbox/inboxModel';
import { trayMarkdown } from '../library/trayMarkdown';
import { writerWatchCause } from '../library/trayModel';
import { listTraySends } from '../library/trayRequests';
import { NoticeLine, QueuedActions, QueuedNotesEditor, QueuedTextEditor, ReasonLine } from './QueuedItem';
import { queueOf, useSendQueue, type SendQueueStore } from './sendQueueStore';
import './send-queue.css';

const NOTES_TIMEOUT_MS = 10_000;

/* A queued tray send's notes, read from the sidecar's sends list, which
   holds them while the send waits. Null when the read fails or the send
   left the queue. */
async function queuedNotes(pageId: string, sendId: string): Promise<readonly TraySendRowNote[] | null> {
  try {
    const sends = await listTraySends(pageId, AbortSignal.timeout(NOTES_TIMEOUT_MS));
    const send = sends.find(candidate => candidate.send_id === sendId);
    return send && send.state === 'queued' ? send.notes : null;
  } catch {
    return null;
  }
}

function QueueRow({ item, store, watchCause }: { item: QueuedItemRecord; store: SendQueueStore; watchCause: WatchCause | null }) {
  const { t } = useTranslation('factory');
  /* Edit's state: closed, a text send's editor, or a tray send's editor
     over the notes read when Edit was pressed. */
  const [editing, setEditing] = useState<'text' | readonly TraySendRowNote[] | null>(null);
  const agent = item.agentName;
  const words = item.kind === 'text' ? item.text : item.summary;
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

  return <li data-queued-id={item.id} data-reason={item.reason}>
    <div className="code-prompt-queue__item">
      <p title={words}><q>{words}</q></p>
      {item.kind === 'tray' && <small>{t('sendQueue.itemNotes', { count: item.noteCount })}</small>}
      {editing === null && <div className="code-prompt-queue__actions">
        <QueuedActions id={item.id} reason={item.reason} screen={item.screen} markdown={markdown} onEdit={() => { void edit(); }} />
      </div>}
    </div>
    <ReasonLine reason={item.reason} agent={agent} watchCause={watchCause} />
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
  className?: string;
}

export function SendQueueList({ sessionId, session, className }: SendQueueListProps) {
  const { t } = useTranslation('factory');
  const { store, state } = useSendQueue();
  const headingId = useId();
  const queue = sessionId ? queueOf(state, sessionId) : null;
  if (!queue) return null;
  const watchCause = writerWatchCause(session ?? null);
  return <section className={className ? `factory-send-queue ${className}` : 'factory-send-queue'} aria-labelledby={headingId}
    data-send-queue={queue.sessionId}>
    <h3 id={headingId} className="factory-send-queue__heading">{t('sendQueue.heading', { agent: queue.agentName })}</h3>
    <ol className="factory-send-queue__items">
      {queue.items.map(item => <QueueRow key={item.id} item={item} store={store} watchCause={watchCause} />)}
    </ol>
  </section>;
}
