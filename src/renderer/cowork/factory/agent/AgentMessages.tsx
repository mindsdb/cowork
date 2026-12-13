import { useEffect, useState } from 'react';
import { Info } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { readFactoryRoute } from '../factoryRead';
import { MalformedBody, record, text } from '../health/parseHelpers';
import { clockTime } from '../inbox/inboxLabels';
import type { InboxAgent } from '../inbox/inboxModel';
import { AgentMailBadge } from './AgentMailBadge';
import './agent-messages.css';

interface Message {
  id: string;
  from_session: string | null;
  from_name: string;
  to_session: string;
  to_name: string;
  subject: string;
  body: string;
  created_at: string;
  read_at: string | null;
  announced_at: string | null;
  wake_blocked_reason: string | null;
}

const REFRESH_MS = 5_000;
function nullableText(value: unknown): string | null {
  return value === null ? null : text(value);
}

/* Only the history GET is used here. The agent owns its mail_read marks. */
async function readMessages(session: string, signal: AbortSignal): Promise<Message[]> {
  const result = await readFactoryRoute('/factory/sessions/' + encodeURIComponent(session) + '/messages', signal);
  if (result.kind !== 'body') throw new MalformedBody();
  const { messages } = record(result.body);
  if (!Array.isArray(messages)) throw new MalformedBody();
  return messages.map((value: unknown) => {
    const row = record(value);
    if (typeof row.subject !== 'string' || typeof row.body !== 'string') throw new MalformedBody();
    return {
      id: text(row.id), from_session: nullableText(row.from_session), from_name: text(row.from_name),
      to_session: text(row.to_session), to_name: text(row.to_name), subject: row.subject, body: row.body,
      created_at: text(row.created_at), read_at: nullableText(row.read_at), announced_at: nullableText(row.announced_at),
      wake_blocked_reason: nullableText(row.wake_blocked_reason ?? null),
    };
  }).reverse();
}

interface Props {
  sessionId: string;
  name: string;
  agent?: InboxAgent;
  active: boolean;
  chatIsTerminal: boolean;
  openConversation: () => void;
}

export function AgentMessages({ sessionId, name, agent, active, chatIsTerminal, openConversation }: Props) {
  const { t, i18n } = useTranslation('factoryAgents');
  const [reading, setReading] = useState<{ messages: Message[]; asOf: string } | null>(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [selection, setSelection] = useState<string | null>(null);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const messages = await readMessages(sessionId, controller.signal);
        if (controller.signal.aborted) return;
        setReading({ messages, asOf: new Date().toISOString() });
        setSelection(current => messages.some(message => message.id === current) ? current : messages[0]?.id ?? null);
        setFailed(false);
      } catch {
        if (controller.signal.aborted) return;
        setFailed(true);
      }
      timer = setTimeout(() => { void refresh(); }, REFRESH_MS);
    }
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [active, retry, sessionId]);

  const messages = reading?.messages ?? [];
  const selected = messages.find(message => message.id === selection) ?? messages[0];
  const loop = agent?.mail_badge === 'loop_stopped' && messages.find(message =>
    message.to_session === sessionId && !message.read_at && message.wake_blocked_reason === 'loop_stopped');
  return <section className="factory-mail">
    <div className="factory-mail__list">
      <h2>{t('mail.heading', { agent: name })}</h2>
      {failed && <div className={reading ? 'factory-mail__stale' : 'factory-mail__failed'} role={reading ? 'status' : 'alert'}>
        <p>{reading ? t('mail.stale', { time: clockTime(reading.asOf, i18n.language) }) : t('mail.failed', { agent: name })}</p>
        <Button size="xs" onClick={() => setRetry(value => value + 1)}>{t('load.retry')}</Button>
      </div>}
      {!reading && !failed && <p role="status">{t('loading', { ns: 'factoryLibrary' })}</p>}
      {reading && !messages.length && <div className="factory-mail__empty"><h3>{t('mail.empty')}</h3><p>{t('mail.emptyDescription', { agent: name })}</p></div>}
      {agent && loop && <div className="factory-mail__loop"><AgentMailBadge agent={agent} loopSender={loop.from_name} /></div>}
      <ul>
        {messages.map(message => {
          const incoming = message.to_session === sessionId;
          const other = incoming ? message.from_name : message.to_name;
          const status = message.announced_at ? t('mail.woke', { agent: message.to_name })
            : message.read_at ? (incoming ? t('mail.read') : t('mail.readBy', { agent: other })) : null;
          return <li key={message.id}><button type="button" aria-pressed={message.id === selected?.id} onClick={() => setSelection(message.id)}>
            <span className="factory-mail__meta"><span className="factory-mail__direction">{t(incoming ? 'mail.from' : 'mail.to')}</span> {other}
              <time dateTime={message.created_at}>{clockTime(message.created_at, i18n.language)}</time>
            </span>
            <strong>{message.subject}</strong>
            {status && <span className="factory-mail__mark">{status}</span>}
          </button></li>;
        })}
      </ul>
    </div>
    <div className="factory-mail__detail">
      {selected && <article>
        <p className="factory-mail__meta"><span>{t('mail.asked', { sender: selected.from_name, receiver: selected.to_name })}</span>
          <time dateTime={selected.created_at}>{clockTime(selected.created_at, i18n.language)}</time></p>
        <h3>{selected.subject}</h3><p className="factory-mail__body">{selected.body}</p>
        {selected.announced_at && selected.to_session === sessionId && <div className="factory-mail__wake">
          <p><Info size={14} aria-hidden />{t('mail.wakeDetail', { agent: name })}</p>
          <Button size="sm" onClick={openConversation}>{t(chatIsTerminal ? 'mail.openTerminal' : 'mail.openChat', { agent: name })}</Button>
        </div>}
      </article>}
      <p className="factory-mail__foot">{t('mail.foot')}</p>
    </div>
  </section>;
}
