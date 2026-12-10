import { useLayoutEffect, useRef, useState } from 'react';
import type { FactoryAgentInfo, LaunchResult } from '../../../../shared/factory-launch';
import type { FactoryNotificationTarget } from '../../../../shared/factory-notifications';
import { useTranslation } from '../../../lib/i18n';
import { openFactoryAgentPage, openFactoryAgentTerminal } from '../agent/agentPage';
import { FactoryAskCards, type FactoryAskCardsProps } from '../asks/FactoryAskCards';
import { agentProposal, isWorkItemCard, type FactoryAsk, type SelectedRepository } from '../asks/types';
import { matchesNotificationOpening } from '../inbox/NotificationAsk';
import { usePendingAgent } from './HostedStartComposer';
import { ProposalStart, type AnswerAsk } from './ProposalStart';
import type { StartCatalog } from './StartPicks';
import { readLaunchOpening } from './firstStart';
import { useOpening, useFirstStart } from './useFirstStart';

interface WorkItemStartProps extends StartCatalog {
  asks: FactoryAsk[];
  answer: AnswerAsk;
  prompts?: FactoryAsk[];
  agentName?: FactoryAskCardsProps['agentName'];
  /* The work item's agents' requests to end, listed with its questions and
     prompts so a repeated agent folds to one card, and the rows that name
     each agent by its kind. */
  closeRequests?: FactoryAsk[];
  agentRow?: FactoryAskCardsProps['agentRow'];
  /* Opens a page question's Library page at its item. */
  onOpenPage?: FactoryAskCardsProps['onOpenPage'];
  storeKey: string;
  workItemId: string;
  workItemTitle?: string;
  repositories?: readonly SelectedRepository[];
  projectId?: string;
  notification?: Extract<FactoryNotificationTarget, { kind: 'agent' | 'work-item' }>;
  onStarted?: (id: string, agent: FactoryAgentInfo) => void;
}

export function WorkItemStartAsks(props: WorkItemStartProps) {
  return <WorkItemStartPanel key={JSON.stringify([props.storeKey, props.workItemId])} {...props} />;
}

function WorkItemStartPanel({ asks, answer, prompts = [], agentName, closeRequests = [], agentRow, onOpenPage, workItemId, workItemTitle, repositories, projectId, notification, onStarted, models, modelMeta }: WorkItemStartProps) {
  const { t } = useTranslation('factory');
  const [revision, setRevision] = useState(0);
  const notifiedAsk = notification?.askId ? asks.find(ask => ask.state === 'open' && matchesNotificationOpening(ask, notification)
    && (projectId === undefined || ask.project_id === projectId)
    && (notification.kind !== 'agent' || ask.session_id === notification.sessionId)
    && (ask.work_item_id === workItemId || ask.work_item_id === null)) : undefined;
  const nativePrompts = new Set(prompts);
  const closing = new Set(closeRequests);
  const cards = asks.filter(ask => {
    if (notification?.storeEpoch !== undefined && notification.storeEpoch !== ask.storeEpoch) return false;
    if (notification && ask.ask_id === notification.askId && !matchesNotificationOpening(ask, notification)) return false;
    return ask === notifiedAsk || nativePrompts.has(ask) || closing.has(ask) || (ask.work_item_id === workItemId
      && (projectId === undefined || ask.project_id === projectId) && isWorkItemCard(ask));
  });
  const openings = cards.filter(ask => agentProposal(ask))
    .map(ask => [ask.ask_id, ask.opened_seq, ask.state]);
  const readKey = JSON.stringify([revision, openings]);
  const read = useFirstStart(workItemId, readKey);
  const later = useOpening(workItemId, readKey, readLaunchOpening);
  const refresh = () => setRevision(value => value + 1);
  const recoveries: NonNullable<FactoryAskCardsProps['recoveries']> = [later, read].flatMap(result => result?.record
    ? [{ record: result.record, held: result.held, refresh }] : []);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const [pendingSession, setPendingSession] = useState<string | null>(null);
  function started(agent: FactoryAgentInfo) {
    if (mounted.current && agent.workItemId === workItemId) {
      setPendingSession(null);
      onStarted?.(workItemId, agent);
    }
  }
  usePendingAgent(pendingSession, started);
  function outcome(result: LaunchResult) {
    if (!mounted.current) return;
    if (result.ok) started(result.agent);
    else if (result.refusal.code === 'row_pending') setPendingSession(result.refusal.sessionId);
  }
  /* Only a proposal's Start changes the first-start record. An agent's
     permission or question leaves it as it was. */
  const answerAndRefresh: AnswerAsk = async (...args) => {
    try { return await answer(...args); }
    finally {
      const [, body] = args;
      if (mounted.current && 'decision' in body && body.decision === 'start') refresh();
    }
  };
  // The snapshot contains open asks only. A saved approval keeps its retry controls after navigation.
  const missing = recoveries.filter(({ record, held }) => (record.state === 'approved' || held)
    && !cards.some(ask => ask.ask_id === record.ask_id && ask.opened_seq === record.opened_seq));
  return <>
    {cards.length > 0 && <FactoryAskCards asks={cards} revealedAsk={notifiedAsk} onAnswer={answerAndRefresh} agentName={agentName} agentRow={agentRow}
      workItemTitle={() => workItemTitle} onOpenAgent={openFactoryAgentPage} onOpenTerminal={openFactoryAgentTerminal}
      onOpenPage={onOpenPage} onOutcome={outcome} recoveries={recoveries} models={models} modelMeta={modelMeta} />}
    {projectId && missing.map(recovery => <ProposalStart key={recovery.record.opened_seq} projectId={projectId}
      proposal={{ ...recovery.record.pick, repositories, flow_agent: recovery.record.flow_agent, start_line: recovery.record.start_line }} startable
      recovery={recovery} ready onAnswer={answerAndRefresh} onOutcome={outcome} models={models} modelMeta={modelMeta} />)}
    {(read?.failed || later?.failed) && <p role="alert">{t('startBox.answerFailed')}{' '}
      <button type="button" className="factory-ask__link" onClick={refresh}>{t('startBox.retry')}</button></p>}
  </>;
}
