/*
 * The stage row of a work item's page: one full-width row under the tabs,
 * the same on every tab, that says where the current agent's stage stands
 * and offers the one action that stage takes, with a steps row under it.
 * Plan, Build and Review are stages; the parts inside a stage are steps.
 * Its mode comes from stageRowView:
 *
 * - Working: "● Build · Code · Working" with Pause at the right, and nothing
 *   else. Where the agent's skill declares steps, the step is a button that
 *   opens the list of every step (AllSteps).
 * - Asks: "● Build asks: <question>" with Answer, which opens that ask's
 *   card alone in a popover, and Pause at the right. The steps row sits under
 *   it, and its "Code · Needs you" step opens the same popover. While the
 *   popover is closed and the Chat tab shows, the card sits at the chat's
 *   end (`chatSlot`, StageAnswer). The question never shows inside or over
 *   the terminal. The work item's other open asks show under the row.
 * - Needs you, with no ask here (a prompt in the agent's terminal):
 *   "● Build · Code · Needs you" with Pause, over the steps.
 * - Stopped: "● Build · Code · Stopped" with Resume ⌘↵, over the steps.
 * - Ended without a hand-off: "● Review · Fix plan · Stopped", then "Review
 *   ended without a hand-off.", with the ended card's Run again ⌘↵ at the
 *   line's end (StageLine), over the steps.
 * - Sent back, while the redo waits on its Start: "● Build · Code · Sent
 *   back" over the steps, with no action: the redo's row in the strip holds
 *   Start.
 * - Idle or ended: "● Build · Done" once the stage is done, else
 *   "● Build · Code · Stopped", over the steps. An agent that waits outside
 *   its turn, on a background task or a wait, still takes Pause here.
 * - Hand-off, while a sign-off ask waits: the stage's name, then the
 *   hand-off line (the done steps, then the waiting Sign-off step). A
 *   sign-off that says what its answers lead to (`handoff.then`) ends the
 *   line with its hand-off controls, "Send back to Plan, Claude · Opus 5.5 ·
 *   High ▾ | Start build ⌘↵, ⋯", which the host's cards (`answers`) draw
 *   there (StageLine), and its Sign-off step opens its Details. Where
 *   the line has no room for the folded steps and the controls, the
 *   controls wrap under it, at its end. Any other sign-off's row sits under
 *   the line, and its Sign-off step goes to that row.
 *
 * - Before the first agent's Start: "● Plan · Needs you", named for the
 *   agent the card starts on the kind it shows (NameFirstAgentContext), on a
 *   Draft to-do as on a new work item. It has no steps and no action, since
 *   that card holds Start.
 *
 * The host's cards show as the page's strip: in the slot the page gives
 * (`cardsSlot`), at the top of its left pane, or under the line when the
 * caller gives none.
 *
 * Each done step reads "Done" and when it finished. Two or more done steps
 * at a line's start fold into one "✓ 7 steps Done 10:55 AM" chip, the last
 * one's time, that opens their list with each step's time. A skill can
 * declare more steps than the row has room for. A "12 steps" button then ends
 * the line and opens the list of every step, Sign-off included. Pause has
 * the agent write a note on where it is, then rest, so the stage can resume,
 * and while it pauses Stop takes Pause's place and ends it at once, as on
 * the Agents row (agentButton, PauseStopButton). The stage's own word stays
 * as it is meanwhile. Resume is the note Resume (NoteResumeButton). Each
 * waits for a live Inbox stream. ⌘↵ in the row presses its Resume.
 */
import { createPortal } from 'react-dom';
import { useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type ReactElement, type ReactNode, type RefObject } from 'react';
import { Popover } from '@base-ui/react/popover';
import { ArrowRight, Check, ChevronDown, ChevronRight } from 'lucide-react';
import { firstAgentFor, type FlowAgent, type WorkItemEvent } from '../../../../shared/factory-contract';
import type { FactoryNotificationTarget } from '../../../../shared/factory-notifications';
import { currentLocale, useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { OutsidePressLayer } from '../../components/ui/OutsidePressLayer';
import { useElementWidth } from '../../hooks/useElementWidth';
import { agentExit } from '../agent/agentExit';
import { useMindsHubAccess } from '../agent/MindsHubAccess';
import { resumeFailedLine } from '../agent/resumeFailedLine';
import { terminalCanResume } from '../agent/terminalState';
import { useHostedAgent } from '../agent/useHostedAgent';
import { useRelaunch } from '../agent/useRelaunch';
import { agentTitle } from '../agents/agentsLabels';
import { askAgentRow, askHeadings, keptHeading } from '../asks/askHeading';
import type { FactoryAsk } from '../asks/types';
import { AskRowRefusal } from '../asks/AskRefusal';
import { isRowStartKey } from '../asks/AskRow';
import { focusAsk } from '../asks/focusAsk';
import { StageAnswerContext, type StageAnswer } from '../asks/stageAnswer';
import { endsStageLine, StageLineContext, type StageLine } from '../asks/stageLine';
import { StageStartContext, TicketStartContext } from '../asks/stageStart';
import { StateDot } from '../parts';
import { PauseStopButton } from '../PauseStopButton';
import { NoteResumeButton, offersNoteResume } from '../resume/NoteResumeButton';
import { StopNowResult, useStopRequests } from '../useStopNow';
import { declaredLabel, skippedTicketAt } from '../agentSteps';
import { agentButton, offersStop, STOP_LEFT_LINES, stopOptions } from './agentControl';
import { NameFirstAgentContext } from './firstAgentName';
import { isPreparedStart } from './PreparedStartCard';
import type { AnswerRequest } from './WorkItemControls';
import { signedOffAt } from './workItemControlView';
import { dateTitle, partsCountWords, stepTimeLabel, stepWords } from './inboxLabels';
import { isDraftTodo, openingKind, type InboxAgent, type InboxEntry } from './inboxModel';
import { StartMenu, StartRepositories, startState, StartWords, useStageStart } from './StageStart';
import { doneRun, stageRowView, type StageRowView, type StageStep, type StepMark } from './stageRowView';
import { workDot, workWordKey } from './stageState';
import { shortcutHint } from '../../components/ui/ActionBar';
import { useNow } from './useNow';
import './work-item-stage-row.css';

export interface WorkItemStageRowProps {
  /* The work item. */
  entry: InboxEntry;
  /* currentAgent(entry), the one session that runs. */
  agent: InboxAgent | undefined;
  /* The agent whose launch runs before it joins (useStartingAgent). */
  starting?: FlowAgent | null;
  /* The work item's history events (useWorkItemHistory), oldest first; empty until loaded. */
  events: readonly WorkItemEvent[];
  windowSkillStops?: readonly FactoryAsk[];
  /* The host's ask cards for this work item, under the row. The asked
     ask's card draws in the Answer popover or the Chat tab, and a line's
     sign-off or ended card at the line's end. */
  answers: ReactNode;
  /* The Inbox stream is live; Pause, Stop and Resume wait on it. */
  live: boolean;
  /* The session the Terminal can point to Resume for, until the action leaves. */
  onResumeChange?: (sessionId: string | null) => void;
  /* Where the host's cards draw: the page's strip at the top of its left
     pane. Null while that slot mounts, so the cards mount once, in the
     slot. Unset, they draw under the line. */
  cardsSlot?: HTMLElement | null;
  /* The end of the Chat tab's transcript while the Chat tab shows, where the
     asked ask's card sits while the popover is closed; else null. */
  chatSlot?: HTMLElement | null;
  /* The notification that opened the page, once the host lists the open ask
     it names. While the row asks that ask, or the notification names none,
     the popover opens on it, once per notification. Another ask's card
     stays under the row, where the cards list the named one first. */
  notification?: WorkItemNotification;
  /* An ask that one of the page's controls goes to. The popover opens on it, once per request. */
  answerRequest?: AnswerRequest | null;
}

export type WorkItemNotification = Extract<FactoryNotificationTarget, { kind: 'agent' | 'work-item' }>;

export function WorkItemStageRow({ entry, agent, starting = null, events, windowSkillStops, answers, live, onResumeChange, cardsSlot, chatSlot = null, notification,
  answerRequest = null }: WorkItemStageRowProps) {
  const { t } = useTranslation('factoryInbox');
  const { t: factoryT } = useTranslation('factory');
  const row = useRef<HTMLDivElement>(null);
  /* The ask whose answers the popover shows, so a new ask opens closed. */
  const [answering, setAnswering] = useState<string | null>(null);
  /* The popover's box, where the asked ask's card draws while it is open. */
  const [answerBox, setAnswerBox] = useState<HTMLDivElement | null>(null);
  const view = stageRowView(entry, agent, events, windowSkillStops);
  /* The notification already acted on. */
  const [notified, setNotified] = useState<WorkItemNotification | undefined>(undefined);
  if (notification && notification !== notified && view?.mode === 'asks') {
    setNotified(notification);
    if (!notification.askId || notification.askId === view.ask.ask_id) setAnswering(view.ask.ask_id);
  }
  /* The control's request already acted on. */
  const [requested, setRequested] = useState<AnswerRequest | null>(null);
  if (answerRequest && answerRequest !== requested && view?.mode === 'asks') {
    setRequested(answerRequest);
    if (answerRequest.askId === view.ask.ask_id) setAnswering(view.ask.ask_id);
  }
  /* The line's end, where a sign-off that says what it leads to draws its
     controls, and what opens that sign-off's Details. */
  const [lineEnd, setLineEnd] = useState<HTMLDivElement | null>(null);
  const [lineUnder, setLineUnder] = useState<HTMLDivElement | null>(null);
  const openDetails = useRef<(() => void) | null>(null);
  /* The agent the first agent's card names, while the card shows. */
  const [named, setNamed] = useState<FlowAgent | null>(null);
  /* The next agent's start, which the row shows in the current stage's place. */
  const { shown: nextStart, joined } = useStageStart(entry, starting, agent);
  /* A start that ended leaves the row to the current agent while that one
     works or asks, as after the person wrote to it again. The start's own ask
     says why it ended. */
  const shownStart = nextStart?.start.end && (view?.mode === 'working' || view?.mode === 'asks') ? null : nextStart;
  const startsStage = shownStart?.start ?? null;
  const cardsStart = startsStage ?? joined;
  const keepsFocus = useKeptFocus(row, startsStage?.id ?? null);
  const lineAsk = (view?.mode === 'handoff' || view?.mode === 'ended') && endsStageLine(view.ask) ? view.ask : null;
  const stageLine: StageLine | null = lineAsk ? { ask: lineAsk, end: lineEnd, under: lineUnder, openDetails } : null;
  /* With no session, the host's cards still show: a Start proposal, a
     change card's Undo, a setup retry. Each card draws nothing when it has
     nothing to show. The line names the first agent while its card waits,
     and while its launch runs, with the progress of a start that makes a
     branch. */
  if (!view) {
    const first = starting ?? startsStage?.agent ?? named ?? waitingFirstAgent(entry);
    const state = starting || startsStage ? 'working' : 'needs_you';
    const cards = <div className="factory-stage-row__cards">
      <StageStartContext.Provider value={cardsStart}>
        <NameFirstAgentContext.Provider value={setNamed}>{answers}</NameFirstAgentContext.Provider>
      </StageStartContext.Provider>
    </div>;
    return <>
      {first && <div className="factory-stage-row" data-mode={state} role="region" aria-label={t('stageRow.label')}>
        <div className="factory-stage-row__line">{shownStart ? <StartWords shown={shownStart} /> : <p className="factory-stage-row__words">
          <StateDot state={workDot(state)} />
          <b className="factory-stage-row__stage">{t('agents.' + first)}</b>
          <Dot /><span className="factory-stage-row__state">{t(workWordKey(state))}</span>
        </p>}</div>
        {shownStart && <StartRepositories shown={shownStart} item={entry.item} />}
      </div>}
      {cardsSlot === undefined ? <div className="factory-stage-row" data-mode="none">{cards}</div> : cardsSlot && createPortal(cards, cardsSlot)}
    </>;
  }
  /* Keep the same composer mounted while its Start checks run. */
  const ticketStart = view.mode === 'resting' || view.mode === 'needs_you' || view.mode === 'working'
    ? ticketHandOff(entry, view.agent, events) : null;
  const ticketChoice = !shownStart ? ticketStart : null;
  const stage = agentTitle(t, view.agent);
  /* A split's count after the state: "1 of 2 parts done", or "1 failed". */
  const { parts } = entry.progress;
  /* A done stage names no step: its agent may still finish one after Sign-off. */
  const stepName = view.step && view.state !== 'done'
    ? declaredLabel(view.agent.stage_steps, view.step) ?? t('steps.' + view.step, { defaultValue: stepWords(view.step) }) : null;
  const stateWord = t(workWordKey(view.state));
  /* A closed work item's stage reads Done while a stop the user never approved reads Stopped. */
  const stoppedWord = t(workWordKey(view.state === 'sent_back' ? 'sent_back' : 'stopped'));

  let line: ReactNode;
  let onOpenStep: (() => void) | undefined;
  let stageAnswer: StageAnswer | null = null;
  if (shownStart) {
    /* The sign-off whose click began the start keeps its place at the line's
       end, hidden, until its answer arrives: an answer that failed says so on
       that card. */
    line = <div className="factory-stage-row__line">
      <StartWords key="start" shown={shownStart} />
      {!shownStart.start.end && <div key="actions" className="factory-stage-row__actions"><StartMenu agent={shownStart.start.agent} /></div>}
      {stageLine && <div key="end" ref={setLineEnd} className="factory-stage-row__end" hidden />}
    </div>;
  } else if (view.mode === 'handoff') {
    const { ask } = view;
    /* The Sign-off step opens the sign-off's Details where the line holds
       its controls, and otherwise goes to its row under the line. */
    onOpenStep = () => {
      if (stageLine && openDetails.current) openDetails.current();
      else {
        const scope = cardsSlot ?? row.current;
        if (scope) focusAsk(scope, ask, ask.storeEpoch ?? 0);
      }
    };
    line = <div className="factory-stage-row__line" data-ends={stageLine ? 'handoff' : undefined}>
      <b className="factory-stage-row__stage">{stage}</b>
      <StepsLine steps={view.steps} stage={stage} stoppedWord={stoppedWord} onOpenStep={onOpenStep}
        opens={stageLine ? 'details' : 'row'} />
      {stageLine && <div key="end" ref={setLineEnd} className="factory-stage-row__end" />}
    </div>;
  } else if (view.mode === 'asks') {
    const { ask, cutOff } = view;
    const open = answering === ask.ask_id;
    onOpenStep = () => setAnswering(ask.ask_id);
    stageAnswer = { ask, slot: open ? answerBox : chatSlot ?? answerBox };
    /* Cut-off requests read as their count, and a lone one as its card's
       heading. The popover then lists them newest first, under the count. */
    const question = cutOff > 1 ? t('stageRow.cutOff', { count: cutOff })
      : ask.kind === 'kept_ask' && ask.kept ? keptHeading(ask.kept.shown, factoryT)
        : askHeadings(ask, factoryT, askAgentRow(view.agent, entry)).question;
    line = <div className="factory-stage-row__line">
      <p className="factory-stage-row__words">
        <StateDot state="needs_you" />
        {ask.kind === 'skill_stop' ? <>
          <b className="factory-stage-row__stage">{stage}</b><Dot />
          <span>{stepName}</span><Dot /><span>{t(workWordKey('needs_you'))}</span>
        </> : <>
          <span className="factory-stage-row__asker">{t('stageRow.asks', { stage })}</span>
          <span className="factory-stage-row__question">{question}</span>
        </>}
      </p>
      <AnswerPopover stage={stage} open={open} onOpenChange={next => setAnswering(next ? ask.ask_id : null)}>
        {cutOff > 1 && <p className="factory-stage-row__cut-head">
          <span className="factory-stage-row__cut-count">{t('stageRow.cutOff', { count: cutOff })}</span><Dot /><span>{t('stageRow.newestFirst')}</span>
        </p>}
        <div ref={setAnswerBox} className="factory-stage-row__answer-box" />
      </AnswerPopover>
      <div key="actions" className="factory-stage-row__actions">
        <StopAction key={view.agent.session_id} agent={view.agent} name={stage} live={live} />
      </div>
    </div>;
  } else {
    const workingSteps = view.mode === 'working' ? view.expandedSteps : undefined;
    line = <div className="factory-stage-row__line" data-ends={view.mode === 'ended' && stageLine ? 'ended' : undefined}>
      {ticketChoice ? <TicketSteps {...ticketChoice} stage={stage} /> : <p className="factory-stage-row__words">
        <StateDot state={workDot(view.state, view.agent)} />
        <b className="factory-stage-row__stage">{stage}</b>
        {stepName && <><Dot />{workingSteps
          ? <AllSteps steps={workingSteps} stage={stage} shown={stepName} stoppedWord={stoppedWord} working />
          : <span>{stepName}</span>}</>}
        <Dot /><span className="factory-stage-row__state">{stateWord}</span>
        {workingSteps && !stepName && <AllSteps steps={workingSteps} stage={stage} shown={null} stoppedWord={stoppedWord} working />}
        {parts && <span className="factory-stage-row__parts">{partsCountWords(t, parts)}</span>}
        {view.mode === 'ended' && <span className="factory-stage-row__why">{factoryT('handoff.ended', { agent: stage })}</span>}
      </p>}
      {/* The key, which the asks line's actions share, keeps the button and
          the time a new Stop ignores presses when the agent asks as it pauses. */}
      <div key="actions" className="factory-stage-row__actions">
        {STOP_MODES.has(view.mode) && <StopAction key={view.agent.session_id} agent={view.agent} name={stage} live={live} />}
        {view.mode === 'ended' && stageLine && <div ref={setLineEnd} className="factory-stage-row__end" />}
        {(view.mode === 'stopped' || view.mode === 'resting') && <ResumeAction agent={view.agent} name={stage} live={live} onResumeChange={onResumeChange} />}
      </div>
    </div>;
  }

  /* ⌘↵ anywhere in a stopped or ended stage's row presses its one action:
     Resume, or the ended card's Run again at the line's end. A hand-off
     line's Start takes the key only from its own controls (FactoryAskCard's
     row key). */
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!view || !KEYED_MODES.has(view.mode) || !isRowStartKey(event)) return;
    const action = row.current?.querySelector<HTMLButtonElement>(`.factory-stage-row__actions button[aria-keyshortcuts="${STAGE_KEY}"]:not(:disabled)`);
    if (!action) return;
    event.preventDefault();
    action.click();
  }

  /* The host's cards that apply show in the strip: the rows of a sign-off
     whose buttons the line doesn't draw, another agent's ask, an ask of this
     agent's that the words don't name, a Send back's redo, or a change
     card's Undo. The asked ask's card draws in the popover or the Chat tab
     (StageAnswer), and a line's sign-off or ended card at the line's end
     (StageLine), from here. */
  const cards = <div className={view.mode === 'handoff' && !stageLine ? 'factory-stage-row__cards factory-stage-row__handoff' : 'factory-stage-row__cards'}>
    <StageAnswerContext.Provider value={stageAnswer}>
      <StageLineContext.Provider value={stageLine}>
        <StageStartContext.Provider value={cardsStart}>
          <TicketStartContext.Provider value={ticketStart?.ask ?? null}>{answers}</TicketStartContext.Provider>
        </StageStartContext.Provider>
      </StageLineContext.Provider>
    </StageAnswerContext.Provider>
  </div>;

  /* The key handler sits on a presentation wrapper that draws no box
     (display: contents), as FactoryAskCard's stage line does, so the
     region keeps its role and its place in the page's column. */
  const mode = shownStart ? 'start' : view.mode;
  const state = shownStart ? startState(shownStart.start) : view.state;
  const stepsShow = !shownStart && !ticketChoice && view.mode !== 'working' && view.mode !== 'handoff';
  return <div role="presentation" className="contents" onKeyDown={onKeyDown} {...keepsFocus}><div ref={row} className="factory-stage-row" data-mode={mode} data-state={state} role="region" aria-label={t('stageRow.label')} tabIndex={-1}>
    <p role="status" className="sr-only">{shownStart && !shownStart.start.end ? t('workItemPage.draft.starting', { agent: t('agents.' + shownStart.start.agent) }) : ''}</p>
    {line}
    {stageLine && !shownStart && view.mode === 'handoff' && <div ref={setLineUnder} className="factory-stage-row__under" />}
    {shownStart && <StartRepositories shown={shownStart} item={entry.item} />}
    {stepsShow && <div className="factory-stage-row__steps-row"
      data-ticket-choice={(view.mode === 'asks' && view.ask.linear_write?.kind === 'ticket') || undefined}>
      <StepsLine steps={view.steps} stage={stage} stoppedWord={stoppedWord}
        onOpenStep={view.mode === 'asks' ? onOpenStep : undefined} />
    </div>}
    {!shownStart && view.mode === 'asks' && <AskRowRefusal ask={view.ask} />}
    {cardsSlot === undefined ? cards : cardsSlot && createPortal(cards, cardsSlot)}
  </div></div>;
}

/* Keeps the focus on the row when a start takes the place of the control
   that had it, such as Start build, or a Retry in the strip under the row.
   Both hide or leave as the start begins, and the focus would then fall to
   the page. `startId` names the start the row shows. A control that left with
   no start is forgotten, so a later start takes no focus and scrolls nothing. */
function useKeptFocus(row: RefObject<HTMLDivElement | null>, startId: string | null) {
  /* The control last focused in the row or in its cards, which a portal
     draws elsewhere. A control that leaves the page sends no blur. */
  const focused = useRef<Element | null>(null);
  const shownId = useRef(startId);
  useLayoutEffect(() => {
    const last = focused.current;
    const began = shownId.current !== startId;
    shownId.current = startId;
    if (!last || (last.isConnected && !last.closest('[hidden]'))) return;
    focused.current = null;
    const active = document.activeElement;
    if (began && (active === last || active === document.body || active === null)) row.current?.focus({ preventScroll: true });
  });
  return {
    onFocus: (event: FocusEvent) => { focused.current = event.target; },
    onBlur: (event: FocusEvent) => { if (event.target.isConnected && !event.target.closest('[hidden]')) focused.current = null; },
  };
}

/* The first agent whose Start the work item waits on, as its card opens, or
   null: a Draft to-do has that card with no ask, and a work item while its
   first ask is open. */
function waitingFirstAgent({ item, asks }: InboxEntry): FlowAgent | null {
  return isDraftTodo(item) || asks.some(isPreparedStart) ? firstAgentFor(openingKind(item)) : null;
}

/* The decision belongs to this signed Plan. A subsequent run, a redo,
   and a linked issue must not inherit its Start line. */
function ticketHandOff({ item, asks }: InboxEntry, agent: InboxAgent, events: readonly WorkItemEvent[]) {
  const choice = skippedTicketAt(item);
  const signOff = item.start_sign_off;
  if (!choice || agent.flow_agent !== 'start_work' || signOff?.session_id !== agent.session_id || signOff.linear_ticket_due) return null;
  const offer = asks.find(ask => ask.kind === 'next_agent' && ask.state === 'open' && ask.session_id === agent.session_id
    && ask.handoff?.kind === 'next' && !ask.handoff.redo_of && !ask.handoff.sent_back);
  if (!offer?.proposal) return null;
  const signed = signedOffAt(events, agent.session_id);
  return signed && Date.parse(signed) <= Date.parse(choice) ? { signed, choice, next: offer.proposal.flow_agent, ask: offer } : null;
}

function TicketSteps({ stage, signed, choice, next }: { stage: string; signed: string; choice: string; next: FlowAgent }) {
  const { t } = useTranslation('factoryInbox');
  return <div className="factory-stage-row__ticket">
    <span className="factory-stage-row__step" data-mark="done">
      <Check aria-hidden size={12} />{t('stageRow.signedOff', { stage })}<DoneAt at={signed} bare />
    </span>
    <span><ArrowRight aria-hidden size={12} />
      <span className="factory-stage-row__step" data-mark="done">
        <Check aria-hidden size={12} />{t('asks.linear.noTicket', { ns: 'factory' })}<DoneAt at={choice} bare />
      </span>
    </span>
    <span><ArrowRight aria-hidden size={12} />
      <span className="factory-stage-row__step" data-mark="needs_you" aria-current="step">
        {t('workItemPage.start.button', { agent: t('agents.' + next) })}
      </span>
    </span>
  </div>;
}

function Dot() {
  return <span className="factory-stage-row__sep" aria-hidden="true">·</span>;
}

/* The layer that closes a popover on a press anywhere else, which Electron's
   drag region and an iframe would swallow, and the popover's box. Both sit
   below the Details modal (80), so its buttons receive pointer events. */
function StagePopover({ open, onOpenChange, trigger, label, className, align = 'start', sideOffset = 6, children }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger: ReactElement;
  label: string;
  className: string;
  /* Which edge of the trigger the popover lines up with. */
  align?: 'start' | 'end';
  sideOffset?: number;
  children: ReactNode;
}) {
  return <>
    {open && <OutsidePressLayer onPress={() => onOpenChange(false)} zIndex={78} />}
    {/* The layer above takes every outside press. Base UI's own would also
        close the popover on a press in the Details modal of a card that
        StageCard portals in, since the modal is no React child of it. */}
    <Popover.Root open={open} onOpenChange={(next, details) => {
      if (!next && details.reason === 'outside-press') return;
      onOpenChange(next);
    }}>
      <Popover.Trigger render={trigger} />
      {/* Kept mounted, so an answer typed into a card survives a close. */}
      <Popover.Portal keepMounted>
        <Popover.Positioner side="bottom" align={align} sideOffset={sideOffset} style={{ zIndex: 79 }}>
          <Popover.Popup className={'factory-popup factory-stage-row__popup ' + className} aria-label={label}>{children}</Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  </>;
}

/* Answer, which opens the asked card under it, 8px below and lined up with
   its right edge, as WI-A3-Overview's CSS places it (`.apop`: right 0, top
   100% + 8px). */
function AnswerPopover({ stage, open, onOpenChange, children }: {
  stage: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  const { t } = useTranslation('factoryInbox');
  return <StagePopover open={open} onOpenChange={onOpenChange} label={t('stageRow.answersLabel', { stage })}
    className="factory-stage-row__answers" align="end" sideOffset={8}
    trigger={<Button size="sm" className="factory-stage-row__answer">{t('stageRow.answer')}<ChevronDown aria-hidden size={12} /></Button>}>
    {children}
  </StagePopover>;
}

/* The modes whose agent can still take a Pause or a Stop on the stage's line. */
const STOP_MODES: ReadonlySet<StageRowView['mode']> = new Set(['working', 'needs_you', 'resting']);

/* Pause, or the Stop that takes its place while the agent pauses, with a
   failed request's line beside it. The row has its own Answer, so the button
   is the one the agent's row shows while the agent asks nothing, which is
   what `working` asks agentButton for. Where a Stop couldn't end the turn,
   the row says why and keeps Stop, since it has no menu to hold it. */
function StopAction({ agent, name, live }: { agent: InboxAgent; name: string; live: boolean }) {
  const { t } = useTranslation('factory');
  const requests = useStopRequests(agent.session_id, agent.state);
  const left = agent.line_code !== null && STOP_LEFT_LINES.has(agent.line_code) && agent.state !== 'idle' && offersStop(agent);
  const button = left ? { kind: 'stop' as const, options: stopOptions(agent) } : agentButton(agent, 'working');
  const why = left ? t('stop.lines.' + agent.line_code) : null;
  return <>
    {why && <span className="factory-stage-row__result" title={why}>{why}</span>}
    <StopNowResult state={requests.state} verb={requests.verb} quiet className="factory-stage-row__result" />
    {(button?.kind === 'pause' || button?.kind === 'stop')
      && <PauseStopButton button={button} name={name} requests={requests} disabled={!live} className="factory-stage-row__pause" />}
  </>;
}

/* The key a stopped or ended stage's action takes (onKeyDown), as a row's
   primary does (RowButton). */
const STAGE_KEY = 'Meta+Enter';
const KEYED_MODES: ReadonlySet<StageRowView['mode']> = new Set(['stopped', 'resting', 'ended']);

/* Resume, as the agent's page offers it. A row the note Resume covers
   (offersNoteResume) opens the agent's resume note before anything
   relaunches. A hosted tab whose process exited without Cowork asking, on a
   row the note Resume doesn't cover, relaunches its closed launch, by the
   rule the agent's page reads (agentExit), and names why a refused relaunch
   launched nothing. Until the stream is live either shows turned off. */
function ResumeAction({ agent, name, live, onResumeChange }: {
  agent: InboxAgent; name: string; live: boolean; onResumeChange?: WorkItemStageRowProps['onResumeChange'];
}) {
  const { t } = useTranslation('factory');
  const hostedHarness = agent.harness === 'claude_code' || agent.harness === 'codex_tab';
  const { hosted } = useHostedAgent(hostedHarness ? agent.session_id : null, true);
  const mindsHubAccess = useMindsHubAccess(agent.project_id).get(agent.session_id);
  const resume = useRelaunch(agent.session_id, hosted?.launchSeq, 'resumeAgent');
  const note = offersNoteResume(agent);
  const resumable = agentExit(hosted, agent, Boolean(mindsHubAccess)).resumable;
  /* Report the actual control, including a closed launch's direct Resume.
     The note offers Start new agent instead if the transcript is missing. */
  const canResume = live && (note ? terminalCanResume(agent) : resumable && !resume.pending);
  useLayoutEffect(() => {
    if (!canResume || !onResumeChange) return;
    onResumeChange(agent.session_id);
    return () => onResumeChange(null);
  }, [canResume, onResumeChange, agent.session_id]);
  const hint = <kbd aria-hidden="true" className="factory-stage-row__kbd">{shortcutHint(STAGE_KEY)}</kbd>;
  const label = <>{t('agent.resume')}{hint}</>;
  if (note) {
    if (!live) return <Button size="sm" variant="primary" disabled>{label}</Button>;
    return <NoteResumeButton agent={agent} name={name} variant="primary" hint={hint} keyShortcuts={STAGE_KEY} />;
  }
  if (!resumable) return null;
  return <>
    {resume.failed && <span className="factory-stage-row__failed" role="alert">{resumeFailedLine(resume, t)}</span>}
    <Button size="sm" variant="primary" aria-keyshortcuts={STAGE_KEY} disabled={!live || resume.pending}
      onClick={() => void resume.relaunch()}>{label}</Button>
  </>;
}

/* A steps line: each step's chip with an arrow between, and two or more
   done steps at its start folded into one chip. Where a skill's own steps
   make the line wider than its room, which cuts the last ones off, a button
   after the room opens the list of every step. */
function StepsLine({ steps, stage, stoppedWord, onOpenStep, opens = 'row' }: {
  steps: readonly StageStep[];
  stage: string;
  /* What the step a stopped agent stands at reads: "Stopped", or "Sent back". */
  stoppedWord: string;
  /* Opens what the waiting step waits on; unset, the step is no button. */
  onOpenStep: (() => void) | undefined;
  /* What the waiting Sign-off step opens, which its name says: the
     sign-off's row, or its Details. */
  opens?: SignOffOpens;
}) {
  const { t } = useTranslation('factoryInbox');
  const label = useStepLabel();
  const run = doneRun(steps);
  /* Keep the choice visible when the person defers the next Start. */
  const beforeChoice = steps[run - 1]?.noTicket ? run - 1 : run;
  const folded = beforeChoice > 1 ? beforeChoice : 0;
  const shown = steps.slice(folded);
  const room = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const roomWidth = useElementWidth(room);
  const listWidth = useElementWidth(list);
  /* Both widths are 0 until they are measured, and a part of a pixel cuts nothing. */
  const cut = steps.some(step => step.label !== undefined) && listWidth - roomWidth >= 1;
  return <>
    <div ref={room} className="factory-stage-row__steps-room">
      <ol ref={list} className="factory-stage-row__steps" aria-label={t('stageRow.stepsOf', { stage })}>
        {folded > 0 && <li><DoneFold steps={steps.slice(0, folded)} stage={stage} /></li>}
        {shown.map((step, index) => <li key={step.name} aria-current={isCurrent(step) ? 'step' : undefined}>
          {(index > 0 || folded > 0) && <ArrowRight aria-hidden size={12} />}
          <StepChip step={step} label={label(step)} stoppedWord={stoppedWord} onOpen={onOpenStep} opens={opens} />
        </li>)}
      </ol>
    </div>
    {cut && <AllSteps steps={steps} stage={stage} shown={t('stageRow.doneSteps', { count: steps.length })} stoppedWord={stoppedWord} />}
  </>;
}

function isCurrent(step: StageStep): boolean {
  return step.mark === 'needs_you' || step.mark === 'stopped' || step.mark === 'current' || step.mark === 'waiting';
}

/* A step's name, or a signed-off Sign-off step's "Signed off <when>". */
function useStepLabel(): (step: StageStep) => string {
  const { t } = useTranslation('factoryInbox');
  const { t: factoryT } = useTranslation('factory');
  const now = useNow();
  const locale = currentLocale();
  return step => step.noTicket ? factoryT('asks.linear.noTicket')
    : step.mark === 'signed_off' && step.at
    ? factoryT('agent.signOffStep.signedOff', { time: stepTimeLabel(step.at, now, locale) })
    : step.label ?? t('steps.' + step.name, { defaultValue: stepWords(step.name) });
}

/* A done step's "Done 10:18 AM", as Chat's step headers read it, with the
   full date on hover; nothing when the history holds no time. */
function DoneAt({ at, bare = false }: { at: string | null; bare?: boolean }) {
  const { t } = useTranslation('factoryInbox');
  const now = useNow();
  const locale = currentLocale();
  if (!at) return null;
  const time = stepTimeLabel(at, now, locale);
  return <span className="factory-stage-row__done-at" title={dateTitle(at, locale)}>
    {bare ? time : `${t(workWordKey('done'))} ${time}`}
  </span>;
}

type SignOffOpens = 'row' | 'details';

const OPEN_SIGN_OFF: Readonly<Record<SignOffOpens, string>> = { row: 'stageRow.openSignOff', details: 'stageRow.openSignOffDetails' };

/* One step's chip, in the look its mark gives it. The waiting step is a
   button while the line can open what it waits on. */
function StepChip({ step, label, stoppedWord, onOpen, opens = 'row' }: {
  step: StageStep;
  label: string;
  stoppedWord: string;
  onOpen?: () => void;
  opens?: SignOffOpens;
}) {
  const { t } = useTranslation('factoryInbox');
  const title = step.mark === 'signed_off' && step.at ? dateTitle(step.at, currentLocale()) : undefined;
  if (step.mark === 'signed_off') {
    return <span className="factory-stage-row__step" data-mark={step.mark} title={title}><Check aria-hidden size={12} />{label}</span>;
  }
  if (step.mark === 'done') {
    return <span className="factory-stage-row__step" data-mark="done"><Check aria-hidden size={12} />{label}<DoneAt at={step.at} /></span>;
  }
  if (step.mark === 'waiting' || step.mark === 'needs_you') {
    const words = step.mark === 'waiting' ? <b>{label}</b> : <><b>{label}</b>{t(workWordKey('needs_you'))}</>;
    if (!onOpen) return <span className="factory-stage-row__step" data-mark={step.mark}>{words}</span>;
    return <button type="button" className="factory-stage-row__step" data-mark={step.mark} onClick={onOpen}
      aria-label={t(step.mark === 'waiting' ? OPEN_SIGN_OFF[opens] : 'stageRow.openAsk', { step: label })}>
      {/* A step that needs you points to its ask; the waiting Sign-off, at the
          hand-off line's start, draws its name alone, as WI-A5-HandOff does. */}
      {words}{step.mark === 'needs_you' && <ChevronRight aria-hidden size={12} />}
    </button>;
  }
  if (step.mark === 'stopped') {
    return <span className="factory-stage-row__step" data-mark="stopped"><b>{label}</b>{stoppedWord}</span>;
  }
  return <span className="factory-stage-row__step" data-mark={step.mark}>{label}</span>;
}

/* The button that opens every step in the order pinned at launch, each with
   its state. A running stage keeps its one-line layout, and its current step
   is the button, even while the agent hasn't reached its first custom step.
   A steps line too long for its row ends in one. */
function AllSteps({ steps, stage, shown, stoppedWord, working = false }: {
  steps: readonly StageStep[];
  stage: string;
  /* The button's words, which its name starts with, or null for its chevron alone. */
  shown: string | null;
  stoppedWord: string;
  /* The agent works, so the step it stands at reads Working. */
  working?: boolean;
}) {
  const { t } = useTranslation('factoryInbox');
  const label = useStepLabel();
  const [open, setOpen] = useState(false);
  const title = t('stageRow.stepsOf', { stage });
  const words: Readonly<Record<StepMark, string | null>> = {
    done: t(workWordKey('done')), signed_off: t(workWordKey('done')), waiting: t(workWordKey('needs_you')), needs_you: t(workWordKey('needs_you')),
    stopped: stoppedWord, current: working ? t(workWordKey('working')) : null, todo: null,
  };
  return <StagePopover open={open} onOpenChange={setOpen} label={title} className="factory-stage-row__fold"
    trigger={<button className="factory-stage-row__step" type="button"
      aria-label={shown === null ? title : t('stageRow.stepsFrom', { shown, stage })}>
      {shown}<ChevronDown aria-hidden size={12} />
    </button>}>
    <p className="factory-stage-row__fold-heading">{title}</p>
    <ol className="factory-stage-row__fold-list">
      {steps.map(step => <li key={step.name} aria-current={isCurrent(step) ? 'step' : undefined}>
        <span className="factory-stage-row__fold-name">{label(step)}</span>{words[step.mark]}
      </li>)}
    </ol>
  </StagePopover>;
}

/* The done steps folded into one "✓ 7 steps Done 10:55 AM" chip, the last
   one's time, which opens their list, each step with its time. */
function DoneFold({ steps, stage }: { steps: readonly StageStep[]; stage: string }) {
  const { t } = useTranslation('factoryInbox');
  const label = useStepLabel();
  const [open, setOpen] = useState(false);
  const last = steps[steps.length - 1];
  return <StagePopover open={open} onOpenChange={setOpen} label={t('stageRow.stepsOf', { stage })} className="factory-stage-row__fold factory-stage-row__fold--done"
    trigger={<button type="button" className="factory-stage-row__step factory-stage-row__step--fold" data-mark="done"
      aria-label={t('stageRow.doneStepsLabel', { count: steps.length })}>
      <Check aria-hidden size={12} />{t('stageRow.doneSteps', { count: steps.length })}
      {last.mark === 'done' && <DoneAt at={last.at} />}<ChevronDown aria-hidden size={12} />
    </button>}>
    <p className="factory-stage-row__fold-heading">{t('stageRow.stepsOf', { stage })}</p>
    <ul className="factory-stage-row__fold-list">
      {steps.map(step => <li key={step.name}><Check aria-hidden size={12} />
        <span className="factory-stage-row__fold-name">{label(step)}</span>{step.mark === 'done' && <DoneAt at={step.at} bare />}</li>)}
    </ul>
  </StagePopover>;
}
