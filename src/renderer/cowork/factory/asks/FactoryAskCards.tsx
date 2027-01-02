import { useCallback, useContext, useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type FocusEvent, type ReactElement, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { COORDINATOR_LIFECYCLE_KINDS, isOneOf, type WorkItemMode } from '../../../../shared/factory-contract';
import { isAntonRefusal, isHeldRefusal, type LaunchResult } from '../../../../shared/factory-launch';
import { waitsInQueue } from '../../../../shared/factory-queued-start';
import { LaunchRefusalNote, refusalFailsStart } from '../launch/LaunchChecks';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { SessionCloseCard } from '../agents/SessionCloseCard';
import type { AskAgentRow } from './askHeading';
import { BLOCKING_ASK_KINDS } from '../inbox/inboxModel';
import { StopNowResult, useStopRequests } from '../useStopNow';
import { agentTitle } from '../agents/agentsLabels';
import { readFirstStart, readLaunchOpening, type LaunchOpening } from '../start/firstStart';
import { usePendingAgent } from '../start/HostedStartComposer';
import { refusesGo } from '../start/startRecord';
import { useOpening } from '../start/useFirstStart';
import { AskCardCompact } from './askCardCompact';
import { cardOpeningKey, drawnOpenings, followCardOpenings, NO_CARD_OPENINGS } from './cardOpenings';
import { AskCardsInFull } from './askCardsInFull';
import { FactoryAskCard, type AskCardProps } from './FactoryAskCard';
import { AskRows } from './AskRow';
import { NO_KEPT_STARTS, startAnswered, startDone, startFailed, startSent, withoutSuperseded, type KeptStarts } from './keptStarts';
import { askProjectionKey, coordinatorRoute, hasOpeningSequence, isExternalWriteAsk, isPageQuestion, type FactoryAsk } from './types';
import type { AutoStarts } from './useAutoAnswers';
import { useStopHereFailureRows } from './SignOffControls';
import { isStageAnswer, StageAnswerContext } from './stageAnswer';
import { inStageLine, StageLineContext } from './stageLine';
import { answeredOnStage, StageStartContext } from './stageStart';
import type { StopHereFailureScope } from './stopHereFailures';
import { useReplacedAskNotes, type ReplacedAskNote } from './ReplacedAskNote';

export interface FactoryAskCardsProps extends Pick<AskCardProps, 'onAnswer' | 'onOpenTerminal' | 'onStarted' | 'onOutcome' | 'announce' | 'models' | 'modelMeta' | 'onOpenPage' | 'inAgentView' | 'terminalBelow'> {
  asks: FactoryAsk[];
  /** More asks that hold the hand-offs a coordinator's proposal in `asks`
   * starts through (coordinatorRoute). They draw no card here. A list whose
   * `asks` hold the hand-offs too, as the Inbox's does, names none. */
  handoffs?: readonly FactoryAsk[];
  retainStarts?: boolean;
  /** An open sign-off comes before the other open asks. */
  signOffFirst?: boolean;
  /** The draft cards' place inside the visible hosted Chat. A Plan whose
   * flow includes Create the ticket submits its ticket draft as its summary. */
  transcript?: { end: HTMLElement | null; ticketStep: boolean };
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
   * ask's line ends with whether Auto answers it or it needs you. */
  workItemMode?: (workItemId: string, projectId: string) => WorkItemMode | undefined;
  onOpenAgent?: (sessionId: string, projectId: string) => void;
  /** `rows`: each open ask, and each kept Start that failed, as one row
   * under "N need you", errors first and then asks, newest first, but
   * for an ask held behind an earlier one (queue_blocked_by), which follows
   * that ask's row, the oldest of the asks it holds first. A closed ask
   * leaves the list, since the page's History holds it. The agent page and
   * the work item page show asks so. Under a stage line (StageLine), the
   * sign-off it waits on draws its buttons at the line's end in place of its
   * row. */
  layout?: 'cards' | 'rows';
  /** Rows the caller adds to the list, each keyed: its errors come first,
   * and the rest come after the asks. A row that turns into an error moves
   * up within the one list, so it keeps its state. */
  extraRows?: readonly ExtraAskRow[];
  /** Whether an agent that asks repeatedly shows one of its asks under its
   * heading, with Open the agent and Stop. The Inbox's coordinator rows
   * turn it off, so each ask its count holds keeps a row of its own. */
  foldRepeated?: boolean;
  /** The work item or the agent whose Stop here failures the list shows,
   * first (useStopHereFailureRows): a work item's page names its work item,
   * and an agent's page its agent. A list that names neither shows none. */
  stopHereFailures?: StopHereFailureScope;
  /** Whether an ask stood in this list, so an answer of the user's that found
   * it closed shows its note here (useReplacedAskNotes). A list that says
   * nothing shows none. */
  stood?: (ask: FactoryAsk) => boolean;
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
   behind another or whose own Start waits by itself. */
function foldPriority(ask: FactoryAsk) {
  if (ask.queue_blocked || waitsInQueue(ask)) return 2;
  return BLOCKING_ASK_KINDS.has(ask.kind) ? 0 : 1;
}

/* Oldest first: by opened time, and then by the sidecar's opening sequence. */
function openingOrder(a: FactoryAsk, b: FactoryAsk) {
  if (a.opened_at === b.opened_at && hasOpeningSequence(a.opened_seq) && hasOpeningSequence(b.opened_seq)) return a.opened_seq - b.opened_seq;
  return Date.parse(a.opened_at) - Date.parse(b.opened_at);
}

/* The earlier ask that holds an open ask's answers, by the id the sidecar
   names (queue_blocked_by), so the link and the row's place name the ask
   AskBroker._require_oldest in cowork-server's cowork/factory/ask_broker.py
   refuses an answer behind. Undefined when `asks` doesn't hold it open. */
function earlierAsk(ask: FactoryAsk, asks: readonly FactoryAsk[]): FactoryAsk | undefined {
  const holder = ask.state === 'open' ? ask.queue_blocked_by : null;
  if (!holder) return undefined;
  return asks.find(other => other !== ask && other.ask_id === holder && other.state === 'open' && other.project_id === ask.project_id);
}

/* `rows` in their order, with each held row moved to right after the row
   that holds it (earlierAsk), where `rows` holds that row. `pinned`, the
   notification's ask, keeps its place. The rows held behind one ask follow
   it oldest first (openingOrder), the order their answers go in, whatever
   the order of `rows`. */
function heldAfterHolders(rows: readonly FactoryAsk[], pinned: FactoryAsk | undefined): FactoryAsk[] {
  const behind = new Map<FactoryAsk, FactoryAsk[]>();
  const held = new Set<FactoryAsk>();
  for (const ask of rows) {
    const holder = ask === pinned ? undefined : earlierAsk(ask, rows);
    if (!holder) continue;
    behind.set(holder, [...behind.get(holder) ?? [], ask]);
    held.add(ask);
  }
  const ordered = new Set<FactoryAsk>();
  const place = (ask: FactoryAsk) => {
    if (ordered.has(ask)) return;
    ordered.add(ask);
    for (const next of (behind.get(ask) ?? []).sort(openingOrder)) place(next);
  };
  for (const ask of rows) if (!held.has(ask)) place(ask);
  /* Rows whose holders hold each other in a loop, which the sidecar never
     names, follow the rest rather than drop out. */
  for (const ask of rows) place(ask);
  return [...ordered];
}

function StopRepeatedAgent({ sessionId, disconnected }: { sessionId: string; disconnected?: boolean }) {
  const { t } = useTranslation('factory');
  const { state, verb, stop } = useStopRequests(sessionId);
  /* The ask stays open for an answer, so a second press never interrupts the
     Stop that waits for it. */
  return <>
    <Button size="sm" disabled={disconnected || state === 'sending'} onClick={() => { void stop({ interruptPending: false }); }}>{t('stop.actions.stop_now')}</Button>
    <StopNowResult state={state} verb={verb} className="factory-asks__stop-result" />
  </>;
}

/* The card of a Start that Auto sent and whose launch started no agent. No
   click on this card made its go, so the card reads the go the sidecar saved,
   as a work item's page does for a saved Start (WorkItemStartAsks), and shows
   the picks and the line that go recorded, with its Start or its Retry.
   `note` is the kept Start's note, under the card or in a row's Details, and
   `unread` the one of a go that didn't read, whose card shows no composer
   that could name the refusal. The kept Start leaves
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

function SavedGoCard({ note, unread, onDone, ...card }: AskCardProps & { note: ReactNode; unread: ReactNode; onDone: () => void }) {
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
  const under = saved ? note : unread;
  const inRow = card.layout === 'row';
  if (!saved && !read.failed) return null;
  return <>
    <FactoryAskCard {...card} keptNote={inRow ? under : undefined}
      recovery={saved ? { record, held: read.held, refresh: () => setRevision(value => value + 1) } : undefined} />
    {!inRow && under}
  </>;
}

/* Keep the same live card while its draft moves between Chat and the strip,
   so an in-flight answer, its error and the user's edits move with it. */
function hostedDraftSlot() {
  let slot: HTMLDivElement | null = null;
  let content: HTMLDivElement | null = null;
  function attach() {
    if (slot && content && content.parentNode !== slot) slot.appendChild(content);
  }
  return {
    ref(node: HTMLDivElement | null) { slot = node; attach(); },
    mount(node: HTMLDivElement) { content = node; attach(); },
  };
}

function HostedDraft({ mount, reveal, children }: {
  mount: (content: HTMLDivElement) => void; reveal?: (node: HTMLDivElement) => void; children: ReactNode;
}) {
  const [content] = useState(() => document.createElement('div'));
  useLayoutEffect(() => { mount(content); }, [mount, content]);
  useLayoutEffect(() => { if (content.isConnected) reveal?.(content); }, [reveal, content]);
  return createPortal(children, content);
}

/* The stage row's asked card, in the place the row names (StageAnswer): the
   Answer popover or the Chat tab's end. One node moves between them, so a
   typed answer, an answer in flight and its error move with the card. There
   it draws in full, in the stage's compact look, and Escape closes the
   popover rather than folding the card. */
function StageCard({ ask, slot, children }: { ask: FactoryAsk; slot: HTMLElement | null; children: ReactNode }) {
  /* A column, so a note stands 10px over the card it points to. */
  const [content] = useState(() => Object.assign(document.createElement('div'), { className: 'flex flex-col gap-2.5' }));
  useLayoutEffect(() => {
    if (!slot) return undefined;
    slot.appendChild(content);
    return () => { if (content.parentNode === slot) slot.removeChild(content); };
  }, [slot, content]);
  return createPortal(<AskCardsInFull.Provider value={ask}>
    <AskCardCompact.Provider value>{children}</AskCardCompact.Provider>
  </AskCardsInFull.Provider>, content);
}

const NO_HANDOFFS: readonly FactoryAsk[] = [];

/* A sign-off's card leaves as its click signs off, with the focus of the
   button it was, and the next agent's card comes in its place, in one update
   or two. That card then takes the focus, unless the person moved it. On the
   work item page, the stage row keeps it (useKeptFocus). */
function useNextAgentFocus(asks: readonly FactoryAsk[]) {
  const list = useRef<HTMLDivElement>(null);
  const held = useRef<{ readonly by: Element; readonly signOff: FactoryAsk } | null>(null);
  useLayoutEffect(() => {
    if (!held.current || held.current.by.isConnected) return;
    const { signOff } = held.current;
    if (document.activeElement && document.activeElement !== document.body) {
      held.current = null;
      return;
    }
    const next = asks.find(ask => ask.state === 'open' && ask.handoff?.kind === 'next' && ask.project_id === signOff.project_id
      && ask.work_item_id === signOff.work_item_id && ask.session_id === signOff.session_id);
    const card = next && list.current?.querySelector<HTMLElement>(`[data-factory-ask="${CSS.escape(next.ask_id)}"]`);
    if (!card) return;
    held.current = null;
    card.focus({ preventScroll: true });
  });
  return {
    ref: list,
    onFocus: (event: FocusEvent) => {
      const id = event.target.closest('[data-factory-ask]')?.getAttribute('data-factory-ask');
      const signOff = asks.find(ask => ask.ask_id === id && ask.kind === 'sign_off');
      held.current = signOff ? { by: event.target, signOff } : null;
    },
    /* A button that turns off as it is clicked can blur to nothing. */
    onBlur: (event: FocusEvent) => { if (event.relatedTarget) held.current = null; },
  };
}

/** The Inbox, work-item page, and agent tab render the same Ask projection. */
export function FactoryAskCards({ asks: given, handoffs = NO_HANDOFFS, revealedAsk, agentName, agentRow, workItemTitle, workItemMode, onAnswer, onOpenAgent, inAgentView, onOpenTerminal, onOpenPage, onStarted, onOutcome, announce, models, modelMeta, recoveries, retainStarts, signOffFirst, autoStarts, onOpenWorkItem, terminalBelow,
  layout = 'cards', extraRows = [], foldRepeated = true, stopHereFailures, stood, transcript }: FactoryAskCardsProps) {
  const { t } = useTranslation('factory');
  const rows = layout === 'rows';
  /* Names this list to the start a sign-off's click here asks for, so the
     card that start leads to opens here alone (useRepositoryQuestion). */
  const list = useId();
  /* A next agent's card is one card through each change of the work item's
     repositories (cardOpenings.ts). It follows the asks during render, React's
     pattern for state that follows a prop. */
  const [openings, setOpenings] = useState(NO_CARD_OPENINGS);
  const drawn = followCardOpenings(openings, [...given, ...handoffs]);
  if (drawn !== openings) setOpenings(drawn);
  const asks = drawnOpenings(drawn, given);
  const routes = [...asks, ...drawnOpenings(drawn, handoffs)];
  const nextAgentFocus = useNextAgentFocus(asks);
  /* The sign-off whose buttons end the work item page's stage line. It
     draws there alone, outside any repeated agent's group. */
  const stageLine = useContext(StageLineContext);
  const onLine = (ask: FactoryAsk) => rows && inStageLine(stageLine, ask);
  const hostedDraft = (ask: FactoryAsk) => rows && transcript !== undefined && ask.state === 'open' && !ask.secret && (
    (ask.kind === 'reaches_people' && (ask.linear_write?.kind === 'ticket' || ask.linear_write?.kind === 'sub_issues'))
    || (transcript.ticketStep && ask.kind === 'sign_off' && ask.handoff?.kind === 'sign_off'
      && ask.handoff.flow_agent === 'start_work' && Boolean(ask.summary.trim()))
  );
  const inChat = (ask: FactoryAsk) => Boolean(transcript?.end) && hostedDraft(ask);
  /* The start the work item page's stage row shows. A row it answers waits
     hidden, with its composer, until the start ends. */
  const stageStart = useContext(StageStartContext);
  const underWay = (ask: FactoryAsk) => rows && !onLine(ask) && !inChat(ask) && answeredOnStage(stageStart, ask);
  const groupOf = (ask: FactoryAsk) => {
    if (!foldRepeated || onLine(ask) || inChat(ask)) return null;
    /* The Sign-off chip points to its own row even while other asks fold
       under their repeated heading above Terminal. */
    if (terminalBelow && ask.kind === 'sign_off') return null;
    return repeatedGroup(ask);
  };
  /* The ask the work item page's stage row names, which draws in the
     popover or the Chat tab, and with it its repeated agent's group. A
     proposed Linear write or draft PR in that group stays a full card under
     the row, so its whole proposal shows wherever it can be approved. */
  const stageAnswer = useContext(StageAnswerContext);
  const asked = rows ? asks.find(ask => isStageAnswer(stageAnswer, ask)) : undefined;
  const askedGroup = asked ? groupOf(asked) : null;
  const inStage = (ask: FactoryAsk) => ask === asked
    || (askedGroup !== null && groupOf(ask) === askedGroup && !isExternalWriteAsk(ask));
  /* A Stop here whose work item didn't close shows its error row here,
     since its answer closes the sign-off's card. */
  const stopHereRows = useStopHereFailureRows(stopHereFailures, asks);
  /* The note of an ask that closed before the user's answer arrived goes over
     that ask while the list still holds it, and then over the one that took
     its place: in the stage's card, or over this list. */
  const replaced = useReplacedAskNotes(stood, asks);
  const noteInStage = ({ ask, replacement }: ReplacedAskNote) => asked !== undefined && (replacement === asked || ask.ask_id === asked.ask_id);
  const stageNotes = replaced.filter(noteInStage).map(({ note }) => note);
  const notes = replaced.filter(note => !noteInStage(note)).map(({ note }) => note);
  /* The rows that show an error, by their card's key. */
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
    if (signOffFirst && (a.kind === 'sign_off') !== (b.kind === 'sign_off')) return a.kind === 'sign_off' ? -1 : 1;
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
     notification reveals. The stage row's asked ask also shows when its
     group's shown ask is a write, which stays a card under the row. */
  const askedBesideWrite = (ask: FactoryAsk) => ask === asked && askedGroup !== null
    && isExternalWriteAsk(representatives.get(askedGroup) ?? ask);
  const folded = (ask: FactoryAsk) => {
    const group = groupOf(ask);
    return Boolean(group && representatives.get(group) !== ask && ask !== revealedAsk && !askedBesideWrite(ask));
  };

  /* How many open asks of this ask's agent the list holds, the folded ones
     included. */
  const openAsksOf = (ask: FactoryAsk) => sorted.filter(other => other.state === 'open'
    && other.project_id === ask.project_id && other.session_id === ask.session_id).length;

  const notifyFor = (ask: FactoryAsk) => ask.ask_id === showing ? show : ask === revealedAsk ? reveal : undefined;
  function render(ask: FactoryAsk, rowLayout: boolean, inLine = false) {
    const group = groupOf(ask);
    const representsGroup = Boolean(group && representatives.get(group) === ask);
    const asRow = rowLayout;
    // A notification can reveal a queued card without replacing the first answerable card.
    const movableDraft = hostedDraft(ask);
    const hidden = folded(ask);
    if (hidden && !movableDraft) return null;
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
    const cardName = cardOpeningKey(drawn, ask);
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
    /* The paths the agent's other open asks name, which a permission row's
       line tells its own path apart from. */
    const otherPaths = asRow && ask.kind === 'permission' && sessionId ? asks.filter(other => other.ask_id !== ask.ask_id
      && other.state === 'open' && other.project_id === ask.project_id && other.session_id === sessionId).flatMap(other => other.grant?.paths ?? []) : undefined;
    const failure = pending.get(key);
    const refusal = failure?.refusal;
    /* A kept Start that failed after its ask closed: a card says so under
       itself, and a row shows it as an error with the same note in Details.
       A row's refused check, branch or worktree is no error: the row says
       Start is off, and Details holds the refusal. A held refusal keeps the
       card's composer, which shows its own note, so the card adds no second
       copy. A saved go's composer names what refused that go too, from the
       ask's start record. */
    const keptFailure = Boolean(refusal || failure?.failed) && ask.state !== 'open';
    const keptError = Boolean(failure?.failed || (refusal && refusalFailsStart(refusal))) && ask.state !== 'open';
    const heldByCard = refusal !== undefined && isHeldRefusal(refusal);
    const goRefused = refusal !== undefined && refusesGo(refusal);
    const keptNote = (names: boolean) => (keptFailure ? <>
      {failure?.failed && !asRow && <p role="alert">{t('startBox.answerFailed')}</p>}
      {refusal && names &&
        <LaunchRefusalNote refusal={refusal} agent={t('writers.' + ask.proposal?.flow_agent, { ns: 'factoryLibrary' })}
          harness={ask.proposal?.harness} projectId={ask.project_id} />}
      {ask.work_item_id && onOpenWorkItem && <Button variant="link"
        onClick={() => onOpenWorkItem(ask.work_item_id!)}>{t('handoff.openWorkItem')}</Button>}
    </> : null);
    const card = { ask, agent, workItem, workItemMode: mode, onOpenTerminal, onOpenAgent, inAgentView, onShowEarlierAsk, otherPaths, onOpenPage, onStarted, announce, models, modelMeta, terminalBelow,
      agentRow: row, onAnswer: retainStarts ? answer : onAnswer, route: coordinatorRoute(ask, routes), list, onOutcome: retainStarts ? outcome : onOutcome,
      layout: inLine ? 'line' as const : asRow ? 'row' as const : inChat(ask) ? 'chat' as const : 'card' as const,
      keptError: asRow && keptError ? { antonRefusal: refusal && isAntonRefusal(refusal) ? refusal : null } : null,
      keptNote: asRow ? keptNote(!heldByCard) : undefined, onErrorChange: (asRow && !inLine) || movableDraft ? (error: boolean) => errorChange(cardName, error) : undefined };
    const cardKey = JSON.stringify([ask.storeEpoch, cardName]);
    // The same parent and key preserve input and focus when a rate spike regroups cards.
    return <div key={cardKey} ref={movableDraft ? undefined : notifyFor(ask)} hidden={underWay(ask)}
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
        : savedGo ? <SavedGoCard {...card} note={keptNote(!heldByCard && !goRefused)} unread={keptNote(!heldByCard || goRefused)} onDone={() => autoStarts?.started(ask)} />
          : <FactoryAskCard {...card}
            recovery={recoveries?.find(({ record }) => record.ask_id === ask.ask_id && record.opened_seq === ask.opened_seq)} />}
      {!asRow && !savedGo && keptNote(!heldByCard)}
      {refusal?.code === 'row_pending' && <KeptStartWatch sessionId={refusal.sessionId} onStarted={() => {
        setClicked(current => startDone(current, ask));
        autoStarts?.started(ask);
      }} />}
    </div>;
  }

  /* A Stop here's error row shows above the cards too. In full, an answered
     ask leaves, as it leaves the rows it stands for. */
  if (!rows) {
    return <div className="flex flex-col gap-2 empty:hidden" {...nextAgentFocus}>
      {stopHereRows.length > 0 && <AskRows count={stopHereRows.length}>{stopHereRows}</AskRows>}
      {notes}
      {sorted.map(ask => render(ask, false))}
    </div>;
  }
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
  /* Each hosted opening has one persistent owner, including while a repeated
     group folds it away. Only its slot moves into the transcript or strip.
     Ref callbacks connect the actual nodes at commit in either mount order. */
  const drafts = new Map(sorted.filter(hostedDraft).map(ask => {
    const key = JSON.stringify([ask.storeEpoch, cardOpeningKey(drawn, ask)]);
    const slot = hostedDraftSlot();
    const inline = onLine(ask);
    const view = render(ask, inline || (!inChat(ask) && isRow(ask)), inline);
    return [ask, {
      slot: folded(ask) ? null : <div key={key} ref={slot.ref} />,
      owner: <HostedDraft key={key} mount={slot.mount} reveal={notifyFor(ask)}>{view}</HostedDraft>,
    }] as const;
  }));
  function place(ask: FactoryAsk, rowLayout: boolean, inLine = false) {
    const draft = drafts.get(ask);
    return draft ? draft.slot : render(ask, rowLayout, inLine);
  }
  const newestFirst = (a: FactoryAsk, b: FactoryAsk) => {
    if (a !== b && (a === revealedAsk || b === revealedAsk)) return a === revealedAsk ? -1 : 1;
    return openingOrder(b, a);
  };
  const failed = (ask: FactoryAsk) => {
    const key = askProjectionKey(ask);
    const kept = pending.get(key);
    return errors.has(cardOpeningKey(drawn, ask)) || Boolean(ask.state !== 'open' && (kept?.failed || (kept?.refusal && refusalFailsStart(kept.refusal))));
  };
  /* Errors first, then the rest, each newest first, but for a held row,
     which follows the row that holds it. The rows one ask holds follow it
     oldest first, so the ask to answer next always sits right above. A Start
     that waits by itself for its folder needs nobody, so it comes last. */
  const listedRows = sorted.filter(ask => isRow(ask) && !onLine(ask) && !inChat(ask) && !inStage(ask)).sort(newestFirst);
  const rowAsks = [...heldAfterHolders(listedRows.filter(failed), revealedAsk),
    ...heldAfterHolders(listedRows.filter(ask => !failed(ask) && !waitsInQueue(ask)), revealedAsk),
    ...listedRows.filter(ask => !failed(ask) && waitsInQueue(ask))];
  const shown = rowAsks.map(ask => place(ask, true)).filter(Boolean);
  const inReach = rowAsks.filter(ask => !underWay(ask) && !folded(ask));
  const queued = inReach.filter(waitsInQueue).length;
  const waiting = inReach.length - queued;
  /* One array, so a caller's row that becomes an error moves without
     remounting. */
  const listed = [...stopHereRows, ...extraRows.filter(extra => extra.error).map(extra => extra.row), ...shown,
    ...extraRows.filter(extra => !extra.error).map(extra => extra.row)];
  const cards = sorted.filter(ask => isExternalWriteAsk(ask) && ask.state === 'open' && !inChat(ask) && !inStage(ask)).sort(newestFirst).map(ask => place(ask, false));
  /* A closed plan whose input Cowork didn't type stays a card under the rows,
     outside the count, so the user's words stay in reach: History holds the
     answer, not the words. */
  const untyped = sorted.filter(ask => !drafts.has(ask) && !isRow(ask) && ask.untypedNote).map(ask => render(ask, false));
  /* The stage line's sign-off, at the line's end once the line draws it,
     outside the count. */
  const lineAsk = stageLine?.end ? sorted.find(onLine) : undefined;
  const line = lineAsk && stageLine?.end ? createPortal(place(lineAsk, true, true), stageLine.end) : null;
  const chat = transcript?.end && createPortal(sorted.filter(inChat).sort(newestFirst).map(ask => place(ask, false)), transcript.end);
  /* The asked ask's card, or its repeated group's row, where the stage row
     puts it. A proposed write keeps its full card, with its whole preview. */
  const stageItem = asked && sorted.find(ask => inStage(ask) && !folded(ask));
  const groupRow = Boolean(stageItem && askedGroup !== null && representatives.get(askedGroup) === stageItem && !isExternalWriteAsk(stageItem));
  const stage = stageAnswer && stageItem
    ? <StageCard ask={stageAnswer.ask} slot={stageAnswer.slot}>
      {stageNotes}
      {render(stageItem, groupRow)}
    </StageCard> : null;
  /* One wrapper whether or not a card shows, so the rows keep their parent,
     and with it their typed text and open Details, as a card comes or goes.
     It hides once AskRows draws nothing and no card shows, and while a start
     answers every row it holds. */
  const count = listed.length - shown.length + waiting;
  const allUnderWay = listed.length > 0 && count === 0 && queued === 0 && cards.length === 0 && untyped.length === 0 && notes.length === 0;
  return <div className={allUnderWay ? 'hidden' : 'flex flex-col gap-2 empty:hidden'}>
    {notes}
    {cards}
    <AskRows count={count} queued={queued}>{listed}</AskRows>
    {untyped}
    {line}
    {chat}
    {stage}
    {[...drafts.values()].map(draft => draft.owner)}
  </div>;
}
