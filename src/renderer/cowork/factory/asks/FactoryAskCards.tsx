import { useCallback, useEffect, useEffectEvent, useState, type ReactElement, type ReactNode } from 'react';
import { COORDINATOR_LIFECYCLE_KINDS, isOneOf, type WorkItemMode } from '../../../../shared/factory-contract';
import { isAntonRefusal, isHeldRefusal, type LaunchRefusal, type LaunchResult } from '../../../../shared/factory-launch';
import { LaunchRefusalNote, refusalFailsStart } from '../launch/LaunchChecks';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { SessionCloseCard } from '../agents/SessionCloseCard';
import type { AskAgentRow } from './askHeading';
import { BLOCKING_ASK_KINDS } from '../inbox/inboxModel';
import { WAITING_ASK_KINDS } from '../library/trayModel';
import { StopNowResult, useStopNow } from '../useStopNow';
import { agentTitle } from '../agents/agentsLabels';
import { readFirstStart, readLaunchOpening, type LaunchOpening } from '../start/firstStart';
import { usePendingAgent } from '../start/HostedStartComposer';
import { useOpening } from '../start/useFirstStart';
import { FactoryAskCard, type AskCardProps } from './FactoryAskCard';
import { AskRows } from './AskRow';
import { NO_KEPT_STARTS, startAnswered, startDone, startFailed, startSent, withoutSuperseded, type KeptStarts } from './keptStarts';
import { askProjectionKey, coordinatorRoute, hasOpeningSequence, isExternalWriteAsk, isPageQuestion, openedAhead, type FactoryAsk } from './types';
import type { AutoStarts } from './useAutoAnswers';

export interface FactoryAskCardsProps extends Pick<AskCardProps, 'onAnswer' | 'onOpenTerminal' | 'onStarted' | 'onOutcome' | 'announce' | 'models' | 'modelMeta' | 'onOpenPage' | 'inAgentView' | 'terminalBelow'> {
  asks: FactoryAsk[];
  retainStarts?: boolean;
  /** The Starts the window's Auto sender keeps (useAutoAnswers), for the one
   * list that shows them, the Inbox's. Each draws as a click's kept Start
   * does, over the go the sidecar saved for it (SavedGoCard). */
  autoStarts?: AutoStarts;
  onOpenWorkItem?: (id: string) => void;
  recoveries?: NonNullable<AskCardProps['recovery']>[];
  revealedAsk?: FactoryAsk;
  agentName?: (sessionId: string, projectId: string) => string | undefined;
  /* The agent's row, where the caller holds it, so a request to end can name
     the agent by its kind, and a Claude Code agent's plan its buttons and its
     effort. */
  agentRow?: (sessionId: string, projectId: string) => AskAgentRow | undefined;
  workItemTitle?: (workItemId: string, projectId: string) => string | undefined;
  /** The work item's mode, where the caller holds it. In Auto, each open
   * ask's line ends with whether Auto answers it or it waits on you. */
  workItemMode?: (workItemId: string, projectId: string) => WorkItemMode | undefined;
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
  /** Whether an agent that asks repeatedly shows one of its asks under its
   * heading, with Open the agent and Stop now. The Inbox's coordinator rows
   * turn it off, so each ask its count holds keeps a row of its own. */
  foldRepeated?: boolean;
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

/* Oldest first: by opened time, and then by the sidecar's opening sequence. */
function openingOrder(a: FactoryAsk, b: FactoryAsk) {
  if (a.opened_at === b.opened_at && hasOpeningSequence(a.opened_seq) && hasOpeningSequence(b.opened_seq)) return a.opened_seq - b.opened_seq;
  return Date.parse(a.opened_at) - Date.parse(b.opened_at);
}

/* Whether an open ask holds its agent's later asks in the Inbox until it
   closes, as queues_inbox_answers in cowork-server's
   cowork/factory/ask_broker.py reads it: an ask of WAITING_ASK_KINDS that
   the Inbox can answer, never a secret one or a Library page's question.
   The Inbox answers a Codex tab's hook ask in any order, Build works on
   beside the sub-issues' card (openedAhead), and a Codex · MindsHub ask or a
   Claude Code hook ask whose answer its harness took holds nothing more. */
function holdsLaterAsks(ask: FactoryAsk) {
  if ((ask.harness === 'codex_tab' && ask.source === 'hook') || openedAhead(ask)) return false;
  if (ask.sent_at && ((ask.harness === 'codex_engine' && ask.source === 'engine') || (ask.harness === 'claude_code' && ask.source === 'hook'))) return false;
  return WAITING_ASK_KINDS.has(ask.kind) && ask.answerable_in.includes('inbox') && !ask.secret && !isPageQuestion(ask);
}

/* The earlier ask a queued ask waits behind: its agent's oldest open ask
   that holds the agent's later asks, as AskBroker._reserve in
   cowork-server's cowork/factory/ask_broker.py picks it. That ask waits
   behind none itself. Undefined when the list doesn't hold it. */
function earlierAsk(ask: FactoryAsk, asks: readonly FactoryAsk[]): FactoryAsk | undefined {
  if (ask.state !== 'open' || !ask.queue_blocked || !ask.session_id) return undefined;
  return asks.filter(other => other.ask_id !== ask.ask_id && other.state === 'open' && !other.queue_blocked
    && other.project_id === ask.project_id && other.session_id === ask.session_id && holdsLaterAsks(other)).sort(openingOrder)[0];
}

function StopRepeatedAgent({ sessionId, disconnected }: { sessionId: string; disconnected?: boolean }) {
  const { t } = useTranslation('factory');
  const { state, stop } = useStopNow(sessionId);
  return <>
    <Button size="sm" disabled={disconnected || state === 'sending'} onClick={() => stop()}>{t('stop.actions.stop_now')}</Button>
    <StopNowResult state={state} className="factory-asks__stop-result" />
  </>;
}

/* Whether a kept Start's note names its launch's refusal. A click's card
   keeps the composer that launched, which shows a held refusal itself
   (isHeldRefusal). A saved go's card ran no launch, so its composer shows
   only the held refusals it reads again: desktop main's held setup and
   branch (heldSetup), the checks the launch refused (setHostedChecks), and
   a pending tab row, which the note never named. Its note names a busy
   folder, an unconfirmed Anton start, and changed skill warnings when Auto
   sent the launch before this composer opened. */
function keptNoteNames(refusal: LaunchRefusal, savedGo: boolean): boolean {
  if (!isHeldRefusal(refusal)) return true;
  return savedGo && (refusal.code === 'worktree_busy' || refusal.code === 'anton_start_unconfirmed'
    || (refusal.code === 'go_refused' && refusal.go === 'skill_warnings_changed'));
}

/* The card of a Start that Auto sent and whose launch started no agent. No
   click on this card made its go, so the card reads the go the sidecar saved,
   as a work item's page does for a saved Start (WorkItemStartAsks), and shows
   the picks and the line that go recorded, with its Start or its Retry.
   `note` is the kept Start's note, under the card. The kept Start leaves
   through `onDone` once the sidecar holds no such go, as for an ask that
   closed another way, or once the go's agent started. */
/* A kept Start whose launch started its agent before the sidecar saved the
   agent's tab row (`row_pending`) leaves once that agent opens, as a
   card's own Start then shows the agent, so its answered row keeps no live
   Start. */
function KeptStartWatch({ sessionId, onStarted }: { sessionId: string; onStarted: () => void }) {
  usePendingAgent(sessionId, onStarted);
  return null;
}

function SavedGoCard({ note, onDone, ...card }: AskCardProps & { note: ReactNode; onDone: () => void }) {
  const { ask } = card;
  const [revision, setRevision] = useState(0);
  const later = ask.handoff?.kind === 'next';
  const reader = useCallback((id: string, signal: AbortSignal): Promise<LaunchOpening | null> => (
    later ? readLaunchOpening(id, signal, ask.ask_id) : readFirstStart(id, signal)), [later, ask.ask_id]);
  const read = useOpening(ask.work_item_id, revision, reader);
  const record = read?.record ?? null;
  const saved = record !== null && record.ask_id === ask.ask_id && record.opened_seq === ask.opened_seq && record.state !== 'open';
  const done = read !== null && !read.failed && !read.refreshing && (!saved || record.state === 'used');
  const leave = useEffectEvent(onDone);
  useEffect(() => {
    if (done) leave();
  }, [done]);
  if (!read || done) return null;
  /* A read that failed shows the kept Start without its go, as a click's. */
  if (!saved) return read.failed ? <><FactoryAskCard {...card} />{note}</> : null;
  return <>
    <FactoryAskCard {...card} recovery={{ record, held: read.held, refresh: () => setRevision(value => value + 1) }} />
    {note}
  </>;
}

/** The Inbox, work-item page, and agent tab render the same Ask projection. */
export function FactoryAskCards({ asks, revealedAsk, agentName, agentRow, workItemTitle, workItemMode, onAnswer, onOpenAgent, inAgentView, onOpenTerminal, onOpenPage, onStarted, onOutcome, announce, models, modelMeta, recoveries, retainStarts, autoStarts, onOpenWorkItem, terminalBelow,
  layout = 'cards', extraRows = [], foldRepeated = true }: FactoryAskCardsProps) {
  const { t } = useTranslation('factory');
  const rows = layout === 'rows';
  const groupOf = (ask: FactoryAsk) => (foldRepeated ? repeatedGroup(ask) : null);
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
  /* The earlier ask a queued ask's link just showed, by its id: its card or
     row comes into view and takes the focus, once per click. */
  const [showing, setShowing] = useState<string | null>(null);
  const show = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    node.scrollIntoView?.({ block: 'nearest' });
    node.querySelector<HTMLElement>('[data-factory-ask]')?.focus();
    setShowing(null);
  }, []);
  /* The Starts this list's own clicks sent (keptStarts.ts). */
  const [clicked, setClicked] = useState<KeptStarts>(NO_KEPT_STARTS);
  /* A kept start leaves once a newer projection of its ask arrives. It follows
     the asks during render, React's pattern for state that follows a prop. */
  const ownStarts = withoutSuperseded(clicked, asks);
  if (ownStarts !== clicked) setClicked(ownStarts);
  /* Auto's kept Starts show with the list's own. A click on the same ask
     here takes its place. */
  const autoKept = autoStarts ? withoutSuperseded(autoStarts.kept, asks) : NO_KEPT_STARTS;
  const pending: KeptStarts = autoKept.size ? new Map([...autoKept, ...ownStarts]) : ownStarts;
  const missing = [...pending.values()].filter(({ ask }) => !asks.some(row => row.ask_id === ask.ask_id));
  const sorted = [...asks, ...missing.map(({ ask }) => ({ ...ask, state: 'answered' as const }))]
    .filter(ask => !isOneOf(COORDINATOR_LIFECYCLE_KINDS, ask.kind)).sort((a, b) => {
    if ((a.state === 'open') !== (b.state === 'open')) return a.state === 'open' ? -1 : 1;
    /* A notification's ask comes first among the open ones. */
    if (a !== b && (a === revealedAsk || b === revealedAsk)) return a === revealedAsk ? -1 : 1;
    return openingOrder(a, b);
  });
  const representatives = new Map<string, FactoryAsk>();
  for (const ask of sorted) {
    const group = groupOf(ask);
    if (!group) continue;
    const current = representatives.get(group);
    if (!current || foldPriority(ask) < foldPriority(current)) {
      representatives.set(group, ask);
    }
  }

  /* A repeated agent's group shows one ask of the agent's, and any that a
     notification reveals. */
  const folded = (ask: FactoryAsk) => {
    const group = groupOf(ask);
    return Boolean(group && representatives.get(group) !== ask && ask !== revealedAsk);
  };

  /* How many open asks of this ask's agent the list holds, the folded ones
     included. */
  const openAsksOf = (ask: FactoryAsk) => sorted.filter(other => other.state === 'open'
    && other.project_id === ask.project_id && other.session_id === ask.session_id).length;

  function render(ask: FactoryAsk, asRow: boolean) {
    const group = groupOf(ask);
    const representsGroup = Boolean(group && representatives.get(group) === ask);
    // A notification can reveal a queued card without replacing the first answerable card.
    if (folded(ask)) return null;
    const sessionId = ask.session_id;
    /* A card names its agent by the view's name for it, and otherwise by its
       kind, such as Build, from its row, and last by the ask's own agent
       name. A page question names the page's writer by its row first. */
    const row = sessionId ? agentRow?.(sessionId, ask.project_id) : undefined;
    const rowTitle = row ? agentTitle(t, row) : undefined;
    const agent = isPageQuestion(ask) ? rowTitle ?? (ask.agent_name || undefined)
      : (sessionId && agentName?.(sessionId, ask.project_id)) || rowTitle || ask.agent_name || undefined;
    const workItem = ask.work_item_id ? workItemTitle?.(ask.work_item_id, ask.project_id) : undefined;
    const mode = ask.work_item_id ? workItemMode?.(ask.work_item_id, ask.project_id) : undefined;
    const key = askProjectionKey(ask);
    // The answer POST can close an ask while desktop is still preparing the launch. Keep its composer
    // mounted in the originating view so its refusal, edited picks and retry controls survive.
    const answer: AskCardProps['onAnswer'] = async (...args) => {
      if (!('pick' in args[1])) return onAnswer(...args);
      setClicked(current => startSent(current, ask));
      try { return await onAnswer(...args); }
      catch (error) {
        setClicked(current => startFailed(current, ask));
        throw error;
      }
    };
    function outcome(result: LaunchResult) {
      if (retainStarts) setClicked(current => startAnswered(current, ask, result));
      autoStarts?.answered(ask, result);
      onOutcome?.(result);
    }
    /* A closed ask whose Start Auto kept, and no click here sent. */
    const savedGo = autoStarts !== undefined && ask.state !== 'open' && autoKept.has(key) && !ownStarts.has(key);
    /* A queued ask links to the earlier ask that holds it, where this list shows that ask. */
    const earlier = earlierAsk(ask, asks);
    const onShowEarlierAsk = earlier && !folded(earlier) ? () => setShowing(earlier.ask_id) : undefined;
    const failure = pending.get(key);
    const refusal = failure?.refusal;
    /* A kept Start that failed after its ask closed: a card says so under
       itself, and a row shows it as an error with the same note in Details.
       A row's refused check, branch or worktree is no error: the row says
       Start is off, and Details holds the refusal. A held refusal keeps the
       card's composer, which shows its own note, so the card adds no second
       copy, unless the composer never held it (keptNoteNames). */
    const keptFailure = Boolean(refusal || failure?.failed) && ask.state !== 'open';
    const keptError = Boolean(failure?.failed || (refusal && refusalFailsStart(refusal))) && ask.state !== 'open';
    const keptNote = keptFailure ? <>
      {failure?.failed && !asRow && <p role="alert">{t('startBox.answerFailed')}</p>}
      {refusal && keptNoteNames(refusal, savedGo) &&
        <LaunchRefusalNote refusal={refusal} agent={t('writers.' + ask.proposal?.flow_agent, { ns: 'factoryLibrary' })}
          harness={ask.proposal?.harness} projectId={ask.project_id} />}
      {ask.work_item_id && onOpenWorkItem && <button className="factory-ask__link" type="button"
        onClick={() => onOpenWorkItem(ask.work_item_id!)}>{t('handoff.openWorkItem')}</button>}
    </> : null;
    const card = { ask, agent, workItem, workItemMode: mode, onOpenTerminal, onOpenAgent, inAgentView, onShowEarlierAsk, onOpenPage, onStarted, announce, models, modelMeta, terminalBelow,
      agentRow: row, onAnswer: retainStarts ? answer : onAnswer, route: coordinatorRoute(ask, asks), onOutcome: retainStarts ? outcome : onOutcome,
      layout: asRow ? 'row' as const : 'card' as const,
      keptError: asRow && keptError ? { antonRefusal: refusal && isAntonRefusal(refusal) ? refusal : null } : null,
      keptNote: asRow && keptFailure ? keptNote : undefined, onErrorChange: asRow ? (error: boolean) => errorChange(key, error) : undefined };
    // The same parent and key preserve input and focus when a rate spike regroups cards.
    return <div key={JSON.stringify([ask.storeEpoch, key])} ref={ask.ask_id === showing ? show : ask === revealedAsk ? reveal : undefined}
      className={representsGroup ? 'factory-asks__repeated' : savedGo ? 'empty:hidden' : undefined}>
      {representsGroup && sessionId && <div className="factory-asks__repeated-head">
        <div className="factory-asks__repeated-title">
          <h3>{agent ? t('asks.repeated', { agent }) : t('asks.repeatedUnknown')}</h3>
          <p>{t('asks.repeatedWaiting', { count: openAsksOf(ask) })}</p>
        </div>
        <div className="factory-asks__agent-actions">
          {onOpenAgent && <Button size="sm" onClick={() => onOpenAgent(sessionId, ask.project_id)}>{t('asks.openAgent')}</Button>}
          <StopRepeatedAgent sessionId={sessionId} disconnected={ask.disconnected} />
        </div>
      </div>}
      {ask.kind === 'session_close' ? <SessionCloseCard ask={ask} workItem={workItem} workItemMode={mode} announce={announce} layout={asRow ? 'row' : 'card'} agent={row} />
        : savedGo ? <SavedGoCard {...card} note={!asRow && keptFailure ? keptNote : null} onDone={() => autoStarts?.started(ask)} />
          : <FactoryAskCard {...card}
            recovery={recoveries?.find(({ record }) => record.ask_id === ask.ask_id && record.opened_seq === ask.opened_seq)} />}
      {!asRow && !savedGo && keptFailure && keptNote}
      {refusal?.code === 'row_pending' && <KeptStartWatch sessionId={refusal.sessionId} onStarted={() => {
        setClicked(current => startDone(current, ask));
        autoStarts?.started(ask);
      }} />}
    </div>;
  }

  if (!rows) return <div className="flex flex-col gap-2">{sorted.map(ask => render(ask, false))}</div>;
  /* An open ask is a row, and so is a kept Start until its agent starts or
     its failure clears, and a saved go that waits for its Start or Retry.
     A go whose agent started, claimed or used, is done unless its setup then
     failed, so it leaves with any other closed ask for the page's History.
     An open draft PR or Linear ask is a card above the rows, the clicked one
     first (isExternalWriteAsk): the card shows in full the push and the PR
     that Allow once may open (DraftPrLines), or what goes to Linear
     (LinearWritePreview), which a row can't hold, and the agent's call waits
     on it. */
  const isRow = (ask: FactoryAsk) => !isExternalWriteAsk(ask) && (ask.state === 'open' || pending.has(askProjectionKey(ask))
    || Boolean(recoveries?.some(({ record, held }) => record.ask_id === ask.ask_id && record.opened_seq === ask.opened_seq
      && (Boolean(held) || (record.state === 'approved' && !record.session_id)))));
  const newestFirst = (a: FactoryAsk, b: FactoryAsk) => {
    if (a !== b && (a === revealedAsk || b === revealedAsk)) return a === revealedAsk ? -1 : 1;
    return openingOrder(b, a);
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
  const cards = sorted.filter(ask => isExternalWriteAsk(ask) && ask.state === 'open').sort(newestFirst).map(ask => render(ask, false));
  /* A closed plan whose input Cowork didn't type stays a card under the rows,
     outside the count, so the user's words stay in reach: History holds the
     answer, not the words. */
  const untyped = sorted.filter(ask => !isRow(ask) && ask.untypedNote).map(ask => render(ask, false));
  /* One wrapper whether or not a card shows, so the rows keep their parent,
     and with it their typed text and open Details, as a card comes or goes.
     It hides once AskRows draws nothing and no card shows. */
  return <div className="flex flex-col gap-2 empty:hidden">
    {cards}
    <AskRows count={listed.length}>{listed}</AskRows>
    {untyped}
  </div>;
}
