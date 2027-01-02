import { useCallback, useContext, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { AskDetails, AskRow, AskRowIcon, isRowStartKey, RowStartButton, startFromRow, StartOffNote, useKeptContent } from '../asks/AskRow';
import { oneLine } from '../asks/askHeading';
import Button from '../../components/ui/Button';
import type { FactoryAgentInfo, LaunchResult } from '../../../../shared/factory-launch';
import { isEditReopenReason, type WorkItemMode } from '../../../../shared/factory-contract';
import type { FactoryNotificationTarget } from '../../../../shared/factory-notifications';
import { oneLineText } from '../../../../shared/factory-one-line';
import { useTranslation } from '../../../lib/i18n';
import { openFactoryAgentPage, openFactoryAgentTerminal } from '../agent/agentPage';
import { agentTitle } from '../agents/agentsLabels';
import { FactoryAskCards, type ExtraAskRow, type FactoryAskCardsProps } from '../asks/FactoryAskCards';
import { HeldReplies, useReplyRows } from '../asks/ReplyRow';
import { answeredOnStage, StageStartContext } from '../asks/stageStart';
import { agentProposal, isWorkItemCard, type FactoryAsk, type SelectedRepository } from '../asks/types';
import { matchesNotificationOpening } from '../inbox/NotificationAsk';
import { usePendingAgent, type StartState } from './HostedStartComposer';
import { ProposalStart, type AnswerAsk, type ProposalRecovery } from './ProposalStart';
import type { StartCatalog } from './StartPicks';
import { readLaunchOpening } from './firstStart';
import { savedGoEnd } from './handoffStart';
import { startEndLine } from './startEndWords';
import { useStartRecord } from './startRecord';
import { useSavedStartFrame, type SavedStartFrame } from '../inbox/savedStartFrame';
import { useTodoStartPhase } from './todoStart';
import { useOpening, useFirstStart } from './useFirstStart';
import { closedForEdit, isPreparedStart, openingBetween, PreparedStartCard, type StartCardItem } from '../inbox/PreparedStartCard';
import type { AwaitedReopen } from '../inbox/startCardReopen';
import { isDraftTodo, type InboxAgent, type InboxWorkItem } from '../inbox/inboxModel';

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
  /* The work item's mode: in Auto, each open ask's line ends with whether
     Auto answers it or it needs you. */
  workItemMode?: WorkItemMode;
  /* Null while the window's store hasn't read the work item's repositories
     (followPart): a saved Start then stays off, so it never starts with none. */
  repositories?: readonly SelectedRepository[] | null;
  projectId?: string;
  notification?: Extract<FactoryNotificationTarget, { kind: 'agent' | 'work-item' }>;
  onStarted?: (id: string, agent: FactoryAgentInfo) => void;
  /* The work item as the Inbox snapshot carries it, whose kind,
     repositories and coordinator's suggestion its first agent's card opens
     on (PreparedStartCard). */
  workItem?: StartCardItem & Pick<InboxWorkItem, 'item_type' | 'state'>;
  /* Where a to-do came from, for its card's foot. */
  todoSource?: ReactNode;
  /* The Inbox's stream runs, so the card's Start can go. */
  live?: boolean;
  /* The work item's agents, each with its state. A launch changes them once
     it takes its session and again once its agent spawns, so the page reads
     a saved go again then (readKey below). */
  agents?: readonly Pick<InboxAgent, 'session_id' | 'state'>[];
  /* The same agents' rows, whose waits for a reply each take a row here (ReplyRow). */
  replyAgents?: readonly InboxAgent[];
}

const NO_REPLY_AGENTS: readonly InboxAgent[] = [];

export function WorkItemStartAsks(props: WorkItemStartProps) {
  return <WorkItemStartPanel key={JSON.stringify([props.storeKey, props.workItemId])} {...props} />;
}

function WorkItemStartPanel({ asks, answer, prompts = [], agentName, closeRequests = [], agentRow, onOpenPage, workItemId, workItemTitle, workItemMode, repositories, projectId, notification, onStarted, models, modelMeta, workItem, todoSource, live = true, agents = [], replyAgents = NO_REPLY_AGENTS }: WorkItemStartProps) {
  const { t } = useTranslation('factory');
  const { t: inbox } = useTranslation('factoryInbox');
  const replyRows = useReplyRows(replyAgents, agent => agentName?.(agent.session_id, agent.project_id) ?? agentTitle(inbox, agent), live);
  const [revision, setRevision] = useState(0);
  const notifiedAsk = notification?.askId ? asks.find(ask => ask.state === 'open' && matchesNotificationOpening(ask, notification)
    && (projectId === undefined || ask.project_id === projectId)
    && (notification.kind !== 'agent' || ask.session_id === notification.sessionId)
    && (ask.work_item_id === workItemId || ask.work_item_id === null)) : undefined;
  /* The reopen a prepared card's Start or its change of repositories waits for, so the card stays for it. */
  const [awaited, setAwaited] = useState<AwaitedReopen | null>(null);
  const nativePrompts = new Set(prompts);
  const closing = new Set(closeRequests);
  const cards = asks.filter(ask => {
    if (notification?.storeEpoch !== undefined && notification.storeEpoch !== ask.storeEpoch) return false;
    /* A newer opening of the notified ask is another ask to answer, except
       the one an edit of its own card made, as a new kind on a first start's
       or new repositories on that or a hand-off's. */
    if (notification && ask.ask_id === notification.askId && !matchesNotificationOpening(ask, notification)
      && !((isPreparedStart(ask) || ask.handoff?.kind === 'next') && isEditReopenReason(ask.launch_failure_reason))) return false;
    return ask === notifiedAsk || nativePrompts.has(ask) || closing.has(ask) || (ask.work_item_id === workItemId
      && (projectId === undefined || ask.project_id === projectId) && isWorkItemCard(ask));
  });
  const openings = cards.filter(ask => agentProposal(ask))
    .map(ask => [ask.ask_id, ask.opened_seq, ask.state]);
  /* An answer records its go before the launch takes a session, so a read
     between the two finds an approved go with no session, which reads as a
     Start still to send. The launch then changes the work item's agents, so
     the page reads the go again: a started go leaves the rows for History,
     and a go whose launch never ran keeps its Start. */
  const agentStates = [...agents].sort((a, b) => a.session_id.localeCompare(b.session_id)).map(agent => [agent.session_id, agent.state]);
  const readKey = JSON.stringify([revision, openings, agentStates]);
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
  /* The saved Starts whose Start failed, by their opening, so the list puts
     their rows with the errors. */
  const [savedErrors, setSavedErrors] = useState<ReadonlySet<number>>(() => new Set());
  const savedErrorChange = useCallback((openedSeq: number, error: boolean) => setSavedErrors(current => {
    if (current.has(openedSeq) === error) return current;
    const next = new Set(current);
    if (error) next.add(openedSeq); else next.delete(openedSeq);
    return next;
  }), []);
  /* The snapshot contains open asks only. A saved approval keeps its retry
     controls after navigation, but for the start the stage row shows, whose
     launch still runs. */
  const stageStart = useContext(StageStartContext);
  const missing = recoveries.filter(({ record, held }) => (record.state === 'approved' || held) && !answeredOnStage(stageStart, record)
    && !cards.some(ask => ask.ask_id === record.ask_id && ask.opened_seq === record.opened_seq));
  /* While a Draft's "No agent yet." frame stands in a saved Start's place
     (savedStartFrame.ts), the saved Start draws no row, and the frame's
     Start opens its Details. */
  const frame = useSavedStartFrame();
  const saved = projectId ? missing.map(recovery => <SavedStartRow key={'saved-' + recovery.record.opened_seq} recovery={recovery}
    projectId={projectId} repositories={repositories} workItemTitle={workItemTitle} answer={answerAndRefresh} outcome={outcome}
    models={models} modelMeta={modelMeta} onErrorChange={savedErrorChange} frame={frame} />) : [];
  /* The page's rows: a failed read of the saved Start, and a saved Start
     that failed, come first, as errors; a saved Start that waits after
     navigation comes after the asks, and so does an agent's wait for a
     reply. */
  const extraRows: ExtraAskRow[] = [
    ...(read?.failed || later?.failed ? [{ error: true, row: <AskRow key="read-failed" tone="error" icon={<AskRowIcon tone="error" />}
      kind={t('asks.rows.error')} text={t('startBox.answerFailed')}>
      <Button size="sm" onClick={refresh}>{t('startBox.retry')}</Button>
    </AskRow> }] : []),
    ...(frame ? [] : saved.map((row, index) => ({ error: savedErrors.has(missing[index].record.opened_seq), row }))),
    ...replyRows,
  ];
  /* The first agent's own first start, open with no go, shows as its own
     card, not a row. An edit of the work item closes its ask and opens it
     again, which the window can draw one at a time, and the card stays on its
     last opening between the two: for an edit of the card's own (`awaited`),
     and for one it doesn't wait for, as the coordinator's pick of
     repositories. A Draft to-do shows the card with no ask, until its Start
     opens one. A work item has one first start, so the card is one card
     through all of them. */
  const [drawn, setDrawn] = useState<FactoryAsk | null>(null);
  const opened = workItem?.id === workItemId ? cards.find(isPreparedStart) : undefined;
  if (opened && opened !== drawn) setDrawn(opened);
  const prepared = opened ?? openingBetween(asks, awaited) ?? closedForEdit(asks, drawn);
  const todoStart = useTodoStartPhase(workItemId);
  const todo = drawn === null && workItem?.id === workItemId
    && (isDraftTodo(workItem) || todoStart === 'creating');
  return <>
    {(prepared || todo) && workItem && <PreparedStartCard key={workItem.id} ask={prepared ?? null} item={workItem} source={todoSource} workItemMode={workItemMode} live={live}
      revealed={prepared !== undefined && prepared === notifiedAsk}
      onAwaitReopen={setAwaited} onAnswer={answerAndRefresh}
      onOutcome={outcome} models={models} modelMeta={modelMeta} />}
    <FactoryAskCards layout="rows" asks={prepared ? cards.filter(ask => ask !== prepared) : cards} revealedAsk={notifiedAsk}
      onAnswer={answerAndRefresh} agentName={agentName} agentRow={agentRow}
      workItemTitle={() => workItemTitle} workItemMode={() => workItemMode} onOpenAgent={openFactoryAgentPage} onOpenTerminal={openFactoryAgentTerminal}
      onOpenPage={onOpenPage} onOutcome={outcome} recoveries={recoveries} models={models} modelMeta={modelMeta}
      extraRows={extraRows} stopHereFailures={{ work_item_id: workItemId }}
      stood={ask => ask.work_item_id === workItemId || (ask.work_item_id === null && agents.some(agent => agent.session_id === ask.session_id))} />
    <HeldReplies agents={replyAgents} />
    {frame && saved}
  </>;
}

/* A saved Start whose ask the snapshot no longer holds, as after navigation:
   its row keeps the Start and its Retry, and Details holds its picks and
   checks. In a Draft's frame, it draws no row, the frame opens its Details,
   and their Start waits while the Inbox's stream is down. */
function SavedStartRow({ recovery, projectId, repositories, workItemTitle, answer, outcome, models, modelMeta, onErrorChange, frame }: StartCatalog & {
  recovery: ProposalRecovery; projectId: string; repositories?: readonly SelectedRepository[] | null; workItemTitle?: string;
  answer: AnswerAsk; outcome: (result: LaunchResult) => void;
  /* Whether its Start failed, so the list puts it with the errors. */
  onErrorChange: (openedSeq: number, error: boolean) => void;
  frame: SavedStartFrame | null;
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
  /* Why its last launch started no agent, once the card that ran it is gone. */
  const end = savedGoEnd(useStartRecord({ ask_id: record.ask_id, opened_seq: record.opened_seq }));
  const failed = end !== null || (state?.failed ?? false);
  const failure = end ? startEndLine(end, agent, record.pick.harness, t) : t('startBox.answerFailed');
  const reportError = useEffectEvent((error: boolean) => onErrorChange(record.opened_seq, error));
  useEffect(() => {
    reportError(failed);
    return () => { if (failed) reportError(false); };
  }, [failed]);
  function rowKey(event: KeyboardEvent<HTMLDivElement>) {
    if (!isRowStartKey(event) || off || failed) return;
    event.preventDefault();
    startFromRow({ state, content, onReview: () => setOpen(true) });
  }
  useEffect(() => frame?.register(record.ask_id, record.opened_seq, () => setOpen(true)), [frame, record.ask_id, record.opened_seq]);
  return <>
    {!frame && <AskRow tone={failed ? 'error' : 'ask'} icon={<AskRowIcon kind="next_agent" tone={failed ? 'error' : 'ask'} />}
      kind={failed ? t('asks.rows.error') : title} text={failed ? failure : oneLine(line)} title={failed ? failure : oneLineText(line)}
      note={off && !failed ? <StartOffNote /> : null} onDetails={() => setOpen(true)} onKeyDown={rowKey}>
      {failed && <Button size="sm" onClick={() => setOpen(true)}>{t('asks.rows.retry')}</Button>}
      {!off && !failed && <RowStartButton state={state} content={content} onReview={() => setOpen(true)} />}
    </AskRow>}
    <AskDetails open={open} onClose={() => setOpen(false)} title={title} subtitle={workItemTitle} content={content}>
      <article className="factory-ask factory-ask--details">
        <ProposalStart projectId={projectId}
          proposal={{ ...record.pick, repositories: repositories ?? undefined, flow_agent: record.flow_agent, work_kind: record.work_kind ?? undefined, start_line: record.start_line }} startable
          recovery={recovery} ready onAnswer={answer} onOutcome={outcome} models={models} modelMeta={modelMeta}
          startOff={(frame !== null && !frame.live) || repositories === null} details={{ showChecks: true, lead: null, onState: setState }} />
      </article>
    </AskDetails>
  </>;
}
