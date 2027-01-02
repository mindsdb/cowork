import { useEffect, useRef, useState } from 'react';
import { Info } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { readFactoryRoute } from '../factoryRead';
import { MalformedBody, record, text } from '../health/parseHelpers';
import { clockTime, dateTitle, dayLabel } from '../inbox/inboxLabels';
import { useNow } from '../inbox/useNow';
import type { InboxAgent } from '../inbox/inboxModel';
import { useInboxSnapshot } from '../inbox/inboxSnapshot';
import { agentNamesTogether, type AgentRef } from '../agents/agentNames';
import { AgentMailBadge } from './AgentMailBadge';
import './agent-messages.css';

interface Message {
  id: string;
  from_session: string | null;
  from_name: string | null;
  to_session: string;
  to_name: string;
  subject: string;
  body: string;
  created_at: string;
  read_at: string | null;
  announced_at: string | null;
  /* When the agent this message woke ended the turn the wake opened. */
  answered_at: string | null;
  wake_recipient: { session_id: string; name: string } | null;
  wake_blocked_reason: string | null;
}

const REFRESH_MS = 5_000;
function nullableText(value: unknown): string | null {
  return value === null ? null : text(value);
}

interface HistoryPage {
  before: string | null;
  revision: string;
  next: string | null;
  messages: Message[];
  loopSender: { name: string | null } | null;
}

/* Only the history GET is used here. The agent owns its mail_read marks. */
async function readPage(session: string, before: string | null, cached: HistoryPage | undefined, signal: AbortSignal): Promise<HistoryPage> {
  const params = new URLSearchParams();
  if (before) params.set('before', before);
  if (cached?.revision) params.set('revision', cached.revision);
  const path = '/factory/sessions/' + encodeURIComponent(session) + '/messages';
  const result = await readFactoryRoute(params.size ? path + '?' + params.toString() : path, signal);
  if (result.kind !== 'body') throw new MalformedBody();
  const body = record(result.body);
  const legacy = before === null && body.revision === undefined && body.next_cursor === undefined && body.unchanged === undefined;
  const revision = legacy ? '' : text(body.revision);
  const next = legacy ? null : nullableText(body.next_cursor);
  if (body.unchanged === true && cached && cached.revision === revision) return cached;
  if ((!legacy && body.unchanged !== false) || !Array.isArray(body.messages)) throw new MalformedBody();
  const messages = body.messages.map((value: unknown) => {
    const row = record(value);
    if (typeof row.subject !== 'string' || typeof row.body !== 'string') throw new MalformedBody();
    const wake = row.wake_recipient == null ? null : record(row.wake_recipient);
    return {
      wake_recipient: wake && { session_id: text(wake.session_id), name: text(wake.name) },
      id: text(row.id), from_session: nullableText(row.from_session),
      from_name: row.from_fallback === 'claude_session' || row.from_session === null ? null : nullableText(row.from_name),
      to_session: text(row.to_session), to_name: text(row.to_name), subject: row.subject, body: row.body,
      created_at: text(row.created_at), read_at: nullableText(row.read_at), announced_at: nullableText(row.announced_at),
      answered_at: nullableText(row.answered_at ?? null),
      wake_blocked_reason: nullableText(row.wake_blocked_reason ?? null),
    };
  }).reverse();
  const loopSender = body.loop_sender == null ? null : { name: nullableText(record(body.loop_sender).name) };
  return { before, messages, revision, next, loopSender };
}

interface Props {
  sessionId: string;
  name: string;
  agent?: InboxAgent;
  active: boolean;
  openConversation: () => void;
}

export function AgentMessages({ sessionId, name, agent, active, openConversation }: Props) {
  const { t, i18n } = useTranslation('factoryAgents');
  const now = useNow();
  const snapshot = useInboxSnapshot();
  const previous = useRef<HistoryPage[]>([]);
  const [reading, setReading] = useState<{ pages: HistoryPage[]; asOf: string } | null>(null);
  const [pageCount, setPageCount] = useState(1);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [selection, setSelection] = useState<string | null>(null);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const pages: HistoryPage[] = [];
        let before: string | null = null;
        // Follow the returned cursor again if new arrivals moved a page boundary.
        for (let index = 0; index < pageCount; index++) {
          const cached = previous.current.find(page => page.before === before);
          const page = await readPage(sessionId, before, cached, controller.signal);
          if (controller.signal.aborted) return;
          pages.push(page);
          before = page.next;
          if (!before) break;
        }
        previous.current = pages;
        setReading({ pages, asOf: new Date().toISOString() });
        setSelection(current => pages.some(page => page.messages.some(message => message.id === current))
          ? current : pages[0].messages[0]?.id ?? null);
        setFailed(false);
      } catch {
        if (controller.signal.aborted) return;
        setFailed(true);
      }
      timer = setTimeout(() => { void refresh(); }, REFRESH_MS);
    }
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [active, pageCount, retry, sessionId]);

  const messages = reading?.pages.flatMap(page => page.messages) ?? [];
  /* Each message names its agents as they were addressed. The tab shows them
     by kind, this agent among them, and tells two of one kind apart. */
  const people = new Map<string, AgentRef>([[sessionId, { sessionId, name: agent?.name ?? name, flowAgent: agent?.flow_agent }]]);
  const add = (id: string, handle: string) => { if (!people.has(id)) people.set(id, { sessionId: id, name: handle, projectId: agent?.project_id }); };
  for (const message of messages) {
    if (message.from_session && message.from_name !== null) add(message.from_session, message.from_name);
    add(message.to_session, message.to_name);
    if (message.wake_recipient) add(message.wake_recipient.session_id, message.wake_recipient.name);
  }
  /* A stopped loop's sender comes by its name alone, and its message can be on
     an older page. It is the one other agent the list names so, or one more. */
  const loop = agent?.mail_badge === 'loop_stopped' && reading?.pages[0]?.loopSender;
  let loopKey: string | null = null;
  if (loop && loop.name !== null) {
    const { name: sender } = loop;
    const listed = [...people].filter(([id, person]) => id !== sessionId && person.name === sender);
    loopKey = listed.length === 1 ? listed[0][0] : sender;
    if (listed.length !== 1) people.set(loopKey, { name: sender, projectId: agent?.project_id });
  }
  const labels = agentNamesTogether(t, snapshot, [...people.values()]);
  const shown = new Map([...people.keys()].map((id, index) => [id, labels[index]]));
  const nameOf = (id: string, handle: string) => shown.get(id) ?? handle;
  const own = nameOf(sessionId, name);
  const fromName = (message: Message) => message.from_session && message.from_name !== null
    ? nameOf(message.from_session, message.from_name) : t('mail.claude_session');
  const toName = (message: Message) => nameOf(message.to_session, message.to_name);
  const selected = messages.find(message => message.id === selection) ?? messages[0];
  return <section className="factory-mail">
    <div className="factory-mail__list">
      <h2>{t('mail.heading', { agent: own })}</h2>
      {failed && <div className={reading ? 'factory-mail__stale' : 'factory-mail__failed'} role={reading ? 'status' : 'alert'}>
        <p>{reading ? t('mail.stale', { time: clockTime(reading.asOf, i18n.language) }) : t('mail.failed', { agent: own })}</p>
        <Button size="xs" onClick={() => setRetry(value => value + 1)}>{t('load.retry')}</Button>
      </div>}
      {!reading && !failed && <p role="status">{t('loading', { ns: 'factoryLibrary' })}</p>}
      {reading && !messages.length && <div className="factory-mail__empty"><h3>{t('mail.empty')}</h3><p>{t('mail.emptyDescription', { agent: own })}</p></div>}
      {agent && loop && <div className="factory-mail__loop"><AgentMailBadge agent={agent}
        loop={{ agent: own, sender: loopKey === null ? t('mail.claude_session') : nameOf(loopKey, loopKey) }} /></div>}
      <ul>
        {messages.map(message => {
          // A successor can receive a peer's message addressed to its predecessor.
          const incoming = message.to_session === sessionId || message.from_session !== sessionId;
          const other = incoming ? fromName(message) : toName(message);
          const status = message.announced_at ? t('mail.woke', { agent: message.wake_recipient
            ? nameOf(message.wake_recipient.session_id, message.wake_recipient.name) : toName(message) })
            : message.read_at ? (incoming ? t('mail.read') : t('mail.readBy', { agent: other })) : null;
          return <li key={message.id}><button type="button" aria-pressed={message.id === selected?.id} onClick={() => setSelection(message.id)}>
            <span className="factory-mail__meta"><span className="factory-mail__direction">{t(incoming ? 'mail.from' : 'mail.to')}</span> {other}
              <time dateTime={message.created_at} title={dateTitle(message.created_at, i18n.language)}>{dayLabel(message.created_at, now, i18n.language)}</time>
            </span>
            <strong>{message.subject}</strong>
            {status && <span className="factory-mail__mark">{status}</span>}
          </button></li>;
        })}
      </ul>
      {reading?.pages.at(-1)?.next && <Button size="sm"
        disabled={pageCount > reading.pages.length} onClick={() => setPageCount(count => count + 1)}>
        {t('mail.older')}
      </Button>}
    </div>
    <div className="factory-mail__detail">
      {selected && <article>
        <p className="factory-mail__meta"><span>{t('mail.asked', { sender: fromName(selected), receiver: toName(selected) })}</span>
          <time dateTime={selected.created_at} title={dateTitle(selected.created_at, i18n.language)}>{dayLabel(selected.created_at, now, i18n.language)}</time></p>
        <h3>{selected.subject}</h3><p className="factory-mail__body">{selected.body}</p>
        <div className="factory-mail__wake">
          {selected.announced_at && (selected.wake_recipient?.session_id ?? selected.to_session) === sessionId && <p><Info size={14} aria-hidden />{t(selected.answered_at ? 'mail.wakeAnsweredDetail' : 'mail.wakeDetail', { agent: own })}</p>}
          <Button size="sm" onClick={openConversation}>{t('mail.openChat', { agent: own })}</Button>
        </div>
      </article>}
      <p className="factory-mail__foot">{t('mail.foot')}</p>
    </div>
  </section>;
}
