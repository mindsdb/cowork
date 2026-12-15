/*
 * Continue, on the agent's page: for an agent the user signed off whose own
 * work goes on after its sign-off, and that sits idle at its Sign-off step
 * with no turn running (continueDue), as when the line a Sign off types
 * never reached it. Its card says when the user signed it off and what
 * Continue does, in the Start card's box, above the agent's sections.
 *
 * Continue sends the agent the line a Sign off sends (SIGN_OFF_LINE) as the
 * user's own input, once per click. A Claude Code or Codex tab takes it
 * through desktop main's send queue (box `chat_view`), as the agent's Chat
 * sends; a Codex · MindsHub agent takes it as a Code turn, as its Chat's
 * composer sends one, and only while it holds its branch's folder. After a
 * typed or queued send, the button stays off until the agent leaves idle,
 * and the card goes once it works. A refused or failed send says why under
 * the card, and the button comes back.
 */
import { useRef, useState } from 'react';
import { ENGINE_RECORDS_DELETED } from '../../../../shared/factory-contract';
import { SIGN_OFF_LINE, type SendTypeOutcome } from '../../../../shared/factory-send-queue';
import { writesCode } from '../../../../shared/factory-worktree';
import { currentLocale, useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { codingApi, codingErrorCode } from '../../code/api';
import { dateTitle, dayLabel } from '../inbox/inboxLabels';
import type { InboxAgent } from '../inbox/inboxModel';
import { useNow } from '../inbox/useNow';
import { continueDue } from '../inbox/workItemControlView';
import { sendFootText } from '../queue/queueModel';
import { useSendQueueStore } from '../queue/sendQueueStore';
import { ReclaimWorktree, useWorktreeAuthority } from '../start/WorktreeCheck';
import type { AgentSignOff } from './AgentSteps';
import '../asks/ask-cards.css';
import '../inbox/work-item-controls.css';
import './agent-page.css';

export function ContinueCard({ agent, name, step, signOff, running }: {
  /* The agent's Inbox row. */
  agent: InboxAgent;
  /* The agent's title, as its page names it: "Review". */
  name: string;
  /* The step the agent is at, or null. */
  step: string | null;
  signOff: Pick<AgentSignOff, 'events' | 'openAsks' | 'signedOffAt'>;
  /* A tab agent's process runs; an engine agent's row alone says it can take a turn. */
  running: boolean;
}) {
  const { t } = useTranslation('factory');
  const { t: agents } = useTranslation('factoryAgents');
  const queue = useSendQueueStore();
  const now = useNow();
  const due = running && continueDue(signOff.events, agent, step, signOff.openAsks);
  const engine = agent.harness === 'codex_engine';
  /* An engine writer's turn uses its branch's folder, so Continue waits
     while another agent holds it, as the agent's Chat composer does. */
  const writer = engine && writesCode(agent.flow_agent);
  const authority = useWorktreeAuthority(due && writer ? agent.session_id : null);
  const mayWrite = !writer || (authority.call?.kind === 'ok' && authority.call.value.authorized);
  const inFlight = useRef(false);
  const [sending, setSending] = useState(false);
  /* The idle spell a send went out in, by its start: the button stays off for it. */
  const [sentIn, setSentIn] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  if (!due || signOff.signedOffAt === null) return null;

  async function sendLine(): Promise<string | null> {
    if (engine) {
      try {
        await codingApi.turn(agent.session_id, SIGN_OFF_LINE);
        return null;
      } catch (cause) {
        return codingErrorCode(cause) === ENGINE_RECORDS_DELETED ? agents('chat.recordsDeleted', { name })
          : t('agent.continue.failed', { agent: name });
      }
    }
    let outcome: SendTypeOutcome;
    try {
      outcome = await queue.type({ sessionId: agent.session_id, box: 'chat_view', text: SIGN_OFF_LINE });
    } catch {
      outcome = { kind: 'failed', failure: 'unavailable' };
    }
    return outcome.kind === 'refused' || outcome.kind === 'failed' ? sendFootText(t, outcome, name) : null;
  }

  async function send() {
    if (inFlight.current) return;
    inFlight.current = true;
    const spell = agent.state_since;
    setSending(true);
    setFailure(null);
    try {
      const line = await sendLine();
      if (line === null) setSentIn(spell);
      else setFailure(line);
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }

  const locale = currentLocale();
  const head = t('agent.continue.head', { time: dayLabel(signOff.signedOffAt, now, locale), agent: name });
  /* The head's hover holds the whole line, which can end in an ellipsis, and the sign-off's full date and time. */
  const headTitle = `${head}\n${dateTitle(signOff.signedOffAt, locale)}`;
  const line = t('agent.continue.line', { agent: name });
  return <div className="factory-agent-continue">
    <div role="group" aria-label={t('agent.continue.label', { agent: name })} className="factory-ask-rows__list factory-wi-start">
      <div className="factory-ask-row">
        <p className="factory-wi-start__text">
          <span className="factory-wi-start__head" title={headTitle}>{head}</span>
          <span className="factory-wi-start__line" title={line}>{line}</span>
        </p>
        <Button size="sm" variant="primary" disabled={sending || sentIn === agent.state_since || !mayWrite}
          aria-busy={sending || undefined} onClick={() => { void send(); }}>{t('agent.continue.button')}</Button>
      </div>
    </div>
    {failure && <p role="alert" className="factory-agent-continue__failure">{failure}</p>}
    {writer && <ReclaimWorktree sessionId={agent.session_id} name={name} call={authority.call} refresh={authority.refresh} />}
  </div>;
}
