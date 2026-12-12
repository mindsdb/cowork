import { useCallback, useState } from 'react';
import type { LaunchRefusal, LaunchResult } from '../../../../shared/factory-launch';
import { LaunchRefusalNote } from '../launch/LaunchChecks';
import { useTranslation } from '../../../lib/i18n';
import { SessionCloseCard } from '../agents/SessionCloseCard';
import type { AskAgentRow } from './askHeading';
import { BLOCKING_ASK_KINDS } from '../inbox/inboxModel';
import { StopNowResult, useStopNow } from '../useStopNow';
import { agentTitle } from '../agents/agentsLabels';
import { FactoryAskCard, type AskCardProps } from './FactoryAskCard';
import { askProjectionKey, coordinatorRoute, hasOpeningSequence, isPageQuestion, type FactoryAsk } from './types';

export interface FactoryAskCardsProps extends Pick<AskCardProps, 'onAnswer' | 'onOpenTerminal' | 'onStarted' | 'onOutcome' | 'announce' | 'models' | 'modelMeta' | 'onOpenPage' | 'inAgentView' | 'terminalBelow'> {
  asks: FactoryAsk[];
  retainStarts?: boolean;
  onOpenWorkItem?: (id: string) => void;
  recoveries?: NonNullable<AskCardProps['recovery']>[];
  revealedAsk?: FactoryAsk;
  agentName?: (sessionId: string, projectId: string) => string | undefined;
  /* The agent's row, where the caller holds it, so a request to end can name
     the agent by its kind, and a Claude Code agent's plan its buttons and its
     effort. */
  agentRow?: (sessionId: string, projectId: string) => AskAgentRow | undefined;
  workItemTitle?: (workItemId: string, projectId: string) => string | undefined;
  onOpenAgent?: (sessionId: string, projectId: string) => void;
}

function repeatedGroup(ask: FactoryAsk) {
  return ask.state === 'open' && ask.repeatedly_asking && ask.session_id
    ? JSON.stringify([ask.project_id, ask.session_id]) : null;
}

/* A repeated agent's group shows an ask that waits on the user first: the
   kinds that put a work item under Needs you, then the rest, then one queued
   behind another. */
function foldPriority(ask: FactoryAsk) {
  if (ask.queue_blocked) return 2;
  return BLOCKING_ASK_KINDS.has(ask.kind) ? 0 : 1;
}

function StopRepeatedAgent({ sessionId, disconnected }: { sessionId: string; disconnected?: boolean }) {
  const { t } = useTranslation('factory');
  const { state, stop } = useStopNow(sessionId);
  return <>
    <button type="button" className="factory-ask__link" disabled={disconnected || state === 'sending'}
      onClick={() => stop()}>{t('stop.actions.stop_now')}</button>
    <StopNowResult state={state} />
  </>;
}

/** The Inbox, work-item page, and agent tab render the same Ask projection. */
export function FactoryAskCards({ asks, revealedAsk, agentName, agentRow, workItemTitle, onAnswer, onOpenAgent, inAgentView, onOpenTerminal, onOpenPage, onStarted, onOutcome, announce, models, modelMeta, recoveries, retainStarts, onOpenWorkItem, terminalBelow }: FactoryAskCardsProps) {
  const { t } = useTranslation('factory');
  const reveal = useCallback((node: HTMLDivElement | null) => {
    node?.scrollIntoView?.({ block: 'nearest' });
  }, []);
  const [pending, setPending] = useState<Map<string, { ask: FactoryAsk; refusal?: LaunchRefusal; failed?: boolean }>>(() => new Map());
  /* A kept start leaves once a newer projection of its ask arrives. It follows
     the asks during render, React's pattern for state that follows a prop. */
  const superseded = retainStarts ? [...pending].filter(([key, { ask }]) =>
    asks.some(row => row.ask_id === ask.ask_id && askProjectionKey(row) !== key)) : [];
  if (superseded.length) setPending(current => {
    const next = new Map(current);
    for (const [key] of superseded) next.delete(key);
    return next;
  });
  const missing = [...pending.values()].filter(({ ask }) => !asks.some(row => row.ask_id === ask.ask_id));
  const sorted = [...asks, ...missing.map(({ ask }) => ({ ...ask, state: 'answered' as const }))].sort((a, b) => {
    if ((a.state === 'open') !== (b.state === 'open')) return a.state === 'open' ? -1 : 1;
    /* A notification's ask comes first among the open ones. */
    if (a !== b && (a === revealedAsk || b === revealedAsk)) return a === revealedAsk ? -1 : 1;
    if (a.opened_at === b.opened_at && hasOpeningSequence(a.opened_seq) && hasOpeningSequence(b.opened_seq)) return a.opened_seq - b.opened_seq;
    return Date.parse(a.opened_at) - Date.parse(b.opened_at);
  });
  const representatives = new Map<string, FactoryAsk>();
  for (const ask of sorted) {
    const group = repeatedGroup(ask);
    if (!group) continue;
    const current = representatives.get(group);
    if (!current || foldPriority(ask) < foldPriority(current)) {
      representatives.set(group, ask);
    }
  }

  return <div className="flex flex-col gap-2">{sorted.map(ask => {
    const group = repeatedGroup(ask);
    const representsGroup = Boolean(group && representatives.get(group) === ask);
    // A notification can reveal a queued card without replacing the first answerable card.
    if (group && !representsGroup && ask !== revealedAsk) return null;
    const sessionId = ask.session_id;
    /* A card names its agent by the view's name for it, and otherwise by its
       kind, such as Build, from its row, and last by the ask's own agent
       name. A page question names the page's writer by its row first. */
    const row = sessionId ? agentRow?.(sessionId, ask.project_id) : undefined;
    const rowTitle = row ? agentTitle(t, row) : undefined;
    const agent = isPageQuestion(ask) ? rowTitle ?? (ask.agent_name || undefined)
      : (sessionId && agentName?.(sessionId, ask.project_id)) || rowTitle || ask.agent_name || undefined;
    const workItem = ask.work_item_id ? workItemTitle?.(ask.work_item_id, ask.project_id) : undefined;
    const key = askProjectionKey(ask);
    // The answer POST can close an ask while desktop is still preparing the launch. Keep its composer
    // mounted in the originating view so its refusal, edited picks and retry controls survive.
    const answer: AskCardProps['onAnswer'] = async (...args) => {
      if (!('pick' in args[1])) return onAnswer(...args);
      setPending(current => new Map(current).set(key, { ask }));
      try { return await onAnswer(...args); }
      catch (error) {
        setPending(current => new Map(current).set(key, { ask, failed: true }));
        throw error;
      }
    };
    function outcome(result: LaunchResult) {
      if (retainStarts) setPending(current => {
        const next = new Map(current);
        if (result.ok) next.delete(key);
        else if (current.has(key)) next.set(key, { ask, refusal: result.refusal });
        return next;
      });
      onOutcome?.(result);
    }
    const failure = pending.get(key);
    const refusal = failure?.refusal;
    // The same parent and key preserve input and focus when a rate spike regroups cards.
    return <div key={JSON.stringify([ask.storeEpoch, key])} ref={ask === revealedAsk ? reveal : undefined}
      className={representsGroup ? 'factory-asks__repeated' : undefined}>
      {representsGroup && <h3>{agent ? t('asks.repeated', { agent }) : t('asks.repeatedUnknown')}</h3>}
      {representsGroup && sessionId && <div className="factory-asks__agent-actions">
        {onOpenAgent && <button type="button" className="factory-ask__link"
          onClick={() => onOpenAgent(sessionId, ask.project_id)}>{t('asks.openAgent')}</button>}
        <StopRepeatedAgent sessionId={sessionId} disconnected={ask.disconnected} />
      </div>}
      {ask.kind === 'session_close' ? <SessionCloseCard ask={ask} workItem={workItem} announce={announce} agent={row} />
        : <FactoryAskCard {...{ ask, agent, workItem, onOpenTerminal, onOpenAgent, inAgentView, onOpenPage, onStarted, announce, models, modelMeta, terminalBelow }}
          agentRow={row} onAnswer={retainStarts ? answer : onAnswer}
          route={coordinatorRoute(ask, asks)}
          onOutcome={retainStarts ? outcome : onOutcome}
          recovery={recoveries?.find(({ record }) => record.ask_id === ask.ask_id && record.opened_seq === ask.opened_seq)} />}
      {(refusal || failure?.failed) && ask.state !== 'open' && <>
        {failure?.failed && <p role="alert">{t('startBox.answerFailed')}</p>}
        {refusal && !['checks', 'setup_failed', 'row_pending', 'branch_refused'].includes(refusal.code) &&
          <LaunchRefusalNote refusal={refusal} agent={t('writers.' + ask.proposal?.flow_agent, { ns: 'factoryLibrary' })}
            harness={ask.proposal?.harness} projectId={ask.project_id} />}
        {ask.work_item_id && onOpenWorkItem && <button className="factory-ask__link" type="button"
          onClick={() => onOpenWorkItem(ask.work_item_id!)}>{t('handoff.openWorkItem')}</button>}
      </>}
    </div>;
  })}</div>;
}
