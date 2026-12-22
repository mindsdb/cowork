/*
 * The controls a sign-off shows when the sidecar says what its answers lead
 * to (`handoff.then`): the primary button named for what Sign off does, such
 * as "Start build", the next stage's picks pill joined to it, Revise named
 * for the stage it runs again, and Stop here with its confirm. The ask card,
 * its row, the work item page's stage line and its Details draw them in one
 * order (HandOffActions). The row's and the line's Revise open its note in a
 * popover under it (RevisePopover). A list of asks shows the error row of a
 * Stop here whose work item didn't close (useStopHereFailureRows).
 */
import { Fragment, useId, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { Popover } from '@base-ui/react/popover';
import { ChevronDown } from 'lucide-react';
import { currentLocale, useTranslation } from '../../../lib/i18n';
import { factoryLaunch } from '../../../platform/host';
import type { FactoryStartPick, FlowAgent, WorkKind } from '../../../../shared/factory-contract';
import { FLEXIBLE_ULTRACODE_CLAUDE_CODE_VERSION, isOlderVersion } from '../../../../shared/factory-cli';
import type { ActionSpec } from '../../components/ui/ActionBar';
import Button from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { Textarea } from '../../components/ui/Input';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '../../components/ui/Modal';
import { OutsidePressLayer } from '../../components/ui/OutsidePressLayer';
import { flowFor } from '../flow';
import { harnessFamilyEntry } from '../harness/harnessOptions';
import { pickParts, type Translate } from '../inbox/inboxLabels';
import type { InboxSnapshot } from '../inbox/inboxModel';
import { useInboxSnapshot } from '../inbox/inboxSnapshot';
import type { ConfirmedAsk } from '../keys/workItemActions';
import { useCliVersions } from '../useCliVersions';
import { AskRow, AskRowIcon, RowButton } from './AskRow';
import { dropStopHereFailure, inStopHereScope, useStopHereFailures, type StopHereFailure, type StopHereFailureScope } from './stopHereFailures';
import { StartPicks, type StartCatalog } from '../start/StartPicks';
import type { SuggestedPick } from '../start/suggestedPick';
import type { FactoryAsk, SignOffThen } from './types';

/* The agents whose sign-off offers Stop here: Plan, and the writer after it.
   Review's sign-off ends the flow's stages, so it has none to skip. */
const STOP_HERE_AGENTS: ReadonlySet<FlowAgent> = new Set(['start_work', 'build', 'debug']);

function agentName(t: Translate, agent: FlowAgent): string {
  return t('writers.' + agent, { ns: 'factoryLibrary' });
}

/** The primary button's name: what the Sign off leads to, as `then` says.
 * The agent's own work that goes on reads as that work, such as Review's
 * Ask for reviews and PR review's Post review. With no `then`, it reads
 * Sign off. */
export function signOffLabel(t: Translate, flowAgent: FlowAgent, then: SignOffThen | null): string {
  if (then?.next_agent) return t('handoff.signOffTo.start.' + then.next_agent);
  if (then?.goes_on === 'draft_pr') return t('handoff.signOffTo.draftPr');
  if (then?.goes_on === 'linear_ticket') return t('handoff.signOffTo.linearTicket');
  if (then?.goes_on === 'own_work' && flowAgent === 'review') return t('handoff.signOffTo.askForReviews');
  if (then?.goes_on === 'own_work' && flowAgent === 'pr_review') return t('handoff.signOffTo.postReview');
  return t('handoff.signOff');
}

/** The primary button's tooltip where it starts the next agent, such as
 * "Sign off Plan and start Build". */
export function signOffTooltip(t: Translate, flowAgent: FlowAgent, then: SignOffThen | null): string | undefined {
  return then?.next_agent
    ? t('handoff.signOffStarts', { agent: agentName(t, flowAgent), next: agentName(t, then.next_agent) }) : undefined;
}

/** Send back's name, by the stage it runs again (`then.send_back_to`), such
 * as "Revise plan" or "Revise build". */
export function reviseLabel(t: Translate, sendBackTo: FlowAgent): string {
  return t('handoff.revise.' + sendBackTo);
}

/** The note box's label and placeholder for a Revise, by the stage it runs again. */
export function reviseNote(t: Translate, sendBackTo: FlowAgent): { label: string; placeholder: string } {
  const agent = agentName(t, sendBackTo);
  return { label: t('handoff.reviseNote', { agent }), placeholder: t('handoff.revisePlaceholder', { agent }) };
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
      <Popover.Positioner anchor={control} side="bottom" align="end" sideOffset={8} collisionPadding={12} style={{ zIndex: 90 }}>
        <Popover.Popup className="factory-ask__next-picks-popup" data-before={before ? '' : undefined}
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

/** What a sign-off's hand-off offers, where `then` names it: the way back,
 * Revise and Stop here, each where the sign-off offers it, and the way
 * forward, the primary named for what Sign off leads to, with the next
 * stage's picks pill where it starts a next agent. */
export interface HandOff {
  revise: ActionSpec | null;
  /* Revise's note, which the row's and the line's Revise open in a popover
     (RevisePopover); null where the sign-off offers no Revise. */
  note: ReviseNote | null;
  stopHere: ActionSpec | null;
  picks: ReactNode;
  primary: ActionSpec;
}

/** Revise's note in its popover: the box's label and placeholder, as "Note
 * for Plan" and "What should Plan change?" (reviseNote), the note, which
 * every copy of the card shares (askDrafts), and the Send back that sends
 * it. */
export interface ReviseNote {
  canAnswer: boolean;
  label: string;
  placeholder: string;
  note: string;
  onNote: (note: string) => void;
  /* The note runs past its bound, which holds the send. */
  tooLong: boolean;
  onSend: () => void;
}

/** A sign-off's buttons, in the order of the hand-off board (3c), on its
 * card, its row and its Details: the way back as one quiet pair, "Revise
 * plan · Stop here", then a rule, then the way forward as one control, the
 * picks pill joined to the primary, "Claude · Opus 5.5 · High ▾ | Start
 * build ⌘↵". With no pill, where the agent's own work goes on after its
 * Sign off, the primary stands alone in its own look. Where the row can't
 * hold both, the way forward wraps to its own line at the end, and the rule
 * before it hides. The pill's words shorten with an ellipsis down to its
 * minimum, and the primary is never cut (ask-cards.css). `describedBy` names
 * the line every button points at. With `notePopover`, as on a row and the
 * stage line, Revise opens its note in a popover under it (RevisePopover);
 * the card and Details open their own note box. Nothing shows with no
 * hand-off. */
export function HandOffActions({ handOff, ...props }: HandOffGroupProps & { handOff: HandOff | null }) {
  return handOff ? <HandOffGroup handOff={handOff} {...props} /> : null;
}

interface HandOffGroupProps {
  describedBy?: string;
  className?: string;
  notePopover?: boolean;
}

function HandOffGroup({ handOff: { revise, note, stopHere, picks, primary }, describedBy, className, notePopover = false }: HandOffGroupProps & { handOff: HandOff }) {
  const group = useRef<HTMLDivElement>(null);
  const [wrapped, setWrapped] = useState(false);
  /* The way forward has wrapped when it starts below the way back. */
  useLayoutEffect(() => {
    const element = group.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const back = element.querySelector('.factory-ask__way-back');
      const ahead = element.querySelector('.factory-ask__ahead');
      setWrapped(back !== null && ahead !== null && ahead.getBoundingClientRect().top >= back.getBoundingClientRect().bottom);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  /* Each keyed by its button, so a Revise that comes or goes leaves Stop
     here's button and its focus in place. */
  const back = [revise && { key: 'revise', action: revise }, stopHere && { key: 'stop-here', action: stopHere }]
    .filter((button): button is { key: string; action: ActionSpec } => button !== null);
  const forward = <RowButton action={primary} primary describedBy={describedBy} />;
  return <div ref={group} className={cn('factory-ask__handoff', className)} data-wrapped={wrapped ? '' : undefined}>
    {back.length > 0 && <span className="factory-ask__way-back">
      {back.map(({ key, action }, index) => <Fragment key={key}>
        {index > 0 && <span aria-hidden className="factory-ask__way-back-dot">·</span>}
        {key === 'revise' && notePopover && note ? <RevisePopover label={action.label} note={note} describedBy={describedBy} />
          : <Button size="sm" variant="subtle" className="min-w-0" disabled={action.disabled} aria-describedby={describedBy}
            onClick={action.onClick}><span className="truncate">{action.label}</span></Button>}
      </Fragment>)}
    </span>}
    <span className="factory-ask__ahead">
      {back.length > 0 && <span aria-hidden className="factory-ask__handoff-rule" />}
      {picks ? <span className="factory-ask__way-forward">{picks}{forward}</span> : forward}
    </span>
  </div>;
}

/** Revise and its note's popover, as WI-Pick-A-Revise draws it: Revise opens
 * a 380px popover under it, left edges in line, with the note's label, a
 * four-line note that takes the focus, and one primary Revise, which stays
 * off until the note holds words and sends Send back with them. Escape and a
 * press outside close it, and the note stays (askDrafts). The line's other
 * buttons stay as they are meanwhile. A chord typed in the note stays in it,
 * so the row's ⌘↵ never signs off from the note. */
function RevisePopover({ label, note, describedBy }: { label: ReactNode; note: ReviseNote; describedBy?: string }) {
  const { t } = useTranslation('factory');
  const [open, setOpen] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const fieldId = useId();
  const limitId = useId();
  const sendOff = !note.canAnswer || !note.note.trim() || note.tooLong;
  return <>
    {open && <OutsidePressLayer onPress={() => setOpen(false)} zIndex={89} />}
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger render={<Button size="sm" variant="subtle" className="min-w-0 factory-ask__revise" disabled={!note.canAnswer}
        aria-describedby={describedBy}><span className="truncate">{label}</span></Button>} />
      <Popover.Portal>
        <Popover.Positioner side="bottom" align="start" sideOffset={8} collisionPadding={12} style={{ zIndex: 90 }}>
          <Popover.Popup className="factory-popup factory-ask__revise-popup" aria-label={note.label} initialFocus={field}
            onKeyDown={event => { if (event.key === 'Enter') event.stopPropagation(); }}>
            <label htmlFor={fieldId} className="factory-ask__revise-label">{note.label}</label>
            <Textarea id={fieldId} ref={field} className="factory-ask__revise-input" rows={4} value={note.note} onChange={note.onNote}
              placeholder={note.placeholder} aria-invalid={note.tooLong} aria-describedby={note.tooLong ? limitId : undefined} />
            {note.tooLong && <p role="alert" id={limitId} className="factory-ask__revise-limit">{t('handoff.noteLimit')}</p>}
            <div className="factory-ask__revise-foot">
              <Button size="sm" variant="primary" disabled={sendOff} onClick={() => { setOpen(false); note.onSend(); }}>{label}</Button>
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  </>;
}

/** Stop here's confirm, in the Close dialog's look (WorkItemCloseDialog):
 * the stages it skips, that the work item closes, then Keep working and Stop
 * here. Only Stop here calls `onConfirm`. */
export function StopHereDialog({ flowAgent, skips, onConfirm, onCancel }: {
  flowAgent: FlowAgent;
  skips: readonly FlowAgent[];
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
 * its earlier attempts, which a Revise leaves open, and the confirm closes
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
