import { useId, useRef, useState } from 'react';
import { FACTORY_MAIL_DELIVERY_TEXT, type SendTypeOutcome } from '../../../../shared/factory-send-queue';
import { useTranslation } from '../../../lib/i18n';
import { deliverFactoryMail } from '../../../platform/host';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import type { InboxAgent } from '../inbox/inboxModel';
import { queueOf, useSendQueue } from '../queue/sendQueueStore';

export function mailBadgeCount(agent: InboxAgent): number {
  if (!agent.mail_badge) return 0;
  return agent.mail_badge === 'no_wait' ? agent.unread_mail : agent.held_mail;
}

/* Both controls type the same fixed line. A held send lives in desktop main's
   queue, so removing it there makes the control available again here. */
export function AgentMailBadge({ agent, loopSender }: { agent: InboxAgent; loopSender?: string }) {
  const { t } = useTranslation('factoryAgents');
  const { state } = useSendQueue();
  const [outcome, setOutcome] = useState<SendTypeOutcome | null>(null);
  const [sending, setSending] = useState(false);
  const inFlight = useRef(false);
  const preview = useId();
  const queued = queueOf(state, agent.session_id)?.items.some(item => item.kind === 'text' && item.box === 'mail_delivery');
  const count = mailBadgeCount(agent);
  const blocked = agent.mail_badge && count > 0;
  const rule = blocked && (agent.mail_badge === 'loop_stopped' || agent.mail_badge === 'permission_class');
  const canDeliver = rule && agent.group !== 'stopped' && agent.group !== 'ended' && agent.harness === 'claude_code';
  const text = loopSender
    ? t('mail.loop', { agent: agent.name, sender: loopSender })
    : blocked ? t('mail.' + (rule ? 'blocked' : agent.mail_badge), { count })
      : agent.woken_by ? t('mail.wokenBy', { sender: agent.woken_by }) : null;

  async function deliver() {
    if (!canDeliver || inFlight.current || queued) return;
    inFlight.current = true;
    setSending(true);
    setOutcome(null);
    try {
      setOutcome(await deliverFactoryMail(agent.session_id));
    } catch {
      setOutcome({ kind: 'failed', failure: 'unavailable' });
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }

  const feedback = queued ? t('tray.sent.states.queued', { ns: 'factory' })
    : outcome?.kind === 'typed' ? t('tray.sent.states.' + outcome.state, { ns: 'factory', agent: agent.name })
      : outcome?.kind === 'failed' || outcome?.kind === 'refused' ? t('mail.deliveryFailed') : null;
  if (!text && !feedback) return null;
  return <div className="relative z-10 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm text-ink-2">
    {text && (blocked && agent.mail_badge !== 'no_wait' && !loopSender
      ? <Badge className="h-auto max-w-full whitespace-normal py-0.5 text-[12px] leading-[1.5]" variant={rule ? 'warning' : 'accent'}>{text}</Badge>
      : <span className="min-w-0 [overflow-wrap:anywhere]">{text}</span>)}
    {blocked && agent.mail_badge === 'stopped' && <span>{t('mail.unchecked')}</span>}
    {canDeliver && !queued && <>
      <Button size="xs" disabled={sending} aria-describedby={preview} onClick={() => { void deliver(); }}>
        {t(loopSender ? 'mail.continue' : 'mail.deliver')}
      </Button>
      <code id={preview} className="min-w-0 font-mono text-xs text-ink-2 [overflow-wrap:anywhere]">{FACTORY_MAIL_DELIVERY_TEXT}</code>
    </>}
    {feedback && <span role="status">{feedback}</span>}
  </div>;
}
