/*
 * The agent page's step row, and what it reads of the agent's sign-off.
 *
 * The row shows the steps its page passes, in their order, whatever they
 * are: a done step carries a check, and the current one the warning mark.
 * The Sign-off step shows its sign-off's state. While a sign-off ask of
 * the agent waits, the step is a button that reads "Sign-off Waiting on
 * you" and opens that ask's card: it reveals the card and focuses it, and
 * answers nothing. Once the user signed the agent off, the step is a done
 * step that reads "Signed off" with the time of the answer, at every later
 * step too.
 *
 * The sign-off's state comes from the work item's history
 * (useWorkItemHistory), the same events the work item's page reads, so a
 * sign-off answered in the Inbox while this page was closed shows when it
 * opens.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Check, ChevronRight } from 'lucide-react';
import type { WorkItemEvent } from '../../../../shared/factory-contract';
import { currentLocale, useTranslation } from '../../../lib/i18n';
import { focusAsk, focusAskOnceMounted } from '../asks/focusAsk';
import type { FactoryAsk } from '../asks/types';
import { useWorkItemFrameCounts } from '../asks/workItemChanges';
import { dateTitle, dayLabel } from '../inbox/inboxLabels';
import { useNow } from '../inbox/useNow';
import type { FactoryInbox } from '../inbox/useFactoryInbox';
import { useWorkItemHistory } from '../inbox/useWorkItemHistory';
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
  /* When the user signed the agent off (signedOffAt), or null. */
  signedOffAt: string | null;
}

/**
 * The sign-off of `sessionId` on `item`. With no work item, as on the
 * coordinator's page, it reads no history and finds no sign-off.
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
  const history = useWorkItemHistory(workItemId, item ? load.snapshot?.epoch : undefined, load.live, change);
  const snapshotAsks = load.snapshot?.open_asks;
  const openAsks = useMemo(() => [...asks, ...(snapshotAsks ?? [])], [asks, snapshotAsks]);
  const waitingAsk = item ? asks.find(ask => ask.state === 'open' && ask.kind === 'sign_off' && ask.session_id === sessionId
    && ask.work_item_id === item.id && ask.project_id === item.project_id) : undefined;
  return { events: history.events, openAsks, waitingAsk, signedOffAt: item ? signedOffAt(history.events, sessionId) : null };
}

/* The open ask a click on the Sign-off step focuses, once per click. */
interface FocusRequest {
  ask: FactoryAsk;
  click: number;
}

export function AgentSteps({ steps, current, signOff, onOpenAsk }: {
  /* The agent's steps, in their order. */
  steps: readonly string[];
  /* The step the agent is at, or null when the page marks none. */
  current: string | null;
  signOff: Pick<AgentSignOff, 'waitingAsk' | 'signedOffAt'>;
  /* Reveals the ask's card, showing the section that holds it. */
  onOpenAsk: (ask: FactoryAsk) => void;
}) {
  const { t } = useTranslation('factory');
  const { t: translateInbox } = useTranslation('factoryInbox');
  const now = useNow();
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
  const currentIndex = current ? steps.indexOf(current) : -1;
  const { waitingAsk, signedOffAt: signedAt } = signOff;
  const locale = currentLocale();

  function step(name: string, index: number) {
    if (name === 'sign_off' && waitingAsk) {
      return <button type="button" className="factory-agent-tab__step" data-waiting aria-label={t('agent.signOffStep.open')}
        onClick={() => {
          onOpenAsk(waitingAsk);
          setFocusing(previous => ({ ask: waitingAsk, click: (previous?.click ?? 0) + 1 }));
        }}>
        <b>{t('agent.signOffStep.name')}</b>{t('agent.waitingOnYou')}<ChevronRight aria-hidden size={12} />
      </button>;
    }
    if (name === 'sign_off' && signedAt) {
      return <span className="factory-agent-tab__step" data-complete
        title={dateTitle(signedAt, locale)}>
        <Check aria-hidden size={12} />{t('agent.signOffStep.signedOff', { time: dayLabel(signedAt, now, locale) })}
      </span>;
    }
    const complete = index < currentIndex;
    return <span className="factory-agent-tab__step" data-complete={complete || undefined}>
      {complete && <Check aria-hidden size={12} />}{translateInbox('steps.' + name)}
    </span>;
  }

  return <ol ref={list} className="factory-agent-tab__steps">{steps.map((name, index) =>
    <li key={name} aria-current={name === current ? 'step' : undefined}>
      {index > 0 && <ArrowRight aria-hidden size={12} />}
      {step(name, index)}
    </li>)}</ol>;
}
