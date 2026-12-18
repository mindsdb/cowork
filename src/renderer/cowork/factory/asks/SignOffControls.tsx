/*
 * The controls a sign-off shows when the sidecar says what its answers lead
 * to (`handoff.then`): the primary button named for what Sign off does, such
 * as "Start build", the next stage's picks pill joined to it, Revise named
 * for the stage it runs again, and Stop here with its confirm. The ask card,
 * its row and its Details draw them in one order (HandOffActions). The list
 * of asks holds Stop here's wait for the close (useStopHereWaits).
 */
import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { Popover } from '@base-ui/react/popover';
import { ChevronDown } from 'lucide-react';
import { currentLocale, useTranslation } from '../../../lib/i18n';
import { factoryLaunch } from '../../../platform/host';
import type { FactoryStartPick, FlowAgent, WorkKind } from '../../../../shared/factory-contract';
import { FLEXIBLE_ULTRACODE_CLAUDE_CODE_VERSION, isOlderVersion } from '../../../../shared/factory-cli';
import type { ActionSpec } from '../../components/ui/ActionBar';
import Button from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '../../components/ui/Modal';
import { flowFor } from '../flow';
import { harnessFamilyEntry } from '../harness/harnessOptions';
import { pickParts, type Translate } from '../inbox/inboxLabels';
import type { InboxSnapshot } from '../inbox/inboxModel';
import { useInboxSnapshot } from '../inbox/inboxSnapshot';
import { useWorkItemActions, type ConfirmedAsk } from '../keys/workItemActions';
import { useCliVersions } from '../useCliVersions';
import { AskRow, AskRowIcon, RowButton } from './AskRow';
import { endStopHereWait, endStopHereWaitsOf, useStopHereWaitList } from './stopHereWaits';
import { StartPicks, type StartCatalog } from '../start/StartPicks';
import type { SuggestedPick } from '../start/suggestedPick';
import type { SignOffThen } from './types';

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
export function NextPicksPill({ agent, pick, suggestion, onPick, disabled, models, modelMeta }: NextPicksPillProps) {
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
        <Popover.Popup className="factory-ask__next-picks-popup" aria-label={t('handoff.nextPicksTitle', { agent: name })}>
          {pick && <StartPicks layout="panel" agent={name} pick={pick} onChange={onPick} supported={factoryLaunch.supportsHostedClaude()}
            engineSupported={factoryLaunch.supportsEngine?.() === true} disabled={disabled} flexibleUltracode={flexibleUltracode}
            suggested={suggestion?.pick} suggestedTip={suggestion ? t('handoff.suggests', { agent: agentName(t, suggestion.by) }) : undefined}
            models={models} modelMeta={modelMeta} />}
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
  stopHere: ActionSpec | null;
  picks: ReactNode;
  primary: ActionSpec;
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
 * the line every button points at. `reviseInstead` is what Revise does
 * where its note waits elsewhere, as the row's Revise opens it in Details.
 * Nothing shows with no hand-off. */
export function HandOffActions({ handOff, ...props }: HandOffGroupProps & { handOff: HandOff | null }) {
  return handOff ? <HandOffGroup handOff={handOff} {...props} /> : null;
}

interface HandOffGroupProps {
  describedBy?: string;
  className?: string;
  reviseInstead?: Pick<ActionSpec, 'disabled' | 'onClick'>;
}

function HandOffGroup({ handOff: { revise, stopHere, picks, primary }, describedBy, className, reviseInstead }: HandOffGroupProps & { handOff: HandOff }) {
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
  const back = [revise && { ...revise, ...reviseInstead }, stopHere].filter((action): action is ActionSpec => action !== null);
  const forward = <RowButton action={primary} primary describedBy={describedBy} />;
  return <div ref={group} className={cn('factory-ask__handoff', className)} data-wrapped={wrapped ? '' : undefined}>
    {back.length > 0 && <span className="factory-ask__way-back">
      {back.map((action, index) => <Fragment key={index}>
        {index > 0 && <span aria-hidden className="factory-ask__way-back-dot">·</span>}
        <Button size="sm" variant="subtle" className="min-w-0" disabled={action.disabled} aria-describedby={describedBy}
          onClick={action.onClick}><span className="truncate">{action.label}</span></Button>
      </Fragment>)}
    </span>}
    <span className="factory-ask__ahead">
      {back.length > 0 && <span aria-hidden className="factory-ask__handoff-rule" />}
      {picks ? <span className="factory-ask__way-forward">{picks}{forward}</span> : forward}
    </span>
  </div>;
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

/** The error rows of a list's Stop here waits, and the close each waits
 * for. The list of asks holds them (FactoryAskCards), since the Sign off
 * closes the sign-off's card. A wait closes the work item once the snapshot
 * offers the close at the hand-off its Sign off opened: the work item's
 * `close_handoff` for the signed-off session and the next agent, as Close
 * beside the next agent's Start sends it (closeCard). Stop here's confirm
 * already asked for that close, so its checks pass over the signed-off
 * stage's agents and show only for anything else (stopHereConfirmed). A wait the sidecar
 * doesn't answer in time leaves an error row in the card's place, and the
 * list's leaving ends its waits, which closes nothing. */
export function useStopHereWaits(scope: string): { row: ReactElement; error: boolean }[] {
  const { t } = useTranslation('factory');
  const waits = useStopHereWaitList();
  const snapshot = useInboxSnapshot();
  const { close } = useWorkItemActions();
  useEffect(() => {
    for (const wait of waits.values()) {
      if (wait.scope !== scope || wait.state !== 'waiting') continue;
      const handoff = snapshot?.work_items.find(item => item.id === wait.work_item_id)?.close_handoff;
      if (handoff?.session_id !== wait.session_id || handoff.next_agent !== wait.next_agent) continue;
      if (endStopHereWait(wait.ask_id, 'closed')) close?.([wait.work_item_id], handoff,
        stopHereConfirmed(snapshot, wait.ask_id, wait.work_item_id, wait.flow_agent, wait.session_id));
    }
  }, [waits, snapshot, close, scope]);
  useEffect(() => () => endStopHereWaitsOf(scope), [scope]);
  return [...waits.values()].filter(wait => wait.scope === scope && wait.state === 'timed_out').map(wait => ({
    error: true,
    row: <AskRow key={'stop-here-' + wait.ask_id} tone="error" icon={<AskRowIcon tone="error" />} kind={t('asks.rows.error')}
      text={t('handoff.stopHere.timedOut', { agent: agentName(t, wait.flow_agent) })}>
      <Button size="sm" onClick={() => endStopHereWait(wait.ask_id, 'dismissed')}>{t('handoff.stopHere.dismiss')}</Button>
    </AskRow>,
  }));
}
