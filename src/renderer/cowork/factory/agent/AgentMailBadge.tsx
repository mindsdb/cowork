import { useId, useRef, useState } from 'react';
import { FACTORY_MAIL_DELIVERY_TEXT, type SendTypeOutcome } from '../../../../shared/factory-send-queue';
import { useTranslation } from '../../../lib/i18n';
import { deliverFactoryMail } from '../../../platform/host';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { agentNameOf } from '../agents/agentNames';
import { agentTitle } from '../agents/agentsLabels';
import type { InboxAgent } from '../inbox/inboxModel';
import { useInboxSnapshot } from '../inbox/inboxSnapshot';
import { queueOf, useSendQueue } from '../queue/sendQueueStore';

export function hasMailStatus(agent: InboxAgent): boolean {
  return agent.unread_mail > 0 || Boolean(agent.woken_by || agent.woken_by_fallback);
}

/* `inRow` draws it as an Agents row's second line: plain words, amber where a
   rule blocked the wake, with its control as a link. Both controls type the same fixed line. A held send lives in desktop main's
   queue, so removing it there makes the control available again here. */
export function AgentMailBadge({ agent, loop, inRow = false }: {
  agent: InboxAgent; loop?: { agent: string; sender: string }; inRow?: boolean;
}) {
  const { t } = useTranslation('factoryAgents');
  const { state } = useSendQueue();
  const snapshot = useInboxSnapshot();
  const [outcome, setOutcome] = useState<{ batch: string; session: string; result: SendTypeOutcome } | null>(null);
  const [sending, setSending] = useState(false);
  const inFlight = useRef(false);
  const preview = useId();
  const queued = queueOf(state, agent.session_id)?.items.some(item => item.kind === 'text' && item.box === 'mail_delivery');
  const batch = agent.mail_batch_id;
  const count = agent.mail_badge === 'no_wait' ? agent.unread_mail : agent.held_mail;
  const blocked = agent.mail_badge && count > 0;
  const rule = blocked && (agent.mail_badge === 'loop_stopped' || agent.mail_badge === 'permission_class');
  const canDeliver = rule && batch !== null && agent.group !== 'stopped' && agent.group !== 'ended' && agent.harness === 'claude_code';
  const firstSender = (agent.woken_by && agentNameOf(t, snapshot?.sessions ?? [], { name: agent.woken_by, projectId: agent.project_id })) || (agent.woken_by_fallback ? t('mail.' + agent.woken_by_fallback) : null);
  const wakeSender = firstSender && agent.woken_by_others > 0
    ? t('mail.withOthers', { sender: firstSender, count: agent.woken_by_others }) : firstSender;
  // A hold describes a subset of unread mail. Show the total when the hold does not already count it.
  const showUnread = !loop && agent.unread_mail > 0 && (!blocked || count !== agent.unread_mail);
  const text = loop
    ? t('mail.loop', { agent: loop.agent, sender: loop.sender })
    : blocked ? t('mail.' + (rule ? 'blocked' : agent.mail_badge), { count })
      : wakeSender ? t('mail.wokenBy', { sender: wakeSender }) : null;

  async function deliver() {
    if (!canDeliver || !batch || inFlight.current || queued) return;
    inFlight.current = true;
    setSending(true);
    setOutcome(null);
    try {
      setOutcome({ batch, session: agent.session_id, result: await deliverFactoryMail(agent.session_id, batch) });
    } catch {
      setOutcome({ batch, session: agent.session_id, result: { kind: 'failed', failure: 'unavailable' } });
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }

  const current = outcome?.batch === batch && outcome?.session === agent.session_id ? outcome?.result : null;
  const feedback = queued ? t('tray.sent.states.queued', { ns: 'factory' })
    : current?.kind === 'typed' ? t('tray.sent.states.' + current.state, { ns: 'factory', agent: loop?.agent ?? agentTitle(t, agent) })
      : current?.kind === 'failed' || current?.kind === 'refused' ? t('mail.deliveryFailed') : null;
  if (!text && !feedback && !showUnread) return null;
  const boxed = blocked && agent.mail_badge !== 'no_wait' && !loop && !inRow;
  return <div className={cn('relative z-10 flex min-w-0 flex-wrap items-center gap-x-2', inRow ? 'text-ink-3' : 'gap-y-1 text-sm text-ink-2')}>
    {showUnread && <span>{t('mail.unread', { count: agent.unread_mail })}</span>}
    {text && (boxed
      ? <Badge className="h-auto max-w-full whitespace-normal py-0.5 text-[12px] leading-[1.5]" variant={rule ? 'warning' : 'accent'}>{text}</Badge>
      : <span className={cn('min-w-0 [overflow-wrap:anywhere]', inRow && rule && 'text-warning-text')}>{text}</span>)}
    {blocked && agent.mail_badge === 'stopped' && <span>{t('mail.unchecked')}</span>}
    {canDeliver && !queued && <>
      <Button {...(inRow ? { variant: 'link' } : { size: 'xs' })} disabled={sending} aria-describedby={preview} onClick={() => { void deliver(); }}>
        {t(loop ? 'mail.continue' : 'mail.deliver')}
      </Button>
      <code id={preview} className="min-w-0 font-mono text-xs text-ink-2 [overflow-wrap:anywhere]">{FACTORY_MAIL_DELIVERY_TEXT}</code>
    </>}
    {feedback && <span role="status">{feedback}</span>}
  </div>;
}
