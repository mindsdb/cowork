/*
 * The controls a sign-off shows when the sidecar says what its answers lead
 * to (`handoff.then`): the primary button named for what Sign off does, such
 * as "Start build", the next stage's picks pill joined to it, Send back named
 * for the stage it runs again, and Stop here with its confirm, in the ⋯
 * menu. The ask card, its row, the work item page's stage line and its
 * Details draw them in one order (HandOffActions). The row's and the line's
 * Send back opens its note in a popover under it (SendBackPopover). A list of
 * asks shows the error row of a Stop here whose work item didn't close
 * (useStopHereFailureRows).
 */
import { useId, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { Popover } from '@base-ui/react/popover';
import { ChevronDown } from 'lucide-react';
import { currentLocale, useTranslation } from '../../../lib/i18n';
import { factoryLaunch } from '../../../platform/host';
import type { FactoryStartPick, FlowAgent, WorkKind } from '../../../../shared/factory-contract';
import { FLEXIBLE_ULTRACODE_CLAUDE_CODE_VERSION, isOlderVersion } from '../../../../shared/factory-cli';
import type { ActionSpec } from '../../components/ui/ActionBar';
import Button from '../../components/ui/Button';
import { MoreMenu, type MoreMenuItems } from '../../components/ui/MoreMenu';
import { cn } from '../../lib/cn';
import { Textarea } from '../../components/ui/Input';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '../../components/ui/Modal';
import { OutsidePressLayer } from '../../components/ui/OutsidePressLayer';
import { flowFor } from '../flow';
import { harnessFamilyEntry } from '../harness/harnessOptions';
import { pickParts, stepTimeLabel, type Translate } from '../inbox/inboxLabels';
import type { InboxSnapshot } from '../inbox/inboxModel';
import { useInboxSnapshot } from '../inbox/inboxSnapshot';
import { useNow } from '../inbox/useNow';
import type { ConfirmedAsk } from '../keys/workItemActions';
import { useCliVersions } from '../useCliVersions';
import { AskRow, AskRowIcon, FoldedAnswer, RowButton, useRowFit } from './AskRow';
import { AskText } from './AskText';
import { ScrollBox } from './ScrollBox';
import { dropStopHereFailure, inStopHereScope, useStopHereFailures, type StopHereFailure, type StopHereFailureScope } from './stopHereFailures';
import { StartPicks, type StartCatalog } from '../start/StartPicks';
import { CLOSES_FOR_SIGN_IN_TAB, useCloseForSignInTab } from '../../terminal/signInTab';
import type { SuggestedPick } from '../start/suggestedPick';
import type { FactoryAsk, SignOffThen } from './types';
import { popupPadding } from '../../components/ui/popupPadding';

/* The agents whose sign-off offers Stop here: Plan, and the writer after it.
   Review's sign-off ends the flow's stages, so it has none to skip. */
const STOP_HERE_AGENTS: ReadonlySet<FlowAgent> = new Set(['start_work', 'build', 'debug']);

function agentName(t: Translate, agent: FlowAgent): string {
  return t('writers.' + agent, { ns: 'factoryLibrary' });
}

/** The primary button's name: what the Sign off leads to, as `then` says.
 * The agent's own work that goes on reads as that work, such as PR
 * review's Post review. Review's only closes its stage, so it reads Sign off,
 * as every sign-off with no `then` does. */
export function signOffLabel(t: Translate, flowAgent: FlowAgent, then: SignOffThen | null): string {
  if (then?.next_agent) return t('handoff.signOffTo.start.' + then.next_agent);
  if (then?.goes_on === 'draft_pr') return t('handoff.signOffTo.draftPr');
  if (then?.goes_on === 'linear_ticket') return t('handoff.signOffTo.linearTicket');
  if (then?.goes_on === 'own_work' && flowAgent === 'pr_review') return t('handoff.signOffTo.postReview');
  return t('handoff.signOff');
}

/** The primary button's tooltip where it starts the next agent, such as
 * "Sign off Plan and start Build". */
export function signOffTooltip(t: Translate, flowAgent: FlowAgent, then: SignOffThen | null): string | undefined {
  return then?.next_agent
    ? t('handoff.signOffStarts', { agent: agentName(t, flowAgent), next: agentName(t, then.next_agent) }) : undefined;
}

/** A Send back's words, each named for the stage it runs again
 * (`then.send_back_to`) by that stage's own label. */
export interface SendBackWords {
  /* The button that opens the note: "Send back to Build". */
  open: string;
  /* The note's label and placeholder: "Note for Build’s new run" and "What
     should Build change?". */
  note: string;
  placeholder: string;
  /* What the new run keeps, under the note and as the opening button's
     tooltip. */
  keeps: string;
  /* The button that sends the note: "Run Build again". */
  send: string;
}

/** The words of the Send back on `flowAgent`'s sign-off. Plan's new run
 * revises its draft (`read_sent_back_draft` in cowork-server's
 * cowork/factory/handoffs.py), and any other stage's works on the branch and
 * plans again. A later stage's Send back, such as Review's to Build, says that
 * the later stage runs again too, after the user signs the redo off. */
export function sendBackWords(t: Translate, flowAgent: FlowAgent, sendBackTo: FlowAgent): SendBackWords {
  const agent = agentName(t, sendBackTo);
  const stage = { ns: 'factory', agent };
  return {
    open: t('handoff.sendBackTo.open', stage),
    note: t('handoff.sendBackTo.note', stage),
    placeholder: t('handoff.sendBackTo.placeholder', stage),
    keeps: sendBackTo === 'start_work' ? t('handoff.sendBackTo.keepsDraft', stage)
      : flowAgent === sendBackTo ? t('handoff.sendBackTo.keepsCommits', stage)
        : t('handoff.sendBackTo.keepsCommitsThen', { ...stage, next: agentName(t, flowAgent) }),
    send: t('handoff.sendBackTo.send', stage),
  };
}

/** The stages Stop here skips: those after `flowAgent` in the kind's flow
 * (flowFor). Empty where the sign-off offers no Stop here, and while the work
 * item's kind is unknown. */
export function stopHereSkips(kind: WorkKind | null, flowAgent: FlowAgent): FlowAgent[] {
  if (kind === null || !STOP_HERE_AGENTS.has(flowAgent)) return [];
  const flow = flowFor(kind);
  const at = flow.indexOf(flowAgent);
  return at === -1 ? [] : flow.slice(at + 1);
}

/* The effort's name, as the model picker names it. */
function effortName(t: Translate, effort: string): string {
  return t('effort.levels.' + effort, { ns: 'models', defaultValue: effort });
}

export interface NextPicksPillProps extends StartCatalog {
  /** The agent the Sign off starts. */
  agent: FlowAgent;
  /** The pick it starts on: the user's, else the sidecar's `next_pick`, or
   * null where the sidecar sent none. */
  pick: FactoryStartPick | null;
  /** The signed-off agent and the picks it suggested (the sign-off's
   * `suggested`), which the panel's Suggested tag marks while the pick
   * holds them, or null where it suggested none. */
  suggestion: { by: FlowAgent; pick: SuggestedPick } | null;
  onPick: (pick: FactoryStartPick) => void;
  disabled: boolean;
  /** "Before Build starts" under the picks (SignOffBefore), or null where
   * the sidecar doesn't serve it. */
  before?: ReactNode;
}

/* The pill's words: the harness by its own name, "Claude", "Codex" or
   "Anton", then the model and the effort as an agent's line names them
   (pickParts), and Ultracode where it's on. */
function pillText(t: Translate, pick: FactoryStartPick, models: StartCatalog['models']): string {
  const harness = pick.harness ?? 'claude_code';
  const parts = pickParts({ harness, model: pick.model, harnessName: t('harnessMenu.' + harnessFamilyEntry(harness)),
    effortName: pick.effort ? effortName(t, pick.effort) : null }, models);
  return [...parts, pick.ultracode ? t('startBox.ultracode') : null].filter(Boolean).join(' · ');
}

/** The next stage's picks pill, "Claude · Opus 5.5 · High ▾": the harness,
 * the model and the effort (pillText), as the left half of the hand-off's
 * joined control (HandOffActions). Its name says whose picks they are, as
 * "Build’s picks: Claude · Opus 5.5 · High". It opens the Start box's own
 * picks (StartPicks) stacked in a panel, with no Mode, which belongs to the
 * work item. The panel opens under the joined control, right edges in line
 * (ask-cards.css). Ultracode takes any effort on a Claude Code this laptop
 * reads at FLEXIBLE_ULTRACODE_CLAUDE_CODE_VERSION or later, as a running
 * agent's composer decides it. Where the sidecar sent no pick, it names the
 * agent alone and stays off. */
export function NextPicksPill({ agent, pick, suggestion, onPick, disabled, before, models, modelMeta }: NextPicksPillProps) {
  const { t } = useTranslation('factory');
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const finalFocus = useCloseForSignInTab(open, () => setOpen(false));
  const cli = useCliVersions(open);
  const flexibleUltracode = cli?.claude.kind === 'version' && !isOlderVersion(cli.claude.version, FLEXIBLE_ULTRACODE_CLAUDE_CODE_VERSION);
  const name = agentName(t, agent);
  const text = pick ? pillText(t, pick, models) : name;
  const control = () => trigger.current?.closest('.factory-ask__way-forward') ?? trigger.current;
  return <Popover.Root open={open} onOpenChange={setOpen}>
    <Popover.Trigger ref={trigger} className="meta-pill factory-ask__next-picks" disabled={disabled || pick === null} title={text}
      aria-label={pick ? t('handoff.nextPicks', { agent: name, picks: text }) : t('handoff.nextPicksTitle', { agent: name })}>
      <span className="factory-ask__next-picks-text">{text}</span><ChevronDown size={12} aria-hidden />
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Positioner anchor={control} side="bottom" align="end" sideOffset={8} collisionPadding={popupPadding(12)} style={{ zIndex: 90 }}>
        <Popover.Popup className="factory-ask__next-picks-popup" data-before={before ? '' : undefined} finalFocus={finalFocus} {...CLOSES_FOR_SIGN_IN_TAB}
          aria-label={t('handoff.nextPicksTitle', { agent: name })}>
          {pick && <StartPicks layout="panel" agent={name} pick={pick} onChange={onPick} supported={factoryLaunch.supportsHostedClaude()}
            engineSupported={factoryLaunch.supportsEngine?.() === true} disabled={disabled} flexibleUltracode={flexibleUltracode}
            suggested={suggestion?.pick} suggestedTip={suggestion ? t('handoff.suggests', { agent: agentName(t, suggestion.by) }) : undefined}
            models={models} modelMeta={modelMeta} />}
          {pick && before && <><hr className="factory-picks-panel__rule" />{before}</>}
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  </Popover.Root>;
}

/** What a sign-off's hand-off offers, where `then` names it: Send back and
 * Stop here, each where the sign-off offers it, and the way
 * forward, the primary named for what Sign off leads to, with the next
 * stage's picks pill where it starts a next agent. */
export interface HandOff {
  /* The card's and Details' Send back, which opens their note box and then
     sends it, so its label is the opening button's and then the sending
     one's. */
  sendBack: (ActionSpec & { label: string; offReason: string | undefined; tooltip: string }) | null;
  /* Send back's note, which the row's and the line's Send back opens in a
     popover (SendBackPopover); null where the sign-off offers no Send back. */
  note: SendBackNote | null;
  picks: ReactNode;
  primary: ActionSpec;
}

/** What a Send back returns: the signed-off agent's summary, under a heading
 * that names it and when it came, such as "Plan’s draft · 1:40 PM", with the
 * way to all of it. */
export interface SendBackReport {
  heading: string;
  /* When it came, an ISO time. */
  at: string;
  text: string;
  onOpen: () => void;
}

/** Send back's note in its popover: what goes back, or null for a sign-off
 * that came with no summary, the words, the note, which every copy of the card
 * shares (askDrafts), and the Send back that sends it. */
export interface SendBackNote {
  canAnswer: boolean;
  words: SendBackWords;
  report: SendBackReport | null;
  note: string;
  onNote: (note: string) => void;
  /* The note runs past its bound, which holds the send. */
  tooLong: boolean;
  onSend: () => void;
}

interface HandOffButtonProps {
  handOff: HandOff | null;
  /* The line the button points at. */
  describedBy?: string;
}

/** A hand-off's first answer, Send back. With `notePopover`, as on a row and
 * the stage line, it opens its note in a popover under it (SendBackPopover);
 * the card and Details open their own note box. Nothing shows where the
 * sign-off offers no Send back. */
export function HandOffSendBack({ handOff, describedBy, notePopover = false }: HandOffButtonProps & { notePopover?: boolean }) {
  if (!handOff?.sendBack) return null;
  const { sendBack, note } = handOff;
  if (notePopover && note) return <SendBackPopover note={note} describedBy={describedBy} />;
  return <Button size="sm" variant="subtle" className="factory-ask__send-back" disabled={sendBack.disabled} title={sendBack.tooltip} aria-describedby={describedBy}
    onClick={sendBack.onClick}><span className="truncate">{sendBack.label}</span></Button>;
}

/** A hand-off's second answer, the way forward as one control: the picks
 * pill joined to the primary, "Claude · Opus 5.5 · High ▾ | Start build ⌘↵".
 * With no pill, where the agent's own work goes on after its Sign off, the
 * primary stands alone in its own look. */
export function HandOffForward({ handOff, describedBy }: HandOffButtonProps) {
  if (!handOff) return null;
  const { picks, primary } = handOff;
  const forward = <RowButton action={primary} primary describedBy={describedBy} />;
  return picks ? <span className="factory-ask__way-forward">{picks}{forward}</span> : forward;
}

/** A sign-off's row of buttons on its card and in its Details, in the order
 * of the shared parts board's Button row: Send back, the way forward, then the
 * ⋯ menu with `overflow`: Stop here, and the way to the agent. A row and the
 * stage line draw the same two answers in AskButtons. They keep one line:
 * the pill's words shorten with an ellipsis down to its minimum, and neither
 * Send back nor the primary is cut (ask-cards.css). Where that leaves Send
 * back no room for all of its words, it goes in the ⋯ menu (useRowFit). */
export function HandOffActions({ handOff, describedBy, className, overflow = [] }: HandOffButtonProps & { className?: string; overflow?: MoreMenuItems }) {
  const sendBack = handOff?.sendBack ?? null;
  const { row, folds, keysOut } = useRowFit(sendBack !== null);
  if (!handOff) return null;
  return <div ref={row} data-folded={folds || undefined} data-keys-out={keysOut ? '' : undefined} className={cn('factory-ask__buttons', className)}>
    {folds ? <FoldedAnswer><HandOffSendBack handOff={handOff} /></FoldedAnswer> : <HandOffSendBack handOff={handOff} />}
    <HandOffForward handOff={handOff} describedBy={describedBy} />
    <MoreMenu side="top" items={[folds && sendBack, overflow]} />
  </div>;
}

/** Send back and its note's popover, as WI-SendBack-Plan draws it: Send back
 * opens a 460px popover under it, left edges in line. What goes back comes
 * first, in a box of six lines that scrolls, with Open report beside its
 * heading. The note's label and a four-line note follow, which takes the
 * focus, then the line that says what the new run keeps, and one primary, "Run
 * Plan again", which stays off until the note holds words. Escape, a press
 * outside and Open report close it, and the note stays (askDrafts). The line's
 * other buttons stay as they are meanwhile. A chord typed in the note stays in
 * it, so the row's ⌘↵ never signs off from the note. */
function SendBackPopover({ note, describedBy }: { note: SendBackNote; describedBy?: string }) {
  const { t } = useTranslation('factory');
  const [open, setOpen] = useState(false);
  const now = useNow(60_000);
  const opener = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const fieldId = useId();
  const keepsId = useId();
  const limitId = useId();
  const { words, report } = note;
  const sendOff = !note.canAnswer || !note.note.trim() || note.tooLong;
  /* The focus goes back to Send back before the report opens. A page then takes it from there, since the page hides
     this view (FactoryWorkspace), and Details gives it back there on close. */
  const openReport = () => {
    opener.current?.focus({ preventScroll: true });
    setOpen(false);
    report?.onOpen();
  };
  return <>
    {open && <OutsidePressLayer onPress={() => setOpen(false)} zIndex={89} />}
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger ref={opener} render={<Button size="sm" variant="subtle" toggle className="factory-ask__send-back" disabled={!note.canAnswer}
        title={words.keeps} aria-describedby={describedBy}><span className="truncate">{words.open}</span></Button>} />
      <Popover.Portal>
        {/* A pane with no room for the left edges to meet moves the popover just far enough to fit. A short window
            opens it over the line or scrolls it, and never puts it beside the button, over the stages. */}
        <Popover.Positioner side="bottom" align="start" sideOffset={8} collisionPadding={popupPadding(12)} collisionAvoidance={{ align: 'shift', fallbackAxisSide: 'none' }} style={{ zIndex: 90 }}>
          <Popover.Popup className="factory-popup factory-ask__send-back-popup" aria-label={words.note} initialFocus={field}
            onKeyDown={event => { if (event.key === 'Enter') event.stopPropagation(); }}>
            {report && <>
              <div className="factory-ask__send-back-head">
                <h3><b>{report.heading}</b> · {stepTimeLabel(report.at, now, currentLocale())}</h3>
                <Button variant="link" onClick={openReport}>{t('handoff.sendBackTo.openReport')}</Button>
              </div>
              <ScrollBox label={report.heading} text={report.text} className="factory-ask__summary factory-ask__send-back-report"
                frameClassName="factory-ask__summary-frame factory-ask__send-back-frame">
                <AskText text={report.text} headingShift={3} />
              </ScrollBox>
            </>}
            <label htmlFor={fieldId} className="factory-ask__send-back-label">{words.note}</label>
            <Textarea id={fieldId} ref={field} className="factory-ask__send-back-input" rows={4} value={note.note} onChange={note.onNote}
              placeholder={words.placeholder} aria-invalid={note.tooLong} aria-describedby={note.tooLong ? `${limitId} ${keepsId}` : keepsId} />
            {note.tooLong && <p role="alert" id={limitId} className="factory-ask__send-back-limit">{t('handoff.noteLimit')}</p>}
            <p id={keepsId} className="factory-ask__send-back-keeps">{words.keeps}</p>
            <div className="factory-ask__send-back-foot">
              <Button size="sm" variant="primary" disabled={sendOff} onClick={() => { setOpen(false); note.onSend(); }}>{words.send}</Button>
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  </>;
}

/** The line under Plan's sign-off, and in Stop here's confirm, while the
 * signed plan would replace a version of the User story that the user, the
 * coordinator or an edit of the file made since Plan started
 * (`then.replaces_edit`). */
export function ReplacesEditLine() {
  const { t } = useTranslation('factory');
  return <p role="note" className="factory-ask__replaces-edit">{t('handoff.replacesEdit', { agent: agentName(t, 'start_work') })}</p>;
}

/** Stop here's confirm, in the Close dialog's look (WorkItemCloseDialog):
 * the stages it skips, that the work item closes, the version the plan
 * replaces where there is one, then Keep working and Stop here. Only Stop here calls
 * `onConfirm`. */
export function StopHereDialog({ flowAgent, skips, replacesEdit, onConfirm, onCancel }: {
  flowAgent: FlowAgent;
  skips: readonly FlowAgent[];
  replacesEdit: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation('factory');
  const titleId = useId();
  const stages = new Intl.ListFormat(currentLocale(), { type: 'conjunction' })
    .format(skips.map(agent => t('handoff.stopHere.stage', { agent: agentName(t, agent) })));
  return <Modal open size="sm" width="min(500px, 92vw)" labelledBy={titleId} onClose={onCancel}>
    <ModalHeader id={titleId} title={t('handoff.stopHere.title')} />
    <ModalBody>
      <div className="grid gap-3 break-words text-[13.5px] text-ink">
        <p className="m-0">{t('handoff.stopHere.skips', { stages, count: skips.length })}</p>
        <p className="m-0">{flowAgent === 'start_work'
          ? t('handoff.stopHere.closesPlan', { agent: agentName(t, flowAgent) }) : t('handoff.stopHere.closes')}</p>
        {replacesEdit && <ReplacesEditLine />}
      </div>
    </ModalBody>
    <ModalFooter>
      <Button onClick={onCancel}>{t('handoff.stopHere.keepWorking')}</Button>
      <Button variant="primary" onClick={onConfirm}>{t('handoff.stopHere.confirm')}</Button>
    </ModalFooter>
  </Modal>;
}

/** What a Stop here's confirm covers: its sign-off ask, and every session of
 * the signed-off stage on the work item. That is the signed-off agent and
 * its earlier attempts, which a Send back leaves open, and the confirm closes
 * the work item past them all. */
export function stopHereConfirmed(snapshot: InboxSnapshot | null, askId: string, workItemId: string,
  flowAgent: FlowAgent, sessionId: string | null): ConfirmedAsk {
  const stage = (snapshot?.sessions ?? [])
    .filter(session => session.work_item_id === workItemId && session.flow_agent === flowAgent)
    .map(session => session.session_id);
  return { ask_id: askId, session_ids: [...new Set(sessionId ? [sessionId, ...stage] : stage)] };
}

/** The error rows of the Stop here clicks whose work item didn't close
 * (stopHereFailures.ts), for the list of asks that `scope` names, first in
 * that list. A row shows while the snapshot's work item still offers the
 * close a taken Stop here leaves (`close_handoff` at that sign-off, with no
 * next agent's ask): the sidecar took the Stop here, and the work item is
 * still open. A failed answer's row also waits while the list still holds
 * its sign-off open in `asks`, whose card then shows the failure and its
 * Retry. Each row stays until the person dismisses it or the work item
 * closes. */
export function useStopHereFailureRows(scope: StopHereFailureScope | undefined, asks: readonly FactoryAsk[]): ReactElement[] {
  const { t } = useTranslation('factory');
  const failures = useStopHereFailures();
  const snapshot = useInboxSnapshot();
  if (!scope) return [];
  const stillOffered = (failure: StopHereFailure) => {
    const offer = snapshot?.work_items.find(item => item.id === failure.work_item_id)?.close_handoff;
    return offer?.session_id === failure.session_id && offer.sign_off_seq === failure.sign_off_seq && offer.handoff_seq === null;
  };
  return [...failures.values()].filter(failure => inStopHereScope(failure, scope) && stillOffered(failure)
    && (failure.cause === 'close' || !asks.some(ask => ask.ask_id === failure.ask_id && ask.state === 'open'))).map(failure =>
    <AskRow key={'stop-here-' + failure.ask_id} tone="error" icon={<AskRowIcon tone="error" />} kind={t('asks.rows.error')}
      text={t('handoff.stopHere.notClosed', { agent: agentName(t, failure.flow_agent) })}>
      <Button size="sm" onClick={() => dropStopHereFailure(failure.ask_id)}>{t('handoff.stopHere.dismiss')}</Button>
    </AskRow>);
}
