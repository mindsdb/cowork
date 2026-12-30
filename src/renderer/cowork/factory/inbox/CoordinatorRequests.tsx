/*
 * The coordinators' requests in the Inbox's list: each open ask that no work
 * item owns (isCoordinatorRequest) is a row of the Needs you group, under
 * its work items, and a Replace the user accepted is a row of In progress
 * while it needs nothing of them (requestStanding). Each is drawn as a work
 * item's row is: the state dot, "Coordinator
 * · project" where a work item has its title, what it asks and why on the
 * line under it, its buttons at the row's end and the time it has waited.
 * The Inbox's count reads the same rule, so each request it counts has one
 * row here, and an ask whose agent works on a work item is in that item's row
 * alone.
 *
 * A permission's row draws its ask through FactoryAskCards' rows, as on an
 * agent's page, with Deny, Allow once, Open Terminal and Details, and a
 * prompt only its terminal answers says so and offers no Allow. Each
 * permission has a FactoryAskCards of its own, so no list sorts one row above
 * another: an answer that fails moves nothing. An agent that asks repeatedly
 * isn't folded here, since the fold would hide asks the count holds. A
 * Replace or a Restart is a CoordinatorLifecycleRow. Each other request, such
 * as a question, a plan, a page question, a change card or a request to end,
 * says what it asks, and its row's name opens the coordinator's Chat, where
 * its card answers it.
 *
 * While the pointer or keyboard focus is in the list, the rows hold as the
 * work item rows do: their requests and their order come from the held
 * snapshot (`listSnapshot`), so a request that arrives waits for the hold to
 * end, and one that leaves keeps its place. A held request that closed or
 * changed since keeps its place with its buttons off, and so does each
 * request of a restored store's snapshot the hold took in place of its own
 * (`listRestored`), so no button acts on a request the user didn't read.
 */
import type { ReactNode } from 'react';
import { COORDINATOR_LIFECYCLE_KINDS, isOneOf } from '../../../../shared/factory-contract';
import { currentLocale, useTranslation } from '../../../lib/i18n';
import { Tooltip } from '../../components/ui/Tooltip';
import { openFactoryAgentPage, openFactoryAgentTerminal } from '../agent/agentPage';
import { askAgentRow, askCardHeading } from '../asks/askHeading';
import { AskRow, AskRowIcon } from '../asks/AskRow';
import { FactoryAskCards } from '../asks/FactoryAskCards';
import { askIdentity } from '../asks/focusAsk';
import { askProjectionKey, askWaitingSince, coordinatorAskTarget, isPageQuestion, shownKind, type FactoryAsk } from '../asks/types';
import { CoordinatorLifecycleRow } from '../coordinator/CoordinatorLifecycleRow';
import type { OpenLibraryTab } from '../library/LibraryPage';
import { PartTime, StateDot } from '../parts';
import type { AnswerAsk } from '../start/ProposalStart';
import { dateTitle, duration } from './inboxLabels';
import { compareAsks, requestRevision, requestStanding, type InboxSnapshot, type RequestStanding } from './inboxModel';
import type { FactoryInbox } from './useFactoryInbox';
import { useNow } from './useNow';
import { showsProjectQuestions } from './workItemFilters';

/** One request as its row draws it. */
export interface ListedRequest {
  /* The latest projection while the request stands as the list read it,
     else the one to draw with its answers off. */
  ask: FactoryAsk;
  /* False once the request closed or changed since the list began to hold,
     or when the hold took a restored store's snapshot: the row keeps its
     place with its buttons off. */
  current: boolean;
  /* The group its row sits in (requestStanding). */
  standing: RequestStanding;
}

/** The request rows, which WorkItemsList draws under each group's work items. */
export interface RequestRows {
  /* The requests the filter chips show, oldest first. */
  shown: readonly ListedRequest[];
  /* Every request the list holds, before the chips, for the tabs' counts. */
  total: number;
  /* The requests a group holds, before the chips, for its count. */
  totalIn: (standing: RequestStanding) => number;
  /* The id J and K move to the row by (data-list-stop). */
  stop: (request: ListedRequest) => string;
  /* The row, with a checkbox's room in its lead while the list selects. */
  row: (request: ListedRequest, selecting: boolean) => ReactNode;
}

/* The projection drawn with its answers off: answerableNow, the card's one
   gate for its answers, reads `submitting` as an answer on its way, so Deny
   and Allow once stay off while the row keeps its words and its place. */
function answersOff(ask: FactoryAsk, epoch: number): FactoryAsk {
  return { ...ask, storeEpoch: ask.storeEpoch ?? epoch, submitting: true };
}

/**
 * The coordinator requests of `listed`, the snapshot the list shows, oldest
 * first. Each is drawn from `asks`, the window's projections, while its
 * request stands. When `listed` is a held snapshot, a request whose
 * projection closed, or whose fields that decide its row differ from the
 * held ones, or that `latest` no longer reads as a coordinator's request,
 * keeps its place with its answers off, and a closed Replace or Restart
 * draws the window's last copy of it; with `restored`, the held snapshot
 * is a restored store's, which the user never read, and every request's
 * answers are off.
 */
export function coordinatorRequests(listed: InboxSnapshot | null, latest: InboxSnapshot | null,
  asks: readonly FactoryAsk[], restored = false): ListedRequest[] {
  if (!listed) return [];
  const held = listed !== latest;
  return listed.open_asks.flatMap(row => {
    const standing = requestStanding(row, listed.sessions);
    return standing ? [{ row, standing }] : [];
  }).sort((a, b) => compareAsks(a.row, b.row)).map(({ row: ask, standing }) => {
    const key = askProjectionKey(ask);
    const live = asks.find(row => row.state === 'open' && row.ask_id === ask.ask_id && askProjectionKey(row) === key
      && row.storeEpoch === listed.epoch);
    const current = Boolean(live) && !restored
      && (!held || (requestRevision(live!) === requestRevision(ask) && requestStanding(live!, latest?.sessions ?? []) === standing));
    /* A Replace or a Restart that closed while the list holds draws the
       window's last copy of it, whose line says how the user's answer went on:
       the held copy predates that answer and would offer Replace again. Any
       other closed request keeps the held copy, whose buttons keep their place. */
    const newest = live ?? (isOneOf(COORDINATOR_LIFECYCLE_KINDS, ask.kind)
      ? asks.find(row => row.ask_id === ask.ask_id && askProjectionKey(row) === key && row.storeEpoch === listed.epoch)
      : undefined);
    return { ask: current ? live! : answersOff(newest ?? ask, listed.epoch), current, standing };
  });
}

/* The row's id among the list's J and K stops: one per opening of an ask. */
function requestStop({ ask }: ListedRequest): string {
  return 'request:' + JSON.stringify([ask.project_id, ask.ask_id, askProjectionKey(ask)]);
}

interface RowContext {
  answer: AnswerAsk;
  projectName: (id: string) => string | undefined;
  onOpenPage?: OpenLibraryTab;
  onOpenChat: (ask: FactoryAsk) => void;
  /* The listed snapshot's agents, which name an ask's agent. */
  sessions: InboxSnapshot['sessions'];
  epoch: number | undefined;
  /* Moves when the list's snapshot moves, so a Restart row reads its coordinator again. */
  readKey: string;
}

/** The request rows of the list's snapshot, on the Open and All tabs. A Project chip shows only its projects' rows, and the Rules chip none. */
export function coordinatorRequestRows({ inbox, answer, projectName = () => undefined, onOpenPage }: {
  inbox: FactoryInbox;
  answer: AnswerAsk;
  projectName?: (id: string) => string | undefined;
  onOpenPage?: OpenLibraryTab;
}): RequestRows {
  const listed = inbox.listSnapshot;
  const all = coordinatorRequests(listed, inbox.load.snapshot, inbox.asks, inbox.listRestored);
  const context: RowContext = {
    answer, projectName, onOpenPage, sessions: listed?.sessions ?? [], epoch: listed?.epoch,
    onOpenChat: ask => inbox.showNotification(coordinatorAskTarget(ask, listed?.epoch)),
    readKey: JSON.stringify([listed?.epoch, listed?.as_of_seq]),
  };
  return {
    shown: all.filter(({ ask }) => showsProjectQuestions(inbox.chips, ask.project_id)),
    total: all.length,
    totalIn: standing => all.filter(request => request.standing === standing).length,
    stop: requestStop,
    row: (request, selecting) => <CoordinatorRequestRow key={requestStop(request)} request={request} selecting={selecting} {...context} />,
  };
}

/* The kinds whose row has buttons of their own: the others say what they ask, and the row's name opens the Chat. */
function drawnAs(ask: FactoryAsk): 'permission' | 'lifecycle' | 'line' {
  if (ask.kind === 'permission') return 'permission';
  return isOneOf(COORDINATOR_LIFECYCLE_KINDS, ask.kind) ? 'lifecycle' : 'line';
}

function CoordinatorRequestRow({ request, selecting, answer, projectName, onOpenPage, onOpenChat, sessions, epoch, readKey }:
  RowContext & { request: ListedRequest; selecting: boolean }) {
  const { t } = useTranslation('factoryInbox');
  const now = useNow();
  const { ask, current } = request;
  const coordinator = t('agents.coordinator');
  /* "Coordinator · factory-sample", where a work item's row has its title, as its notification names it. */
  const name = t('notifications.banner.coordinator', { ns: 'factory', project: projectName(ask.project_id) ?? ask.project_id });
  const agentRow = (sessionId: string) => {
    const agent = sessions.find(candidate => candidate.session_id === sessionId);
    return agent && askAgentRow(agent, undefined);
  };
  const openChat = () => onOpenChat(ask);
  const drawn = drawnAs(ask);
  let body: ReactNode;
  if (drawn === 'permission') {
    body = <FactoryAskCards key={JSON.stringify([epoch, askProjectionKey(ask)])} layout="rows" foldRepeated={false} asks={[ask]} onAnswer={answer}
      agentRow={agentRow} onOpenAgent={openFactoryAgentPage} onOpenTerminal={openFactoryAgentTerminal} onOpenPage={onOpenPage} />;
  } else if (drawn === 'lifecycle') {
    /* The coordinator's harness, which the ask names too while the snapshot lists no session for it. */
    const harness = sessions.find(row => row.session_id === ask.session_id)?.harness ?? ask.harness;
    body = <CoordinatorLifecycleRow ask={ask} current={current} readKey={readKey} agentName={coordinator}
      harness={harness === 'claude_code' || harness === 'codex_tab' ? harness : null} onOpenPage={onOpenPage} />;
  } else {
    const heading = askCardHeading(ask, ask.session_id ? agentRow(ask.session_id) : undefined, (key, options) => t(key, { ns: 'factory', ...options }));
    body = <AskRow tone="ask" icon={<AskRowIcon kind={shownKind(ask)} tone="ask" pageQuestion={isPageQuestion(ask)} />}
      kind={t('asks.kinds.' + ask.kind, { ns: 'factory' })} text={heading} title={typeof heading === 'string' ? heading : ask.summary}
      data={{ ...askIdentity(ask), 'data-factory-ask-kind': ask.kind }} />;
  }
  /* tabindex -1 lets the browser focus the row on a click off its buttons, which puts J and K's place on it, as on a work item's row. */
  return <div role="listitem" className="factory-row factory-work-row factory-request-row" data-list-stop={requestStop(request)}
    data-request-kind={drawn} tabIndex={-1}>
    <span className="factory-request-row__lead" aria-hidden="true">
      {selecting && <span className="factory-request-row__check" />}<span className="factory-request-row__priority" />
    </span>
    <StateDot state={request.standing === 'needs_you' ? 'needs_you' : 'working'} />
    {/* The name opens the coordinator's Chat, as a work item's title opens
        its page. Its hover hint is the app's own, which opens beside it. */}
    <Tooltip content={name} side="top" align="start">
      <button type="button" className="factory-work-title factory-request-row__name" onClick={openChat}>{name}</button>
    </Tooltip>
    <div className="factory-request-row__ask">{body}</div>
    {/* The full date and time in the app's hint too, over the time's end. */}
    <Tooltip content={dateTitle(askWaitingSince(ask), currentLocale())} side="top" align="end">
      <span className="factory-row__time factory-request-row__time">
        <PartTime kind="waiting" value={duration(t, askWaitingSince(ask), now)} />
      </span>
    </Tooltip>
  </div>;
}
