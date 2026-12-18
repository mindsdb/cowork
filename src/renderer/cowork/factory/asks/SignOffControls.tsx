/*
 * The controls a sign-off shows when the sidecar says what its answers lead
 * to (`handoff.then`): the primary button named for what Sign off does, such
 * as "Start build", the next stage's picks pill beside it, Revise named for
 * the stage it runs again, and Stop here with its confirm. The ask card, its
 * row and its Details draw them (FactoryAskCard). The list of asks holds
 * Stop here's wait for the close (useStopHereWaits).
 */
import { useEffect, useId, type ReactElement } from 'react';
import { Popover } from '@base-ui/react/popover';
import { ChevronDown } from 'lucide-react';
import { currentLocale, useTranslation } from '../../../lib/i18n';
import { factoryLaunch } from '../../../platform/host';
import type { FactoryStartPick, FlowAgent, WorkKind } from '../../../../shared/factory-contract';
import Button from '../../components/ui/Button';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '../../components/ui/Modal';
import { flowFor } from '../flow';
import { harnessName } from '../harness/harnessName';
import { pickParts, type Translate } from '../inbox/inboxLabels';
import { useInboxSnapshot } from '../inbox/inboxSnapshot';
import { useWorkItemActions } from '../keys/workItemActions';
import type { SuggestedPick } from '../start/suggestedPick';
import { AskRow, AskRowIcon } from './AskRow';
import { endStopHereWait, endStopHereWaitsOf, useStopHereWaitList } from './stopHereWaits';
import { menuPick } from '../start/firstStart';
import { StartPicks, useOpeningPick, type StartCatalog } from '../start/StartPicks';
import { useStartPrefill } from '../start/useStartPrefill';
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

/** `pick` with each field the agent suggested in its place, as cowork-server
 * lays a sign-off's suggestion over the next agent's opening (suggested_pick
 * in cowork/factory/suggested_picks.py). A suggestion that names another
 * harness takes its own model and effort where it names none, and Ultracode
 * off, since the pick's belong to the harness it leaves. A move to Claude
 * Code runs on the user's own sign-in. */
export function withSuggestion(pick: FactoryStartPick, suggested: SuggestedPick | null): FactoryStartPick {
  if (!suggested) return pick;
  const from = pick.harness ?? 'claude_code';
  const harness = suggested.harness ?? from;
  const moved = harness !== from;
  return {
    harness,
    ...(harness === 'claude_code' && !moved && pick.launch_mode === 'mindshub' && { launch_mode: pick.launch_mode }),
    model: moved || suggested.model !== null ? suggested.model : pick.model,
    effort: moved || suggested.effort !== null ? suggested.effort : pick.effort,
    ultracode: suggested.ultracode ?? (moved ? false : pick.ultracode),
  };
}

/** The pick the next stage opens on, as the picks pill shows it before the
 * user changes it: the kind's own pick for the work item's project, read
 * through the Start box's reader (useStartPrefill), as the menus offer it
 * (useOpeningPick), without the work item's mode, which belongs to the work
 * item (menuPick), with the signed-off agent's suggestion laid over it
 * (withSuggestion). The Sign off then starts the next agent on this pick,
 * so the pill shows what runs. Null while `projectId` or `kind` is null,
 * while the read waits, and when it fails. */
export function useNextStagePick(projectId: string | null, kind: WorkKind | null, suggested: SuggestedPick | null,
  catalog: StartCatalog): FactoryStartPick | null {
  const { opening } = useStartPrefill(kind === null ? null : projectId, kind, undefined);
  const pick = useOpeningPick(opening ? menuPick(opening.prefill) : null, opening?.prefill_source, catalog);
  return pick && withSuggestion(pick, suggested);
}

/* The effort's name, as the model picker names it. */
function effortName(t: Translate, effort: string): string {
  return t('effort.levels.' + effort, { ns: 'models', defaultValue: effort });
}

export interface NextPicksPillProps extends StartCatalog {
  /** The agent the Sign off starts. */
  agent: FlowAgent;
  /** The pick it starts on: the user's, else the one it opens on, or null
   * while the window holds neither. */
  pick: FactoryStartPick | null;
  onPick: (pick: FactoryStartPick) => void;
  disabled: boolean;
}

/* The pill's words: the agent, then its picks as an agent's line names them
   (pickParts). The harness shows only where it isn't Claude Code on the
   user's own sign-in, the pick a Start opens on unless told otherwise. */
function pillText(t: Translate, name: string, pick: FactoryStartPick | null, models: StartCatalog['models']): string {
  if (!pick) return name;
  const harness = pick.harness ?? 'claude_code';
  const ownClaude = harness === 'claude_code' && pick.launch_mode !== 'mindshub';
  const parts = pickParts({ harness, model: pick.model, harnessName: ownClaude ? null : harnessName(t, harness, pick.launch_mode),
    effortName: pick.effort ? effortName(t, pick.effort) : null }, models);
  return [name, ...parts, pick.ultracode ? t('startBox.ultracode') : null].filter(Boolean).join(' · ');
}

/** The next stage's picks pill, "Build · Opus 5.5 · High ▾": the agent, its
 * model and its effort (pillText). It opens the Start box's own picks
 * (StartPicks) in a popover, with no Mode, which belongs to the work item.
 * While the window holds no pick, it names the agent alone, with no model
 * or effort, and stays off. */
export function NextPicksPill({ agent, pick, onPick, disabled, models, modelMeta }: NextPicksPillProps) {
  const { t } = useTranslation('factory');
  const name = agentName(t, agent);
  const text = pillText(t, name, pick, models);
  return <Popover.Root>
    <Popover.Trigger className="meta-pill factory-ask__next-picks" disabled={disabled || pick === null} title={text}
      aria-label={t('handoff.nextPicks', { agent: name, picks: text })}>
      <span className="factory-ask__next-picks-text">{text}</span><ChevronDown size={12} aria-hidden />
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Positioner side="top" align="end" sideOffset={6} collisionPadding={12} style={{ zIndex: 90 }}>
        <Popover.Popup className="factory-ask__next-picks-popup" aria-label={t('handoff.nextPicksTitle', { agent: name })}>
          {pick && <StartPicks agent={name} pick={pick} onChange={onPick} supported={factoryLaunch.supportsHostedClaude()}
            engineSupported={factoryLaunch.supportsEngine?.() === true} disabled={disabled} flexibleUltracode={false}
            models={models} modelMeta={modelMeta} />}
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  </Popover.Root>;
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
  const stages = new Intl.ListFormat(currentLocale(), { type: 'conjunction' }).format(skips.map(agent => agentName(t, agent)));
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

/** The error rows of a list's Stop here waits, and the close each waits
 * for. The list of asks holds them (FactoryAskCards), since the Sign off
 * closes the sign-off's card. A wait closes the work item once the snapshot
 * offers the close at the hand-off its Sign off opened: the work item's
 * `close_handoff` for the signed-off session and the next agent, as Close
 * beside the next agent's Start sends it (closeCard). A wait the sidecar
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
      if (endStopHereWait(wait.ask_id, 'closed')) close?.([wait.work_item_id], handoff);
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
