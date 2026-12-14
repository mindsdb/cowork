import { useCallback, useState, type ReactElement } from 'react';
import { COORDINATOR_LIFECYCLE_KINDS, isOneOf } from '../../../../shared/factory-contract';
import type { LaunchRefusal, LaunchResult } from '../../../../shared/factory-launch';
import { LaunchRefusalNote, refusalFailsStart } from '../launch/LaunchChecks';
import { useTranslation } from '../../../lib/i18n';
import { SessionCloseCard } from '../agents/SessionCloseCard';
import type { AskAgentRow } from './askHeading';
import { BLOCKING_ASK_KINDS } from '../inbox/inboxModel';
import { StopNowResult, useStopNow } from '../useStopNow';
import { agentTitle } from '../agents/agentsLabels';
import { FactoryAskCard, type AskCardProps } from './FactoryAskCard';
import { AskRows } from './AskRow';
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
  /** `rows`: each open ask, and each kept Start that failed, as one row
   * under "N waiting on you", errors first and then asks, newest first. A
   * closed ask leaves the list, since the page's History holds it. The agent
   * page and the work item page show asks so. */
  layout?: 'cards' | 'rows';
  /** Rows the caller adds to the list, each keyed: its errors come first,
   * and the rest come after the asks. A row that turns into an error moves
   * up within the one list, so it keeps its state. */
  extraRows?: readonly ExtraAskRow[];
}

export interface ExtraAskRow {
  row: ReactElement;
  error: boolean;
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
export function FactoryAskCards({ asks, revealedAsk, agentName, agentRow, workItemTitle, onAnswer, onOpenAgent, inAgentView, onOpenTerminal, onOpenPage, onStarted, onOutcome, announce, models, modelMeta, recoveries, retainStarts, onOpenWorkItem, terminalBelow,
  layout = 'cards', extraRows = [] }: FactoryAskCardsProps) {
  const { t } = useTranslation('factory');
  const rows = layout === 'rows';
  /* The rows that show an error, by their projection key. */
  const [errors, setErrors] = useState<ReadonlySet<string>>(() => new Set());
  const errorChange = useCallback((key: string, error: boolean) => setErrors(current => {
    if (current.has(key) === error) return current;
    const next = new Set(current);
    if (error) next.add(key); else next.delete(key);
    return next;
  }), []);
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
  const sorted = [...asks, ...missing.map(({ ask }) => ({ ...ask, state: 'answered' as const }))]
    .filter(ask => !isOneOf(COORDINATOR_LIFECYCLE_KINDS, ask.kind)).sort((a, b) => {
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

  function render(ask: FactoryAsk, asRow: boolean) {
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
    /* A kept Start that failed after its ask closed: a card says so under
       itself, and a row shows it as an error with the same note in Details.
       A row's refused check, branch or worktree is no error: the row says
       Start is off, and Details holds the refusal. */
    const keptFailure = Boolean(refusal || failure?.failed) && ask.state !== 'open';
    const keptError = Boolean(failure?.failed || (refusal && refusalFailsStart(refusal))) && ask.state !== 'open';
    const keptNote = keptFailure ? <>
      {failure?.failed && !asRow && <p role="alert">{t('startBox.answerFailed')}</p>}
      {refusal && !['checks', 'setup_failed', 'row_pending', 'branch_refused'].includes(refusal.code) &&
        <LaunchRefusalNote refusal={refusal} agent={t('writers.' + ask.proposal?.flow_agent, { ns: 'factoryLibrary' })}
          harness={ask.proposal?.harness} projectId={ask.project_id} />}
      {ask.work_item_id && onOpenWorkItem && <button className="factory-ask__link" type="button"
        onClick={() => onOpenWorkItem(ask.work_item_id!)}>{t('handoff.openWorkItem')}</button>}
    </> : null;
    // The same parent and key preserve input and focus when a rate spike regroups cards.
    return <div key={JSON.stringify([ask.storeEpoch, key])} ref={ask === revealedAsk ? reveal : undefined}
      className={representsGroup ? 'factory-asks__repeated' : undefined}>
      {representsGroup && <h3>{agent ? t('asks.repeated', { agent }) : t('asks.repeatedUnknown')}</h3>}
      {representsGroup && sessionId && <div className="factory-asks__agent-actions">
        {onOpenAgent && <button type="button" className="factory-ask__link"
          onClick={() => onOpenAgent(sessionId, ask.project_id)}>{t('asks.openAgent')}</button>}
        <StopRepeatedAgent sessionId={sessionId} disconnected={ask.disconnected} />
      </div>}
      {ask.kind === 'session_close' ? <SessionCloseCard ask={ask} workItem={workItem} announce={announce} layout={asRow ? 'row' : 'card'} agent={row} />
        : <FactoryAskCard {...{ ask, agent, workItem, onOpenTerminal, onOpenAgent, inAgentView, onOpenPage, onStarted, announce, models, modelMeta, terminalBelow }}
          agentRow={row} onAnswer={retainStarts ? answer : onAnswer}
          route={coordinatorRoute(ask, asks)}
          onOutcome={retainStarts ? outcome : onOutcome}
          recovery={recoveries?.find(({ record }) => record.ask_id === ask.ask_id && record.opened_seq === ask.opened_seq)}
          layout={asRow ? 'row' : 'card'} keptError={asRow && keptError ? t('startBox.answerFailed') : null}
          keptNote={asRow && keptFailure ? keptNote : undefined} onErrorChange={asRow ? error => errorChange(key, error) : undefined} />}
      {!asRow && keptFailure && keptNote}
    </div>;
  }

  if (!rows) return <div className="flex flex-col gap-2">{sorted.map(ask => render(ask, false))}</div>;
  /* An open ask is a row, and so is a kept Start until its agent starts or
     its failure clears, and a saved go that waits for its Start or Retry.
     A go whose agent started, claimed or used, is done unless its setup then
     failed, so it leaves with any other closed ask for the page's History. */
  const isRow = (ask: FactoryAsk) => ask.state === 'open' || pending.has(askProjectionKey(ask))
    || Boolean(recoveries?.some(({ record, held }) => record.ask_id === ask.ask_id && record.opened_seq === ask.opened_seq
      && (Boolean(held) || (record.state === 'approved' && !record.session_id))));
  const newestFirst = (a: FactoryAsk, b: FactoryAsk) => {
    if (a !== b && (a === revealedAsk || b === revealedAsk)) return a === revealedAsk ? -1 : 1;
    if (a.opened_at === b.opened_at && hasOpeningSequence(a.opened_seq) && hasOpeningSequence(b.opened_seq)) return b.opened_seq - a.opened_seq;
    return Date.parse(b.opened_at) - Date.parse(a.opened_at);
  };
  const failed = (ask: FactoryAsk) => {
    const key = askProjectionKey(ask);
    const kept = pending.get(key);
    return errors.has(key) || Boolean(ask.state !== 'open' && (kept?.failed || (kept?.refusal && refusalFailsStart(kept.refusal))));
  };
  const rowAsks = sorted.filter(isRow).sort((a, b) => failed(a) === failed(b) ? newestFirst(a, b) : failed(a) ? -1 : 1);
  const shown = rowAsks.map(ask => render(ask, true)).filter(Boolean);
  /* One array, so a caller's row that becomes an error moves without
     remounting. */
  const listed = [...extraRows.filter(extra => extra.error).map(extra => extra.row), ...shown,
    ...extraRows.filter(extra => !extra.error).map(extra => extra.row)];
  /* A closed plan whose input Cowork didn't type stays a card under the rows,
     outside the count, so the user's words stay in reach: History holds the
     answer, not the words. */
  const untyped = sorted.filter(ask => !isRow(ask) && ask.untypedNote).map(ask => render(ask, false));
  return <>
    <AskRows count={listed.length}>{listed}</AskRows>
    {untyped.length > 0 && <div className={'flex flex-col gap-2' + (listed.length > 0 ? ' mt-2' : '')}>{untyped}</div>}
  </>;
}
