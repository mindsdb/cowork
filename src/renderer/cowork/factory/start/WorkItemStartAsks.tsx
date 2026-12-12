import { useLayoutEffect, useRef, useState } from 'react';
import { AskDetails, AskRow, AskRowIcon, StartOffNote, useKeptContent } from '../asks/AskRow';
import { oneLine, oneLineText } from '../asks/askHeading';
import Button from '../../components/ui/Button';
import type { FactoryAgentInfo, LaunchResult } from '../../../../shared/factory-launch';
import type { FactoryNotificationTarget } from '../../../../shared/factory-notifications';
import { useTranslation } from '../../../lib/i18n';
import { openFactoryAgentPage, openFactoryAgentTerminal } from '../agent/agentPage';
import { FactoryAskCards, type FactoryAskCardsProps } from '../asks/FactoryAskCards';
import { agentProposal, isWorkItemCard, type FactoryAsk, type SelectedRepository } from '../asks/types';
import { matchesNotificationOpening } from '../inbox/NotificationAsk';
import { usePendingAgent, type StartState } from './HostedStartComposer';
import { ProposalStart, type AnswerAsk, type ProposalRecovery } from './ProposalStart';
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
  /* The page's rows: a failed read of the saved Start comes first, as an
     error, and a saved Start that waits after navigation comes after the asks. */
  const leadingRows = read?.failed || later?.failed ? [<AskRow key="read-failed" tone="error" icon={<AskRowIcon tone="error" />}
    kind={t('asks.rows.error')} text={t('startBox.answerFailed')}>
    <Button size="sm" onClick={refresh}>{t('startBox.retry')}</Button>
  </AskRow>] : [];
  const trailingRows = projectId ? missing.map(recovery => <SavedStartRow key={recovery.record.opened_seq} recovery={recovery} projectId={projectId}
    repositories={repositories} workItemTitle={workItemTitle} answer={answerAndRefresh} outcome={outcome} models={models} modelMeta={modelMeta} />) : [];
  return <FactoryAskCards layout="rows" asks={cards} revealedAsk={notifiedAsk} onAnswer={answerAndRefresh} agentName={agentName} agentRow={agentRow}
    workItemTitle={() => workItemTitle} onOpenAgent={openFactoryAgentPage} onOpenTerminal={openFactoryAgentTerminal}
    onOpenPage={onOpenPage} onOutcome={outcome} recoveries={recoveries} models={models} modelMeta={modelMeta}
    leadingRows={leadingRows} trailingRows={trailingRows} />;
}

/* A saved Start whose ask the snapshot no longer holds, as after navigation:
   its row keeps the Start and its Retry, and Details holds its picks and checks. */
function SavedStartRow({ recovery, projectId, repositories, workItemTitle, answer, outcome, models, modelMeta }: StartCatalog & {
  recovery: ProposalRecovery; projectId: string; repositories?: readonly SelectedRepository[]; workItemTitle?: string;
  answer: AnswerAsk; outcome: (result: LaunchResult) => void;
}) {
  const { t } = useTranslation('factory');
  const { t: writer } = useTranslation('factoryLibrary');
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<StartState | null>(null);
  const content = useKeptContent();
  const { record } = recovery;
  const agent = writer('writers.' + record.flow_agent);
  const title = t('handoff.startNext', { agent });
  const line = record.start_line ?? '';
  const off = state !== null && !state.canStart && !state.busy && state.refused > 0;
  const failed = state?.failed ?? false;
  return <>
    <AskRow tone={failed ? 'error' : 'ask'} icon={<AskRowIcon kind="next_agent" tone={failed ? 'error' : 'ask'} />}
      kind={failed ? t('asks.rows.error') : title} text={failed ? t('startBox.answerFailed') : oneLine(line)} title={failed ? undefined : oneLineText(line)}
      note={off && !failed ? <StartOffNote /> : null} onDetails={() => setOpen(true)}>
      {failed && <Button size="sm" onClick={() => setOpen(true)}>{t('asks.rows.retry')}</Button>}
      {!off && !failed && <Button size="sm" variant="primary" aria-keyshortcuts="Meta+Enter" disabled={!state?.canStart} aria-busy={state?.busy || undefined}
        onClick={() => content.querySelector<HTMLButtonElement>('button[data-factory-start]')?.click()}>
        {state?.busy ? t('startBox.preparing') : t('startBox.start')}<kbd aria-hidden="true" className="ml-1 text-xs opacity-75">⌘↵</kbd>
      </Button>}
    </AskRow>
    <AskDetails open={open} onClose={() => setOpen(false)} title={title} subtitle={workItemTitle} content={content}>
      <article className="factory-ask factory-ask--details">
        <ProposalStart projectId={projectId}
          proposal={{ ...record.pick, repositories, flow_agent: record.flow_agent, start_line: record.start_line }} startable
          recovery={recovery} ready onAnswer={answer} onOutcome={outcome} models={models} modelMeta={modelMeta}
          details={{ showChecks: true, lead: null, onState: setState }} />
      </article>
    </AskDetails>
  </>;
}
