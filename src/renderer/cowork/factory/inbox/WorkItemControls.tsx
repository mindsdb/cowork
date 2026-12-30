/*
 * A work item page's controls, as the approved boards draw them: the Start
 * card (WI-Linear-a5-Start), the Close card alongside the next Start after
 * Plan or Build signs off or on its own after the final agent, a Draft's "No agent yet." frame
 * (WI-Linear-a5-Draft), the Remind me later bell and the More menu at the
 * title row's end (WI-Linear-a5-More) and the account line
 * (WI-Linear-a5-Account), and the line that takes the Start card's place
 * while Plan's Linear ticket is due. The calls are workItemStart.ts's, and
 * workItemControlView.ts says when each control shows. Start, sign-off by
 * hand and a Draft's Start wait while the Inbox's stream is down (`live`
 * false). An ask a call opened or found open gets focus once its card mounts
 * (focusAskOnceMounted). A refusal shows its own line; a failure that a
 * later try can fix shows its line with Retry.
 */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Bell, Ellipsis } from 'lucide-react';
import { firstAgentFor, PLAN_NOTE_MAX_CHARS, type FlowAgent, type WorkKind } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import { CollectionState } from '../../components/collection';
import Ico from '../../components/Icons';
import Button from '../../components/ui/Button';
import { Icon } from '../../components/ui/Icon';
import { Textarea } from '../../components/ui/Input';
import Menu, { type MenuItem } from '../../components/ui/Menu';
import { agentTitle } from '../agents/agentsLabels';
import { focusAsk, focusAskOnceMounted } from '../asks/focusAsk';
import { sendBackWords } from '../asks/SignOffControls';
import { useOpenFactoryProjectSettings } from '../projectSettings/FactoryProjectSettings';
import { CheckRow } from '../start/PermissionLine';
import type { WorkItemRepository } from '../workItems';
import type { InboxAgent, InboxSnapshot } from './inboxModel';
import type { SavedStartOpeners } from './savedStartFrame';
import type { CloseCardView, StartCardView } from './workItemControlView';
import {
  gateOpenAsk, openSkillStop, readDraftStart, requestSignOff, startNextAgent, type DraftStartOutcome, type NextAgentOutcome,
  type SignOffOutcome,
} from './workItemStart';
import '../asks/ask-cards.css';
import '../launch/launch-checks.css';
import '../start/permission-line.css';
import './work-item-controls.css';

type Translate = ReturnType<typeof useTranslation>['t'];

/* A flow agent's title, as an agent of it reads in the page. */
export function flowAgentTitle(t: Translate, flowAgent: FlowAgent): string {
  return agentTitle(t, { name: flowAgent, flow_agent: flowAgent });
}

/* A Draft's first agent's title, by its kind: Plan for a Draft with no
   kind yet, which Plan picks (firstAgentFor). */
function firstAgentTitle(t: Translate, workKind: WorkKind | null): string {
  return flowAgentTitle(t, firstAgentFor(workKind));
}

/* How long a sign-off's 409 `gate_open` waits for the hand-off ask that
   held the gate, which the stream may bring after the answer: up to
   GATE_ASK_TRIES looks at the Inbox's latest snapshot, GATE_ASK_POLL_MS
   apart. With none by then, a recorded go waits for its agent's launch. */
const GATE_ASK_TRIES = 20;
const GATE_ASK_POLL_MS = 50;

/* A refusal's words, by the code each call answers. */
export type NextAgentRefusal = Extract<NextAgentOutcome, { kind: 'refused' }>['code'];
const NEXT_AGENT_WORDS: Readonly<Record<Exclude<NextAgentRefusal, 'linear_ticket_due'>, string>> = {
  not_open: 'workItemPage.controls.notOpen',
  invalid_agent: 'workItemPage.start.notNext',
  wrong_agent: 'workItemPage.start.notNext',
  redo_session_unavailable: 'workItemPage.start.redoUnavailable',
  go_pending: 'workItemPage.start.goPending',
  agent_running: 'workItemPage.start.running',
  sign_off_required: 'workItemPage.start.signOffRequired',
  draft_pr_due: 'workItemPage.start.draftPrDue',
  skill_stop_due: 'workItemPage.controls.stepDue',
  work_item_not_found: 'workItemPage.controls.gone',
  other: 'workItemPage.start.refused',
};
/* A run again names the current agent, so these refusals of it say it isn't
   the current agent any more. */
const NOT_CURRENT: ReadonlySet<NextAgentRefusal> = new Set(['invalid_agent', 'wrong_agent']);
/* These refusals name the current agent, whose own work comes first. */
const NAMES_CURRENT: ReadonlySet<NextAgentRefusal> = new Set(['draft_pr_due', 'skill_stop_due']);
/* What says that `agent` waits for the work item's Linear ticket, and how to
   bring the ticket's card back: ask Plan for it, or run Plan again. */
function ticketDueLine(t: Translate, agent: FlowAgent): string {
  return t('workItemPage.start.linearTicketDue', {
    ns: 'factoryInbox', agent: flowAgentTitle(t, agent), first: flowAgentTitle(t, 'start_work'),
  });
}

/** What a refused Start says, on the work item page and on the Agents
    list's "+": `start` is the agent the Start asked for, and `again` says it
    is the current agent again. `sign_off_required` names Plan, whose
    draft waits on a sign-off, `draft_pr_due` the current agent, whose draft
    PR comes first, `skill_stop_due` the current agent, which has a step for
    the user to approve, and `linear_ticket_due` both the agent that waits
    and Plan, which can show the ticket again (ticketDueLine). */
export function startRefusalLine(t: Translate, code: NextAgentRefusal, again: boolean, start: FlowAgent, current: InboxAgent): string {
  if (code === 'linear_ticket_due') return ticketDueLine(t, start);
  const words = again && NOT_CURRENT.has(code) ? 'workItemPage.signOff.notCurrent' : NEXT_AGENT_WORDS[code];
  const agent = NAMES_CURRENT.has(code) ? agentTitle(t, current) : flowAgentTitle(t, start);
  return t(words, { ns: 'factoryInbox', agent, first: flowAgentTitle(t, 'start_work') });
}
type SignOffRefusal = Extract<SignOffOutcome, { kind: 'refused' }>['code'];
const SIGN_OFF_WORDS: Readonly<Record<SignOffRefusal, string>> = {
  signed_off: 'workItemPage.signOff.signedOff',
  not_open: 'workItemPage.controls.notOpen',
  wrong_agent: 'workItemPage.signOff.notCurrent',
  invalid_argument: 'workItemPage.signOff.noStep',
  skill_stop_due: 'workItemPage.controls.stepDue',
  work_item_not_found: 'workItemPage.controls.gone',
};

/** Which control a call or its line belongs to. */
export type WorkItemControl = 'start' | 'signOff' | 'draft';

/* What a call's answer leaves under its control: a refusal, or a failure
   that a later try can fix, with Retry. `stopOf` is the session whose
   declared stop the line says still needs an approval. */
interface Line {
  text: string;
  retry: boolean;
  stopOf?: string;
}

/* A control's line. `subject` is the agent session or opening it was about,
   so the line leaves once its control moves on to another. */
export interface ControlNotice extends Line {
  control: WorkItemControl;
  subject: string;
}

/** A line under a control, and Retry when a later try can fix it. */
export function NoticeLine({ text, retry }: { text: string; retry?: () => void }) {
  const { t } = useTranslation('factoryInbox');
  return <p role="alert" className="factory-wi-empty factory-wi-failed">
    {text}{retry && <Button size="sm" variant="subtle" onClick={retry}>{t('load.retry')}</Button>}
  </p>;
}

/**
 * Focuses an ask on the page once its card mounts: the ask a call opened,
 * or the one it found open, which the stream may deliver after the call
 * answers. The ask is looked up by its id in the Inbox's latest snapshot,
 * among the open asks of this work item, and focused inside `scope`. It
 * says whether the card took focus at once. A new request, and the page's
 * unmount, end the last wait.
 */
function useAskFocus(scope: RefObject<HTMLElement | null>, latest: RefObject<InboxSnapshot | null | undefined>,
  workItemId: string): (askId: string) => boolean {
  const wait = useRef<(() => void) | null>(null);
  useEffect(() => () => wait.current?.(), []);
  return useCallback((askId: string) => {
    let focused = false;
    wait.current?.();
    wait.current = focusAskOnceMounted(() => {
      const root = scope.current;
      const current = latest.current;
      const ask = current?.open_asks.find(candidate => candidate.ask_id === askId && candidate.state === 'open'
        && candidate.work_item_id === workItemId);
      focused = Boolean(root && current && ask && focusAsk(root, ask, current.epoch));
      return focused;
    }, () => { wait.current = null; });
    return focused;
  }, [scope, latest, workItemId]);
}

function refusal(text: string): Line {
  return { text, retry: false };
}

/** What the Start card's line is about: the current agent's session and the
    agent its Start starts, so a line leaves once the card offers another. */
export function startSubject(view: StartCardView): string {
  if (view.kind === 'denied') return JSON.stringify([view.current.session_id, view.denial.ask_id, view.denial.opened_seq]);
  return view.current.session_id + '\n' + view.start;
}

/** An ask a control goes to while its card is out of sight, in the stage
    row's closed Answer popover. Each request is a new object, so the row
    opens the popover once for each. */
export interface AnswerRequest {
  readonly askId: string;
}

export interface WorkItemControlCalls {
  busy: WorkItemControl | null;
  notice: ControlNotice | null;
  answerRequest: AnswerRequest | null;
  /* The accepted click disables both choices until the stream replaces them with its one Start. */
  draftChoice: { subject: string; reviewAskId: string | null } | null;
  /* Start `view.start` through the next-agent route: the next agent, or the
     current one again. */
  startNext: (view: StartCardView, note?: string) => void;
  /* Open the current agent's sign-off by hand. */
  signOff: (agent: InboxAgent) => void;
  /* A Draft's Start: its open first-start ask gets focus, and an approved
     one opens its saved Start's Details through `frame`. */
  startDraft: (workKind: WorkKind | null) => void;
}

/**
 * The calls behind the controls, kept on the page: a control can leave
 * before its call answers, as the Start card does once the ask it opened
 * arrives, and the answer still focuses that ask. One call runs at a time.
 */
export function useWorkItemControlCalls({ workItemId, live, snapshot, scope, frame }: {
  workItemId: string;
  live: boolean;
  snapshot: InboxSnapshot | null | undefined;
  scope: RefObject<HTMLElement | null>;
  frame: SavedStartOpeners;
}): WorkItemControlCalls {
  const { t } = useTranslation('factoryInbox');
  const latest = useRef(snapshot);
  useLayoutEffect(() => { latest.current = snapshot; });
  const focus = useAskFocus(scope, latest, workItemId);
  const [busy, setBusy] = useState<WorkItemControl | null>(null);
  const [notice, setNotice] = useState<ControlNotice | null>(null);
  const [answerRequest, setAnswerRequest] = useState<AnswerRequest | null>(null);
  const [draftChoice, setDraftChoice] = useState<WorkItemControlCalls['draftChoice']>(null);
  /* Once the agent reports the step, its open card asks for the approval, so
     the line goes, and doesn't come back when the user approves it. */
  if (notice?.stopOf && openSkillStop(snapshot?.open_asks ?? [], workItemId, notice.stopOf)) setNotice(null);
  const running = useRef(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  /* The open hand-off ask of `sessionId` in the Inbox's latest snapshot,
     looked for again until the stream brings it or the wait runs out. */
  async function gateAsk(sessionId: string, signal: AbortSignal) {
    for (let tries = 1; ; tries += 1) {
      const open = gateOpenAsk(latest.current?.open_asks ?? [], workItemId, sessionId);
      if (open || signal.aborted || tries >= GATE_ASK_TRIES) return open;
      await new Promise(resolve => setTimeout(resolve, GATE_ASK_POLL_MS));
    }
  }

  /* What a call refused as `skill_stop_due` leaves: the open card of the
     stop gets focus, or `text` says that a step still needs an approval
     while the agent hasn't reported it. */
  function stepDue(current: InboxAgent, text: string): Line | null {
    const stop = openSkillStop(latest.current?.open_asks ?? [], workItemId, current.session_id);
    if (!stop) return { ...refusal(text), stopOf: current.session_id };
    if (!focus(stop.ask_id)) setAnswerRequest({ askId: stop.ask_id });
    return null;
  }

  /* Runs one control's call. A rejected call, such as a lost connection or
     a status its route doesn't name, leaves `failed` with Retry. */
  async function run<T>(control: WorkItemControl, subject: string, call: (signal: AbortSignal) => Promise<T>,
    answer: (outcome: T, signal: AbortSignal) => Line | null | Promise<Line | null>, failed: string) {
    if (running.current) return;
    running.current = true;
    const abort = new AbortController();
    controller.current = abort;
    setBusy(control);
    setNotice(null);
    try {
      const outcome = await call(abort.signal);
      if (abort.signal.aborted) return;
      const line = await answer(outcome, abort.signal);
      if (abort.signal.aborted) return;
      if (line) setNotice({ control, subject, ...line });
    } catch {
      if (!abort.signal.aborted) setNotice({ control, subject, text: failed, retry: true });
    } finally {
      running.current = false;
      if (!abort.signal.aborted) setBusy(null);
    }
  }

  return {
    busy,
    notice,
    answerRequest,
    draftChoice,
    startNext(view, note) {
      const target = view.kind === 'denied' && note !== undefined ? view.writer : view.start;
      const agent = flowAgentTitle(t, target);
      const denial = view.kind === 'denied' ? {
        ask_id: view.denial.ask_id, opened_seq: view.denial.opened_seq, ...(note !== undefined && { note }),
      } : undefined;
      void run('start', startSubject(view), signal => startNextAgent(workItemId, target, live, signal, denial), outcome => {
        if (denial && outcome.kind === 'ask') {
          setDraftChoice({ subject: startSubject(view), reviewAskId: target === 'review' ? outcome.ask_id : null });
        }
        if (outcome.kind === 'ask' || outcome.kind === 'ask_open') focus(outcome.ask_id);
        if (outcome.kind !== 'refused') return null;
        if (denial && outcome.code === 'draft_pr_due') return refusal(t('workItemPage.deniedDraft.changed'));
        const text = startRefusalLine(t, outcome.code, target === view.current.flow_agent, target, view.current);
        return outcome.code === 'skill_stop_due' ? stepDue(view.current, text) : refusal(text);
      }, t('workItemPage.start.failed', { agent }));
    },
    signOff(current) {
      const agent = agentTitle(t, current);
      void run('signOff', current.session_id, signal => requestSignOff(workItemId, live, signal), async (outcome, signal) => {
        if (outcome.kind === 'ask') focus(outcome.ask_id);
        if (outcome.kind === 'gate_open') {
          /* The agent's open hand-off ask, which the stream may bring after
             the answer, else a recorded go whose agent is starting, which
             leaves no ask to focus. */
          const open = await gateAsk(current.session_id, signal);
          if (!open) return refusal(t('workItemPage.signOff.nextStarting', { agent }));
          focus(open.ask_id);
        }
        if (outcome.kind !== 'refused') return null;
        const text = t(SIGN_OFF_WORDS[outcome.code], { agent });
        return outcome.code === 'skill_stop_due' ? stepDue(current, text) : refusal(text);
      }, t('workItemPage.signOff.failed', { agent }));
    },
    startDraft(workKind) {
      const agent = firstAgentTitle(t, workKind);
      const failed = t('workItemPage.draft.failed', { agent });
      void run('draft', workItemId, signal => readDraftStart(workItemId, signal), (outcome: DraftStartOutcome) => {
        if (outcome.kind === 'ask') focus(outcome.ask_id);
        /* The saved Start's read may not have landed yet: a later try finds it. */
        if (outcome.kind === 'approved' && !frame.open(outcome.opening.ask_id, outcome.opening.opened_seq)) return { text: failed, retry: true };
        if (outcome.kind === 'used') return refusal(t('workItemPage.draft.starting', { agent }));
        return outcome.kind === 'none' ? refusal(t('workItemPage.draft.none')) : null;
      }, failed);
    },
  };
}

/* The Start card's two lines. The next agent's: "Build is done. Review is
   next." over the PR and the sign-off when the card has them. A run
   again's: the ended card's own "Review ended without a hand-off.", or
   "Build still has a step for you to approve." while a declared stop holds
   the agent after it, over "Run Review again when you're ready." */
function startLines(t: Translate, view: Exclude<StartCardView, { kind: 'denied' }>): { head: string; line: string } {
  const agent = agentTitle(t, view.current);
  if (view.kind === 'again') {
    const line = t('workItemPage.start.lineAgain', { agent: flowAgentTitle(t, view.start) });
    return { head: view.stepDue ? t('workItemPage.controls.stepDue', { agent }) : t('handoff.ended', { ns: 'factory', agent }), line };
  }
  const next = flowAgentTitle(t, view.start);
  const line = view.signedOff && view.pr !== null ? t('workItemPage.start.lineSignedOffPr', { agent, number: view.pr, next })
    : view.signedOff ? t('workItemPage.start.lineSignedOff', { agent, next })
      : view.pr !== null ? t('workItemPage.start.linePr', { agent, number: view.pr, next })
        : t('workItemPage.start.line', { next });
  return { head: t('notifications.banner.next', { ns: 'factory', agent, next }), line };
}

/* The Start card's button: "Start Review" for the next agent, and "Run
   Review again" for a new attempt, in the Agents page's add menu's words. */
function startLabel(t: Translate, view: StartCardView): string {
  const agent = flowAgentTitle(t, view.start);
  return view.kind === 'again' ? t('add.again', { ns: 'factoryAgents', agent })
    : t('workItemPage.start.button', { agent });
}

/* The Start card's box, which the Close card shares: one ask row in the ask
   rows' box, with its two lines and its button at the row's end. `className`
   adds a card's own modifier, such as the Close card's. */
function CardRow({ label, head, line, button, className }: { label: string; head: string; line: string; button: ReactNode; className?: string }) {
  return <div role="group" aria-label={label} className={'factory-ask-rows__list factory-wi-start' + (className ? ' ' + className : '')}>
    <div className="factory-ask-row">
      <p className="factory-wi-start__text">
        <span className="factory-wi-start__head" title={head}>{head}</span>
        <span className="factory-wi-start__line" title={line}>{line}</span>
      </p>
      {button}
    </div>
  </div>;
}

interface StartActions {
  live: boolean;
  busy: boolean;
  notice: ControlNotice | null;
  onStart: (note?: string) => void;
}

/** A separate decision after Deny. The parent keys this card by the denied opening so that a retry of
    the draft never inherits the previous note. Review opens the usual Start ask and waits for a click. */
function DeniedDraftCard({ writer, live, busy, notice, onStart }: StartActions & { writer: 'build' | 'debug' }) {
  const { t } = useTranslation('factoryInbox');
  const [note, setNote] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState<ControlNotice | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const restore = useRef(false);
  const labelId = useId();
  const limitId = useId();
  const keepsId = useId();
  const words = sendBackWords(t, writer, writer);
  const editing = note !== null;
  const tooLong = editing && note.length > PLAN_NOTE_MAX_CHARS && Array.from(note).length > PLAN_NOTE_MAX_CHARS;
  const disabled = !live || busy;
  const sendOff = disabled || (editing && (!note.trim() || tooLong));
  useLayoutEffect(() => {
    if (editing) field.current?.focus();
    else if (restore.current) opener.current?.focus();
    restore.current = false;
  }, [editing]);
  function cancel() {
    restore.current = true;
    setDismissed(notice);
    setNote(null);
  }
  function send() {
    if (!sendOff) onStart(note ?? undefined);
  }
  return <>
    <div role="group" aria-labelledby={labelId} aria-busy={busy || undefined}
      className="factory-ask-rows__list factory-wi-start factory-wi-denied">
      <div className="factory-ask-row">
        {editing ? <>
          <label id={labelId} className="factory-wi-start__head" htmlFor={labelId + '-note'}>
            {words.placeholder}
          </label>
          <Textarea ref={field} id={labelId + '-note'} value={note} rows={1} readOnly={busy}
            onChange={setNote} aria-invalid={tooLong} aria-describedby={tooLong ? `${limitId} ${keepsId}` : keepsId}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing || event.repeat || busy) return;
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                cancel();
              } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                event.stopPropagation();
                send();
              }
            }} />
          {tooLong && <p role="alert" id={limitId} className="factory-ask__send-back-limit">{t('handoff.noteLimit', { ns: 'factory' })}</p>}
          <p id={keepsId} className="factory-ask__send-back-keeps">{words.keeps}</p>
        </> : <span id={labelId} className="factory-wi-start__head">{t('workItemPage.deniedDraft.title')}</span>}
        <div className="factory-wi-denied__actions">
          {editing
            ? <Button size="sm" disabled={busy} onClick={cancel}>{t('lifecycle.cancel')}</Button>
            : <Button size="sm" ref={opener} disabled={disabled} title={words.keeps} onClick={() => {
              setDismissed(notice);
              setNote('');
            }}>{words.open}</Button>}
          <Button size="sm" variant="primary" disabled={sendOff} onClick={send}
            title={editing ? undefined : t('workItemPage.deniedDraft.local')}>
            {editing ? words.send : t('workItemPage.deniedDraft.review')}
          </Button>
        </div>
      </div>
    </div>
    {notice && notice !== dismissed && <NoticeLine text={notice.text} retry={notice.retry && !sendOff ? send : undefined} />}
  </>;
}

/** The Start card: "Build is done. Review is next.", "Review ended without
    a hand-off." or "Build still has a step for you to approve.", the line
    under it, and its Start, laid out as one ask row in the ask rows' box. */
export function StartCard({ view, live, busy, notice, onStart }: StartActions & { view: StartCardView }) {
  const { t } = useTranslation('factoryInbox');
  if (view.kind === 'denied') return <DeniedDraftCard writer={view.writer} live={live} busy={busy} notice={notice} onStart={onStart} />;
  const { head, line } = startLines(t, view);
  return <>
    <CardRow label={t('workItemPage.start.label')} head={head} line={line}
      button={<Button size="sm" variant="primary" disabled={!live || busy} aria-busy={busy || undefined}
        onClick={() => onStart()}>{startLabel(t, view)}</Button>} />
    {notice && <NoticeLine text={notice.text} retry={notice.retry ? () => onStart() : undefined} />}
  </>;
}

/** Close names the signed-off or finished agent and waits for a live stream.
    The page passes the current hand-off to the lifecycle host for an early
    Close. The host runs the same close checks for the flow's last agent. */
export function CloseCard({ view, live, onClose }: { view: CloseCardView; live: boolean; onClose: () => void }) {
  const { t } = useTranslation('factoryInbox');
  const agent = agentTitle(t, view.current);
  return <CardRow label={t('workItemPage.close.label')} className="factory-wi-start--close"
    head={t(view.signedOff ? 'workItemPage.close.signedOff' : 'workItemPage.close.ended', { agent })}
    line={t('workItemPage.close.line')}
    button={<Button size="sm" variant="primary" disabled={!live} title={live ? undefined : t('lifecycle.closeWaits')}
      onClick={onClose}>{t('keys.close')}</Button>} />;
}

/** The line that takes the Start card's place while the next agent waits for
    the work item's Linear ticket (waitsForTicket). It has no button of its
    own: the ticket's card comes back from Plan. */
export function TicketDueLine({ agent }: { agent: FlowAgent }) {
  const { t } = useTranslation('factoryInbox');
  return <p className="factory-wi-empty">{ticketDueLine(t, agent)}</p>;
}

/** A Draft's "No agent yet." frame, drawn as Cowork's empty collection, with
    its Start in the page's one Start's primary weight. */
export function DraftStartFrame({ workKind, live, busy, notice, onStart }: {
  workKind: WorkKind | null;
  live: boolean;
  busy: boolean;
  notice: ControlNotice | null;
  onStart: () => void;
}) {
  const { t } = useTranslation('factoryInbox');
  return <CollectionState total={0} shown={0} empty={{
    icon: Ico.robot(20),
    title: t('workItemPage.draft.title'),
    description: t('workItemPage.draft.description', { agent: firstAgentTitle(t, workKind) }),
    action: { label: t('startBox.start', { ns: 'factory' }), onClick: onStart, primary: true, disabled: !live || busy },
    children: notice && <NoticeLine text={notice.text} retry={notice.retry ? onStart : undefined} />,
  }} />;
}

/** The Remind me later bell at the title row's end, to More's left: a
    default icon Button, as More is, with Z as its key. */
export function RemindLaterButton({ onClick }: { onClick: () => void }) {
  const { t } = useTranslation('factoryInbox');
  const label = t('selection.remind');
  return <Button icon size="sm" aria-label={label} title={label} aria-keyshortcuts="Z" onClick={onClick}>
    <Icon of={Bell} size={14} />
  </Button>;
}

/** The More menu at the title row's end: Cowork's Menu on a default icon
    Button, as the title row's other buttons are. Its tooltip is the board's
    short "More", and its name says what it is for. */
export function WorkItemMoreMenu({ items }: { items: MenuItem[] }) {
  const { t } = useTranslation('factoryInbox');
  const label = t('workItemPage.more.label');
  return <Menu ariaLabel={label} tooltip={t('workItemPage.more.tooltip')} items={items}
    trigger={<Button icon size="sm" aria-label={label}><Icon of={Ellipsis} size={16} /></Button>} />;
}

/** The account line: each of the work item's repositories that needs a
    GitHub account picked, drawn as the next-agent ask's warning row
    (PermissionLine's own row), with the link that opens the Project's
    settings on that repository's picker. */
export function AccountLine({ projectId, repositories }: { projectId: string; repositories: readonly WorkItemRepository[] }) {
  const { t } = useTranslation('factoryInbox');
  const openProjectSettings = useOpenFactoryProjectSettings();
  return <ul className="factory-launch-checks factory-wi-account">
    {repositories.map(repository => <CheckRow key={repository.resource_id} level="warning" icon="warning"
      action={<Button variant="link" className="factory-permission__action"
        onClick={() => openProjectSettings(projectId, { repositoryId: repository.resource_id })}>{t('workItemPage.account.pick')}</Button>}>
      {t('workItemPage.account.line', { repo: repository.repo })}
    </CheckRow>)}
  </ul>;
}
