/*
 * The agent page's step row, and what it reads of the agent's sign-off.
 *
 * The row shows the steps its page passes, in their order, whatever they
 * are: a done step carries a check, and the current one the warning mark.
 * The Sign-off step shows its sign-off's state. While a sign-off ask of
 * the agent waits, the step is a button that reads "Sign-off Needs
 * you" and opens that ask's card: it reveals the card and focuses it, and
 * answers nothing. Once the user signed the agent off, the step is a done
 * step that reads "Signed off" with the answer's time today, its weekday
 * within the past week, else its date (dayLabel), and every step before it
 * is done too, at every later step and once the page marks no step.
 *
 * The sign-off's state comes from the work item's events
 * (useWorkItemHistory), the same events the work item's page reads, so a
 * sign-off answered in the Inbox while this page was closed shows when it
 * opens. An agent whose steps have no Sign-off step reads none.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Check, ChevronRight } from 'lucide-react';
import { answeredSkillStops, declaredLabel } from '../agentSteps';
import type { StageStepDefinition, WorkItemEvent } from '../../../../shared/factory-contract';
import { currentLocale, useTranslation } from '../../../lib/i18n';
import { focusAsk, focusAskOnceMounted } from '../asks/focusAsk';
import type { FactoryAsk } from '../asks/types';
import { useWorkItemFrameCounts } from '../asks/workItemChanges';
import { dateTitle, dayLabel } from '../inbox/inboxLabels';
import type { FactoryInbox } from '../inbox/useFactoryInbox';
import { useNow } from '../inbox/useNow';
import { useWorkItemHistory } from '../inbox/useWorkItemHistory';
import { workWordKey } from '../inbox/stageState';
import { signedOffAt } from '../inbox/workItemControlView';
import type { WorkItem } from '../workItems';

/** What the agent's page reads of the agent's sign-off. */
export interface AgentSignOff {
  /* The work item's events, oldest first: empty until they load. */
  events: readonly WorkItemEvent[];
  /* The open asks the window and the Inbox snapshot hold. */
  openAsks: readonly Pick<FactoryAsk, 'session_id' | 'state' | 'kind'>[];
  /* The agent's open sign-off ask, whose card the page shows, or undefined. */
  waitingAsk: FactoryAsk | undefined;
  waitingStep?: FactoryAsk;
  /* The declared stops the user approved (answeredSkillStops). */
  approvedStops?: ReadonlyMap<string, string | null>;
  /* When the user signed the agent off (signedOffAt), or null. */
  signedOffAt: string | null;
}

/**
 * The sign-off of `sessionId` on `item`. With no work item, as on the
 * coordinator's page or for an agent with no Sign-off step, it reads no
 * history and finds no sign-off.
 */
export function useAgentSignOff({ sessionId, item, load, asks }: {
  sessionId: string;
  item: Pick<WorkItem, 'id' | 'project_id'> | undefined;
  load: FactoryInbox['load'];
  asks: readonly FactoryAsk[];
}): AgentSignOff {
  const workItemId = item?.id ?? '';
  const change = useWorkItemFrameCounts(load.workItemChanges, workItemId);
  /* Nothing reads before the epoch is known, so a page with no work item reads nothing. */
  const history = useWorkItemHistory(workItemId, item ? load.snapshot?.epoch : undefined, load.live, change, { eventsOnly: true });
  const snapshotAsks = load.snapshot?.open_asks;
  const openAsks = useMemo(() => [...asks, ...(snapshotAsks ?? [])], [asks, snapshotAsks]);
  const waitingAsk = item ? asks.find(ask => ask.state === 'open' && ask.kind === 'sign_off' && ask.session_id === sessionId
    && ask.work_item_id === item.id && ask.project_id === item.project_id) : undefined;
  const epoch = load.snapshot?.epoch;
  const earlierStops = load.snapshot?.sessions.find(row => row.session_id === sessionId)?.approved_stops;
  const approvedStops = useMemo(() => answeredSkillStops(history.events, sessionId,
    asks.filter(ask => ask.work_item_id === item?.id && ask.project_id === item?.project_id && ask.storeEpoch === epoch), earlierStops),
  [history.events, sessionId, asks, item?.id, item?.project_id, epoch, earlierStops]);
  const waitingStep = item ? asks.find(ask => ask.state === 'open' && ask.kind === 'skill_stop' && ask.session_id === sessionId
    && ask.work_item_id === item.id && ask.project_id === item.project_id && !approvedStops.has(ask.skill_step_id ?? '')) : undefined;
  return { events: history.events, openAsks, waitingAsk, waitingStep, approvedStops, signedOffAt: item ? signedOffAt(history.events, sessionId) : null };
}

/* The open ask a click on the Sign-off step focuses: a new request per
   click, so a second click on the same ask focuses it again. */
interface FocusRequest {
  ask: FactoryAsk;
}

export function AgentSteps({ steps, definitions, current, signOff, ticketDone, noTicketAt, onOpenAsk }: {
  /* The agent's steps, in their order. */
  steps: readonly string[];
  definitions?: readonly StageStepDefinition[];
  /* The step the agent is at, or null when the page marks none. */
  current: string | null;
  ticketDone?: boolean;
  noTicketAt?: string | null;
  signOff: Pick<AgentSignOff, 'waitingAsk' | 'signedOffAt' | 'waitingStep' | 'approvedStops'>;
  /* Reveals the ask's card, showing the section that holds it. */
  onOpenAsk: (ask: FactoryAsk) => void;
}) {
  const { t } = useTranslation('factory');
  const { t: translateInbox } = useTranslation('factoryInbox');
  const list = useRef<HTMLOListElement>(null);
  const [focusing, setFocusing] = useState<FocusRequest | null>(null);
  /* The card may mount only after the section it sits in shows, as an
     engine agent's Chat does, so the focus waits for it, within the agent's
     page, and stops at the user's next key or click. */
  useEffect(() => {
    if (!focusing) return undefined;
    const { ask } = focusing;
    const scope = list.current?.closest<HTMLElement>('.factory-agent-tab') ?? document.body;
    return focusAskOnceMounted(() => focusAsk(scope, ask, ask.storeEpoch ?? 0), () => setFocusing(null));
  }, [focusing]);
  const now = useNow();
  const { waitingAsk, signedOffAt: signedAt } = signOff;
  /* The steps before this index are done: those before the current step,
     or, while the page marks no step and the user signed the agent off,
     those before Sign-off. An agent back at an earlier step keeps its
     current step and the steps after it open, whatever the older answer. */
  const doneBefore = current ? steps.indexOf(current) : signedAt && !waitingAsk ? steps.indexOf('sign_off') : -1;
  const locale = currentLocale();

  const answered = (name: string) => (name === 'create_ticket' && ticketDone) || signOff.approvedStops?.has(name) === true;

  function step(name: string, index: number) {
    const label = declaredLabel(definitions, name) ?? translateInbox('steps.' + name);
    const pending = name === 'sign_off' ? waitingAsk : signOff.waitingStep?.skill_step_id === name ? signOff.waitingStep : undefined;
    if (pending) {
      return <button type="button" className="factory-agent-tab__step" data-waiting aria-label={name === 'sign_off' ? t('agent.signOffStep.open') : translateInbox('stageRow.openAsk', { step: label })}
        onClick={() => {
          onOpenAsk(pending);
          setFocusing({ ask: pending });
        }}>
        <b>{label}</b>{translateInbox(workWordKey('needs_you'))}<ChevronRight aria-hidden size={12} />
      </button>;
    }
    if (name === 'create_ticket' && noTicketAt) {
      return <span className="factory-agent-tab__step" data-complete title={dateTitle(noTicketAt, locale)}>
        <Check aria-hidden size={12} />{t('asks.linear.noTicket')}
      </span>;
    }
    if (name === 'sign_off' && signedAt) {
      return <span className="factory-agent-tab__step" data-complete
        title={dateTitle(signedAt, locale)}>
        <Check aria-hidden size={12} />{t('agent.signOffStep.signedOff', { time: dayLabel(signedAt, now, locale) })}
      </span>;
    }
    const complete = index < doneBefore || answered(name);
    return <span className="factory-agent-tab__step" data-complete={complete || undefined}>
      {complete && <Check aria-hidden size={12} />}{label}
    </span>;
  }

  return <ol ref={list} className="factory-agent-tab__steps">{steps.map((name, index) =>
    <li key={name} aria-current={name === current && !answered(name) ? 'step' : undefined}>
      {index > 0 && <ArrowRight aria-hidden size={12} />}
      {step(name, index)}
    </li>)}</ol>;
}
