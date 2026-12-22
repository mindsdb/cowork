/*
 * The stage row of a work item's page: one full-width row under the tabs,
 * the same on every tab, that says where the current agent's stage stands
 * and offers the one action that stage takes, with a steps row under it.
 * Plan, Build and Review are stages; the parts inside a stage are steps.
 * Its mode comes from stageRowView:
 *
 * - Working: "● Build · Code · Working" with Stop at the right, and nothing
 *   else.
 * - Asks: "● Build asks: <question>" with Answer, which opens the host's ask
 *   cards (`answers`) in a popover, and Stop at the right. The steps row
 *   sits under it, and its "Code · Needs you" step opens the same popover.
 *   The question never shows inside or over the terminal.
 * - Needs you, with no ask here (a prompt in the agent's terminal):
 *   "● Build · Code · Needs you" with Stop, over the steps.
 * - Stopped: "● Build · Code · Stopped" with Resume, over the steps.
 * - Idle or ended: the stage, its step and its state, over the steps.
 * - Hand-off, while a sign-off ask waits: the stage's name, then the
 *   hand-off line (the done steps, then the waiting Sign-off step). A
 *   sign-off that says what its answers lead to (`handoff.then`) ends the
 *   line with its hand-off controls, "Revise plan · Stop here | Claude ·
 *   Opus 5.5 · High ▾ | Start build ⌘↵", which the host's cards (`answers`)
 *   draw there (StageLine), and its Sign-off step opens its Details. Where
 *   the line has no room for the folded steps and the controls, the
 *   controls wrap under it, at its end. Any other sign-off's row sits under
 *   the line, and its Sign-off step goes to that row.
 *
 * Outside a question's popover, the host's cards show as the page's strip:
 * in the slot the page gives (`cardsSlot`), at the top of its left pane, or
 * under the line when the caller gives none.
 *
 * When a steps line has no room for every step, the done steps at its start
 * fold into one "✓ 7 steps" chip that opens their list. The line measures a
 * hidden copy of itself against its room (ResizeObserver), unless the caller
 * says whether the steps fit (`stepsFit`). Stop is the Agents row's graceful
 * stop (useStopRequests), which writes a note so the stage can resume, and
 * Resume is the note Resume (NoteResumeButton). Both wait for a live Inbox
 * stream.
 */
import { createPortal } from 'react-dom';
import { useId, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode, type RefObject } from 'react';
import { Popover } from '@base-ui/react/popover';
import { ArrowRight, Check, ChevronDown, ChevronRight } from 'lucide-react';
import type { WorkItemEvent } from '../../../../shared/factory-contract';
import type { FactoryNotificationTarget } from '../../../../shared/factory-notifications';
import { currentLocale, useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { OutsidePressLayer } from '../../components/ui/OutsidePressLayer';
import { Tooltip } from '../../components/ui/Tooltip';
import { agentExit } from '../agent/agentExit';
import { useMindsHubAccess } from '../agent/MindsHubAccess';
import { resumeFailedLine } from '../agent/resumeFailedLine';
import { useHostedAgent } from '../agent/useHostedAgent';
import { useRelaunch } from '../agent/useRelaunch';
import { agentTitle, offersStop } from '../agents/agentsLabels';
import { askAgentRow, askHeadings, keptHeading } from '../asks/askHeading';
import { AskCardsInFull } from '../asks/askCardsInFull';
import { AskRowRefusal } from '../asks/AskRefusal';
import { focusAsk } from '../asks/focusAsk';
import { endsStageLine, StageLineContext, type StageLine } from '../asks/stageLine';
import { dotState, StateDot, type DotState } from '../parts';
import { NoteResumeButton, offersNoteResume } from '../resume/NoteResumeButton';
import { StopNowResult, useStopRequests } from '../useStopNow';
import { dateTitle, dayLabel, partsCountWords, stepWords, type Translate } from './inboxLabels';
import type { InboxAgent, InboxEntry } from './inboxModel';
import { doneRun, stageRowView, type StageRowView, type StageStep } from './stageRowView';
import { useNow } from './useNow';
import './work-item-stage-row.css';

export interface WorkItemStageRowProps {
  /* The work item. */
  entry: InboxEntry;
  /* currentAgent(entry), the one session that runs. */
  agent: InboxAgent | undefined;
  /* The work item's history events (useWorkItemHistory), oldest first; empty until loaded. */
  events: readonly WorkItemEvent[];
  /* The host's ask cards for this work item: shown in the Answer popover, and in the hand-off slot. */
  answers: ReactNode;
  /* The Inbox stream is live; Stop and Resume wait on it. */
  live: boolean;
  /* Where the cards that wait on the user draw, outside a question's
     popover: the page's strip at the top of its left pane. Null while that
     slot mounts, so the cards mount once, in the slot. Unset, they draw
     under the line. */
  cardsSlot?: HTMLElement | null;
  /* Whether every step fits on its line. Unset, the line measures itself. */
  stepsFit?: boolean;
  /* The notification that opened the page, once the host lists the open ask
     it names. While the row asks, the popover opens on the answers, where
     the cards list the named one first, once per notification. */
  notification?: WorkItemNotification;
}

export type WorkItemNotification = Extract<FactoryNotificationTarget, { kind: 'agent' | 'work-item' }>;

export function WorkItemStageRow({ entry, agent, events, answers, live, cardsSlot, stepsFit, notification }: WorkItemStageRowProps) {
  const { t } = useTranslation('factoryInbox');
  const { t: factoryT } = useTranslation('factory');
  const row = useRef<HTMLDivElement>(null);
  /* The ask whose answers the popover shows, so a new ask opens closed. */
  const [answering, setAnswering] = useState<string | null>(null);
  const view = stageRowView(entry, agent, events);
  /* The notification already acted on. */
  const [notified, setNotified] = useState<WorkItemNotification | undefined>(undefined);
  if (notification && notification !== notified && view?.mode === 'asks') {
    setNotified(notification);
    setAnswering(view.ask.ask_id);
  }
  /* The line's end, where a sign-off that says what it leads to draws its
     controls, and what opens that sign-off's Details. */
  const [lineEnd, setLineEnd] = useState<HTMLDivElement | null>(null);
  const openDetails = useRef<(() => void) | null>(null);
  const lineAsk = view?.mode === 'handoff' && endsStageLine(view.ask) ? view.ask : null;
  const stageLine: StageLine | null = lineAsk ? { ask: lineAsk, end: lineEnd, openDetails } : null;
  /* With no session, the work item has no stage to name, but the host's
     cards still show: a Start proposal, a change card's Undo, a setup
     retry. Each card draws nothing when it has nothing to show. */
  if (!view) {
    const cards = <div className="factory-stage-row__cards">{answers}</div>;
    if (cardsSlot !== undefined) return cardsSlot && createPortal(cards, cardsSlot);
    return <div className="factory-stage-row" data-mode="none">{cards}</div>;
  }
  const stage = agentTitle(t, view.agent);
  /* A split's count after the state: "1 of 2 parts done", or "1 failed". */
  const { parts } = entry.progress;
  const stepName = view.step ? t('steps.' + view.step, { defaultValue: stepWords(view.step) }) : null;
  /* "Needs you" is the one phrase for a wait on the user, whatever prompt holds the agent. */
  const stateWord = view.mode === 'needs_you' ? t('agentStates.needs_you') : stateWords(t, view.agent);

  let line: ReactNode;
  let onOpenStep: (() => void) | undefined;
  if (view.mode === 'handoff') {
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
      <StepsLine steps={view.steps} stage={stage} stateWord={stateWord} fit={stepsFit} onOpenStep={onOpenStep}
        opens={stageLine ? 'details' : 'row'} />
      {stageLine && <div ref={setLineEnd} className="factory-stage-row__end" />}
    </div>;
  } else if (view.mode === 'asks') {
    const { ask, cutOff } = view;
    const open = answering === ask.ask_id;
    onOpenStep = () => setAnswering(ask.ask_id);
    /* Cut-off requests read as their count, and a lone one as its card's
       heading. The popover then lists them newest first, under the count. */
    const question = cutOff > 1 ? t('stageRow.cutOff', { count: cutOff })
      : ask.kind === 'kept_ask' && ask.kept ? keptHeading(ask.kept.shown, factoryT)
        : askHeadings(ask, factoryT, askAgentRow(view.agent, entry)).question;
    line = <div className="factory-stage-row__line">
      <p className="factory-stage-row__words">
        <StateDot state="needs_you" />
        <b className="factory-stage-row__asker">{t('stageRow.asks', { stage })}</b>
        <span className="factory-stage-row__question">{question}</span>
      </p>
      <AnswerPopover stage={stage} open={open} onOpenChange={next => setAnswering(next ? ask.ask_id : null)}>
        {cutOff > 1 && <p className="factory-stage-row__cut-head">
          <span className="factory-stage-row__cut-count">{t('stageRow.cutOff', { count: cutOff })}</span><Dot /><span>{t('stageRow.newestFirst')}</span>
        </p>}
        <AskCardsInFull.Provider value={ask}>{answers}</AskCardsInFull.Provider>
      </AnswerPopover>
      <div className="factory-stage-row__actions"><StopAction key={view.agent.session_id} agent={view.agent} live={live} /></div>
    </div>;
  } else {
    line = <div className="factory-stage-row__line">
      <p className="factory-stage-row__words">
        <StateDot state={stageDot(view)} />
        <b className="factory-stage-row__stage">{stage}</b>
        {stepName && <><Dot /><span>{stepName}</span></>}
        <Dot /><span className="factory-stage-row__state">{stateWord}</span>
        {parts && <span className="factory-stage-row__parts">{partsCountWords(t, parts)}</span>}
      </p>
      <div className="factory-stage-row__actions">
        {view.mode === 'working' || view.mode === 'needs_you'
          ? <StopAction key={view.agent.session_id} agent={view.agent} live={live} />
          : <ResumeAction agent={view.agent} name={stage} live={live} />}
      </div>
    </div>;
  }

  /* A question's answers sit behind Answer. In every other state the host's
     cards that apply show in the strip: the rows of a sign-off whose buttons
     the line doesn't draw, and otherwise another agent's ask, a Send back's
     redo or a change card's Undo. A sign-off that says what it leads to
     draws its buttons at the line's end (StageLine), from here. */
  const cards = view.mode === 'asks' ? null
    : <div className={view.mode === 'handoff' && !stageLine ? 'factory-stage-row__cards factory-stage-row__handoff' : 'factory-stage-row__cards'}>
      <StageLineContext.Provider value={stageLine}>{answers}</StageLineContext.Provider>
    </div>;
  return <div ref={row} className="factory-stage-row" data-mode={view.mode} role="region" aria-label={t('stageRow.label')}>
    {line}
    {view.mode !== 'working' && view.mode !== 'handoff' && <div className="factory-stage-row__steps-row">
      <StepsLine steps={view.steps} stage={stage} stateWord={stateWord} fit={stepsFit}
        onOpenStep={view.mode === 'asks' ? onOpenStep : undefined} />
    </div>}
    {view.mode === 'asks' && <AskRowRefusal ask={view.ask} />}
    {cardsSlot === undefined ? cards : cards && cardsSlot && createPortal(cards, cardsSlot)}
  </div>;
}

/* The agent's state in words: its own state, else its group. */
function stateWords(t: Translate, agent: InboxAgent): string {
  return agent.state ? t('agentStates.' + agent.state) : t('groups.' + agent.group, { ns: 'factoryAgents' });
}

/* The stage's dot: its agent's state, else Needs you while it waits on you. */
function stageDot(view: StageRowView): DotState {
  if (view.mode === 'needs_you') return 'needs_you';
  if (view.agent.state) return dotState(view.agent.state);
  return view.mode === 'stopped' ? 'stopped' : view.mode === 'working' ? 'working' : 'idle';
}

function Dot() {
  return <span className="factory-stage-row__sep" aria-hidden="true">·</span>;
}

/* The layer that closes a popover on a press anywhere else, which Electron's
   drag region and an iframe would swallow, and the popover's box. Both sit
   below the Details modal (80), so its buttons receive pointer events. */
function StagePopover({ open, onOpenChange, trigger, label, className, children }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger: ReactElement;
  label: string;
  className: string;
  children: ReactNode;
}) {
  return <>
    {open && <OutsidePressLayer onPress={() => onOpenChange(false)} zIndex={78} />}
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger render={trigger} />
      {/* Kept mounted, so an answer typed into a card survives a close. */}
      <Popover.Portal keepMounted>
        <Popover.Positioner side="bottom" align="start" sideOffset={6} style={{ zIndex: 79 }}>
          <Popover.Popup className={'factory-popup factory-stage-row__popup ' + className} aria-label={label}>{children}</Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  </>;
}

/* Answer, which opens the host's ask cards under it. */
function AnswerPopover({ stage, open, onOpenChange, children }: {
  stage: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  const { t } = useTranslation('factoryInbox');
  return <StagePopover open={open} onOpenChange={onOpenChange} label={t('stageRow.answersLabel', { stage })}
    className="factory-stage-row__answers"
    trigger={<Button size="sm" className="factory-stage-row__answer">{t('stageRow.answer')}<ChevronDown aria-hidden size={12} /></Button>}>
    {children}
  </StagePopover>;
}

/* Stop, the Agents row's graceful stop: the agent writes a note on where it
   is, then stops, so its stage can resume. It shows while the sidecar takes
   a stop of the agent's state (offersStop), and the request's answer shows
   beside it. Its hint is the button's description, from a hidden copy. */
function StopAction({ agent, live }: { agent: InboxAgent; live: boolean }) {
  const { t } = useTranslation('factoryAgents');
  const { state, stop } = useStopRequests(agent.session_id);
  const hint = useId();
  return <>
    <StopNowResult state={state} className="factory-stage-row__result" />
    {offersStop(agent) && <>
      <Tooltip content={t('row.stopHint')}>
        <Button size="sm" disabled={!live || state === 'sending'} aria-describedby={hint} onClick={() => { void stop(); }}>
          {t('row.stop')}
        </Button>
      </Tooltip>
      <span id={hint} hidden>{t('row.stopHint')}</span>
    </>}
  </>;
}

/* Resume, as the agent's page offers it. A row the note Resume covers
   (offersNoteResume) opens the agent's resume note before anything
   relaunches. A hosted tab whose process exited without Cowork asking, on a
   row the note Resume doesn't cover, relaunches its closed launch, by the
   rule the agent's page reads (agentExit), and names why a refused relaunch
   launched nothing. Until the stream is live either shows turned off. */
function ResumeAction({ agent, name, live }: { agent: InboxAgent; name: string; live: boolean }) {
  const { t } = useTranslation('factory');
  const hostedHarness = agent.harness === 'claude_code' || agent.harness === 'codex_tab';
  const { hosted } = useHostedAgent(hostedHarness ? agent.session_id : null, true);
  const mindsHubAccess = useMindsHubAccess(agent.project_id).get(agent.session_id);
  const resume = useRelaunch(agent.session_id, hosted?.launchSeq, 'resumeAgent');
  if (offersNoteResume(agent)) {
    if (!live) return <Button size="sm" variant="tinted" disabled>{t('agent.resume')}</Button>;
    return <NoteResumeButton agent={agent} name={name} variant="tinted" />;
  }
  if (!agentExit(hosted, agent, Boolean(mindsHubAccess)).resumable) return null;
  return <>
    {resume.failed && <span className="factory-stage-row__failed" role="alert">{resumeFailedLine(resume, t)}</span>}
    <Button size="sm" variant="tinted" disabled={!live || resume.pending} onClick={() => void resume.relaunch()}>{t('agent.resume')}</Button>
  </>;
}

/* Whether the full line, measured from its hidden copy, fits its room. It
   reads true until the first measure, and where ResizeObserver is missing. */
function useStepsFit(room: RefObject<HTMLDivElement | null>, full: RefObject<HTMLOListElement | null>, measure: boolean): boolean {
  const [fits, setFits] = useState(true);
  useLayoutEffect(() => {
    const box = room.current;
    const copy = full.current;
    if (!measure || !box || !copy || typeof ResizeObserver === 'undefined') return undefined;
    /* The observer calls back once as it starts, then on each change of either size. */
    const observer = new ResizeObserver(() => setFits(copy.scrollWidth <= box.clientWidth));
    observer.observe(box);
    observer.observe(copy);
    return () => observer.disconnect();
  }, [room, full, measure]);
  return fits;
}

/* A steps line: each step's chip with an arrow between, and, with no room
   for them all, the done steps at its start folded into one chip. */
function StepsLine({ steps, stage, stateWord, fit, onOpenStep, opens = 'row' }: {
  steps: readonly StageStep[];
  stage: string;
  stateWord: string;
  fit: boolean | undefined;
  /* Opens what the waiting step waits on; unset, the step is no button. */
  onOpenStep: (() => void) | undefined;
  /* What the waiting Sign-off step opens, which its name says: the
     sign-off's row, or its Details. */
  opens?: SignOffOpens;
}) {
  const { t } = useTranslation('factoryInbox');
  const room = useRef<HTMLDivElement>(null);
  const full = useRef<HTMLOListElement>(null);
  const measured = useStepsFit(room, full, fit === undefined);
  const label = useStepLabel();
  const run = doneRun(steps);
  const folded = !(fit ?? measured) && run > 1 ? run : 0;
  const shown = steps.slice(folded);
  return <div ref={room} className="factory-stage-row__steps-room">
    {fit === undefined && <ol ref={full} className="factory-stage-row__steps factory-stage-row__steps--copy" aria-hidden="true" inert>
      {steps.map((step, index) => <li key={step.name}>
        {index > 0 && <ArrowRight aria-hidden size={12} />}
        <StepChip step={step} label={label(step)} stateWord={stateWord} onOpen={onOpenStep} opens={opens} />
      </li>)}
    </ol>}
    <ol className="factory-stage-row__steps" aria-label={t('stageRow.stepsOf', { stage })}>
      {folded > 0 && <li><DoneFold steps={steps.slice(0, folded)} stage={stage} /></li>}
      {shown.map((step, index) => <li key={step.name} aria-current={isCurrent(step) ? 'step' : undefined}>
        {(index > 0 || folded > 0) && <ArrowRight aria-hidden size={12} />}
        <StepChip step={step} label={label(step)} stateWord={stateWord} onOpen={onOpenStep} opens={opens} />
      </li>)}
    </ol>
  </div>;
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
  return step => step.mark === 'signed_off' && step.at
    ? factoryT('agent.signOffStep.signedOff', { time: dayLabel(step.at, now, locale) })
    : t('steps.' + step.name, { defaultValue: stepWords(step.name) });
}

type SignOffOpens = 'row' | 'details';

const OPEN_SIGN_OFF: Readonly<Record<SignOffOpens, string>> = { row: 'stageRow.openSignOff', details: 'stageRow.openSignOffDetails' };

/* One step's chip, in the look its mark gives it. The waiting step is a
   button while the line can open what it waits on. */
function StepChip({ step, label, stateWord, onOpen, opens = 'row' }: {
  step: StageStep;
  label: string;
  stateWord: string;
  onOpen?: () => void;
  opens?: SignOffOpens;
}) {
  const { t } = useTranslation('factoryInbox');
  const title = step.mark === 'signed_off' && step.at ? dateTitle(step.at, currentLocale()) : undefined;
  if (step.mark === 'done' || step.mark === 'signed_off') {
    return <span className="factory-stage-row__step" data-mark={step.mark} title={title}><Check aria-hidden size={12} />{label}</span>;
  }
  if (step.mark === 'waiting' || step.mark === 'needs_you') {
    const words = step.mark === 'waiting' ? <b>{label}</b> : <><b>{label}</b>{t('agentStates.needs_you')}</>;
    if (!onOpen) return <span className="factory-stage-row__step" data-mark={step.mark}>{words}</span>;
    return <button type="button" className="factory-stage-row__step" data-mark={step.mark} onClick={onOpen}
      aria-label={t(step.mark === 'waiting' ? OPEN_SIGN_OFF[opens] : 'stageRow.openAsk', { step: label })}>
      {words}<ChevronRight aria-hidden size={12} />
    </button>;
  }
  if (step.mark === 'stopped') {
    return <span className="factory-stage-row__step" data-mark="stopped"><b>{label}</b>{stateWord}</span>;
  }
  return <span className="factory-stage-row__step" data-mark={step.mark}>{label}</span>;
}

/* The done steps folded into one "✓ 7 steps" chip, which opens their list. */
function DoneFold({ steps, stage }: { steps: readonly StageStep[]; stage: string }) {
  const { t } = useTranslation('factoryInbox');
  const label = useStepLabel();
  const [open, setOpen] = useState(false);
  return <StagePopover open={open} onOpenChange={setOpen} label={t('stageRow.stepsOf', { stage })} className="factory-stage-row__fold"
    trigger={<button type="button" className="factory-stage-row__step" data-mark="done"
      aria-label={t('stageRow.doneStepsLabel', { count: steps.length })}>
      <Check aria-hidden size={12} />{t('stageRow.doneSteps', { count: steps.length })}<ChevronDown aria-hidden size={12} />
    </button>}>
    <p className="factory-stage-row__fold-heading">{t('stageRow.stepsOf', { stage })}</p>
    <ul className="factory-stage-row__fold-list">
      {steps.map(step => <li key={step.name}><Check aria-hidden size={12} />{label(step)}</li>)}
    </ul>
  </StagePopover>;
}
