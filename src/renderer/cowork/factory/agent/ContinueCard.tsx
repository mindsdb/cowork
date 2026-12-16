/*
 * Continue, on the agent's page: for an agent the user signed off whose own
 * work goes on after its sign-off, and that sits idle at its Sign-off step
 * with no turn running, as when the line a Sign off types never reached it.
 * A Plan whose Linear ticket is due sits at Create the ticket instead.
 * Its card says when the user signed it off, with the day when that wasn't
 * today, and what Continue does, in the Start card's box, under the section
 * tabs and above the Terminal.
 *
 * The window's own checks come first (continueAsk). The card then asks the
 * sidecar's continue route (SESSION_CONTINUE_PATH) once per answered ask and
 * idle spell, and shows only while the route says the line is due: no turn
 * of the agent started since the answer. It never shows while the agent's
 * tab queue holds a Sign off line (box `sign_off_delivery`), which a Sign
 * off sent and desktop main holds. A failed read is tried again, with the
 * work item history's backoff, while the idle spell lasts.
 *
 * A click asks the route to carry the line. For a Claude Code or Codex tab,
 * the route re-arms the answer's one line, and the window sends it through
 * desktop main as a fixed line (deliverFactorySignOff), which desktop main
 * holds while the tab shows a dialog and never gives back to a box. For a
 * Codex · MindsHub agent, the sidecar claims the line and gives it as a
 * turn, and only while the agent holds its branch's folder (`mayWrite`).
 * After a send, the button stays off for the idle spell, and the card goes
 * once the agent works; a queued line says so on the card, which keeps the
 * focus, and the button comes back if the line leaves the queue unsent, as
 * on its Remove. A line that is no longer due hides the card and says why.
 * A line still on its way, or a failure a later try can fix, says so and
 * gives the button back; an engine agent whose records were deleted keeps
 * it off with its line.
 */
import { useEffect, useRef, useState } from 'react';
import { deliverFactorySignOff } from '../../../platform/host';
import type { SendTypeOutcome } from '../../../../shared/factory-send-queue';
import { currentLocale, useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { dateTitle, dayLabel } from '../inbox/inboxLabels';
import type { InboxAgent } from '../inbox/inboxModel';
import { useNow } from '../inbox/useNow';
import { HISTORY_RETRY_MAX_MS, HISTORY_RETRY_MS } from '../inbox/useWorkItemHistory';
import { continueAsk } from '../inbox/workItemControlView';
import { sendFootText } from '../queue/queueModel';
import { queueOf, useSendQueue } from '../queue/sendQueueStore';
import type { AgentSignOff } from './AgentSteps';
import { postContinue, readContinueDue } from './sessionContinue';
import '../asks/ask-cards.css';
import '../inbox/work-item-controls.css';
import './agent-page.css';

/* What a click came to. `sent`: the line went, or waits in the tab's queue
   as the item `queued` names, and `status` says so, or null when the
   agent's turn says it. `not_due`:
   the route found no line due. `refused`: nothing went, with the line that
   says why, and whether a later try can fix it. */
type Click =
  | { readonly kind: 'sending' }
  | { readonly kind: 'sent'; readonly status: string | null; readonly queued?: string }
  | { readonly kind: 'not_due' }
  | { readonly kind: 'refused'; readonly line: string; readonly retry: boolean };

/* Whether the continue route says the line is due for the answer and idle
   spell `key` names, read once per key. A failed read reads as not due and
   goes again after HISTORY_RETRY_MS, doubling to HISTORY_RETRY_MAX_MS. */
function useContinueDue(sessionId: string, key: string | null): boolean {
  const [read, setRead] = useState<{ key: string; due: boolean } | null>(null);
  useEffect(() => {
    if (key === null) return undefined;
    const controller = new AbortController();
    let retry: ReturnType<typeof setTimeout> | undefined;
    const ask = (delay: number) => {
      readContinueDue(sessionId, controller.signal).then(
        answer => { if (!controller.signal.aborted) setRead({ key, due: answer.due }); },
        () => {
          if (controller.signal.aborted) return;
          setRead({ key, due: false });
          retry = setTimeout(() => ask(Math.min(delay * 2, HISTORY_RETRY_MAX_MS)), delay);
        },
      );
    };
    ask(HISTORY_RETRY_MS);
    return () => {
      controller.abort();
      clearTimeout(retry);
    };
  }, [sessionId, key]);
  return read?.key === key && read.due;
}

export function ContinueCard({ agent, name, step, takesTicket, signOff, running, mayWrite }: {
  /* The agent's Inbox row. */
  agent: InboxAgent;
  /* The agent's title, as its page names it: "Review". */
  name: string;
  /* The step the agent is at, or null. */
  step: string | null;
  /* The work item's Linear ticket can still be created (takes_linear_ticket). */
  takesTicket: boolean;
  signOff: Pick<AgentSignOff, 'events' | 'openAsks' | 'signedOffAt'>;
  /* A tab agent's process runs; an engine agent's row alone says it can take a turn. */
  running: boolean;
  /* The agent may use its branch's folder: false while another agent holds
     a Codex · MindsHub writer's folder, as its page reads it once. */
  mayWrite: boolean;
}) {
  const { t } = useTranslation('factory');
  const { t: agents } = useTranslation('factoryAgents');
  const { state: queue } = useSendQueue();
  const now = useNow();
  const askId = running ? continueAsk(signOff.events, agent, step, signOff.openAsks, takesTicket) : null;
  /* The answered ask and the idle spell the route's word and a click belong to. */
  const key = askId === null ? null : JSON.stringify([askId, agent.state_since]);
  const due = useContinueDue(agent.session_id, key);
  const inFlight = useRef(false);
  const note = useRef<HTMLParagraphElement>(null);
  const [last, setLast] = useState<{ key: string; click: Click } | null>(null);
  const click = key !== null && last?.key === key ? last.click : null;
  /* The line Continue queued, while the tab's queue holds it. Once the queue
     held it and it left with the agent still idle, it went unsent, so the
     button comes back. */
  const queuedId = click?.kind === 'sent' ? click.queued : undefined;
  const items = queueOf(queue, agent.session_id)?.items;
  const holdsQueued = queuedId !== undefined && (items?.some(item => item.id === queuedId) ?? false);
  const seenQueued = useRef<string | null>(null);
  useEffect(() => {
    if (queuedId === undefined) return;
    if (holdsQueued) seenQueued.current = queuedId;
    else if (seenQueued.current === queuedId) {
      seenQueued.current = null;
      setLast(null);
    }
  }, [queuedId, holdsQueued]);
  /* A line that was no longer due takes the card's place, and the focus the
     card's button had. */
  useEffect(() => {
    if (click?.kind === 'not_due' && document.activeElement === document.body) note.current?.focus();
  }, [click?.kind]);
  if (key === null || signOff.signedOffAt === null) return null;
  if (click?.kind === 'not_due') {
    return <div className="factory-agent-continue">
      <p ref={note} tabIndex={-1} role="status" className="factory-agent-continue__status">{t('agent.continue.notDue', { agent: name })}</p>
    </div>;
  }
  /* A Sign off line in the queue that isn't this card's own send hides the
     card, since Continue would send the line twice. */
  const lineQueued = items?.some(item => item.kind === 'text' && item.box === 'sign_off_delivery');
  const ownSend = click?.kind === 'sending' || click?.kind === 'sent';
  if (!due || (lineQueued && !ownSend)) return null;

  async function carry(): Promise<Click> {
    const outcome = await postContinue(agent.session_id);
    if (!outcome.ok) {
      if (outcome.refusal === 'not_due') return { kind: 'not_due' };
      if (outcome.refusal === 'on_its_way') return { kind: 'refused', line: t('agent.continue.onItsWay', { agent: name }), retry: true };
      return outcome.refusal === 'records_deleted' ? { kind: 'refused', line: agents('chat.recordsDeleted', { name }), retry: false }
        : { kind: 'refused', line: t('agent.continue.failed', { agent: name }), retry: true };
    }
    if (outcome.answer.delivery === 'sent') return { kind: 'sent', status: null };
    let typed: SendTypeOutcome;
    try {
      typed = await deliverFactorySignOff(agent.session_id, outcome.answer.ask_id);
    } catch {
      typed = { kind: 'failed', failure: 'unavailable' };
    }
    if (typed.kind === 'queued') return { kind: 'sent', status: t('agent.continue.queued', { agent: name }), queued: typed.id };
    if (typed.kind === 'typed') return { kind: 'sent', status: sendFootText(t, typed, name) };
    /* Desktop main found the line claimed: another send carries it. */
    if (typed.kind === 'refused' && typed.refusal === 'not_due') return { kind: 'not_due' };
    return { kind: 'refused', line: sendFootText(t, typed, name), retry: true };
  }

  async function send(at: string) {
    if (inFlight.current) return;
    inFlight.current = true;
    setLast({ key: at, click: { kind: 'sending' } });
    try {
      const next = await carry();
      setLast({ key: at, click: next });
    } finally {
      inFlight.current = false;
    }
  }

  const locale = currentLocale();
  const signedAt = signOff.signedOffAt;
  const head = t('agent.continue.head', { time: dayLabel(signedAt, now, locale), agent: name });
  /* The head's hover holds the whole line, which can end in an ellipsis, and the sign-off's full date and time. */
  const headTitle = `${head}\n${dateTitle(signedAt, locale)}`;
  const line = t('agent.continue.line', { agent: name });
  const off = click !== null && (click.kind !== 'refused' || !click.retry);
  return <div className="factory-agent-continue">
    <div role="group" aria-label={t('agent.continue.label', { agent: name })} className="factory-ask-rows__list factory-wi-start">
      <div className="factory-ask-row">
        <p className="factory-wi-start__text">
          <span className="factory-wi-start__head" title={headTitle}>{head}</span>
          <span className="factory-wi-start__line" title={line}>{line}</span>
        </p>
        <Button size="sm" variant="primary" disabled={off || !mayWrite} focusableWhenDisabled aria-busy={click?.kind === 'sending' || undefined}
          onClick={() => { void send(key); }}>{t('agent.continue.button')}</Button>
      </div>
    </div>
    {click?.kind === 'sent' && click.status && <p role="status" className="factory-agent-continue__status">{click.status}</p>}
    {click?.kind === 'refused' && <p role="alert" className="factory-agent-continue__failure">{click.line}</p>}
  </div>;
}
