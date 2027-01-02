/*
 * The first agent's card on a work item New work item created: the sidecar
 * opened the agent's Next agent ask with no go, and the agent starts only on
 * the user's Start here. The agent is Plan, PR review on a PR review, or
 * Review on Fix my PR, and the card is named for it. Under the name, the card
 * says what the agent will do: the coordinator's reason, once it suggested
 * picks, or else the agent's own line. Plan's card folds the coordinator's
 * notes under that, since Plan's start line quotes them (CoordinatorNotes).
 *
 * The rows are Kind, Repositories and Runs on. The card opens on the picks
 * the user made in the Start box, which the ask's proposal names
 * (`own_picks`). Every other pick opens on the kind's row, the kind the user
 * picked in the Start box or else the one the coordinator suggested, with each
 * suggested pick in its place and a "Suggested" tag on it, and the foot says
 * "Coordinator suggests these picks". A pick of the user's own carries no
 * tag. With no suggestion, the card shows no tag and no line. The user can
 * change any pick, except Fix my PR's kind and repositories, which its PR
 * sets.
 *
 * Start never waits for a suggestion: it sends the picks the card shows at
 * the click, and one that comes later changes nothing about that Start. It
 * reads what every next-agent Start reads before its go (useHostedStart): the
 * Project's repositories, the launch checks and the agent's skill preview,
 * for the kind the card shows. Under the rows, the card shows each blocker as
 * the next-agent card does (HostedStartNotes), and Start stays off while one
 * blocks; a warning turns Start into Start anyway. Fix my PR's branch line
 * shows there (BranchLine), and so does the permission line, as the
 * next-agent card words it (PermissionLine): how the work item's Mode starts
 * the agent, while the card knows the Mode, and a settings file that keeps
 * Start off. A "Claude · MindsHub" pick also says when Auto can't start it.
 * The pick carries no ask_first, since the sidecar sets the agent's permission
 * from the work item's Mode at the go. The go goes through the Inbox's answer,
 * the next-agent Start every card uses, with the checks it showed. A kind
 * other than the ask's, or no kind where it holds one, is set first, which
 * reopens the ask on that kind or with none, and the go goes to the reopened
 * ask. A go whose launch fails leaves the checks a Codex tab's spawn refused,
 * or Anton's refusal, for the reopened ask's row. In an Auto work item, the
 * foot shows the Auto line beside Start, where the ask's row shows it beside
 * its buttons (AutoTag). It reads the ask's `auto` field, which the sidecar
 * leaves empty on a first start, so the card says "Needs you".
 *
 * The Repositories row lists the work item's repositories, which the user can
 * change before Start (StartCardRepositories). Each change saves at once,
 * which reopens the ask with the new ones, and a Start clicked meanwhile goes
 * to the reopened ask. With no repository left, Start stays off. It stays off
 * too while the picks can't be read, and the card says so with a Retry.
 *
 * A to-do's page shows the same card before the to-do has an ask (`ask` is
 * null). Its picks and repositories stay on the card, and its Start turns the
 * to-do into a work item and answers the ask that opens (startTodo). The card
 * stays through both calls, and any other card of the to-do, as after a page
 * change, keeps its Start off until they end. The foot also says where the
 * to-do came from (`source`).
 *
 * A Start of an agent that makes a branch, as Fix my PR's first Review does,
 * keeps a start record while it runs (beginFirstStart), so the page's stage row
 * and the lists show how far the branch got, as for a hand-off's agent. The
 * card itself says how it ended.
 *
 * ⌘↵ presses Start while the focus is inside the card. A Create leaves the
 * focus on the card itself, and a key held since then starts nothing.
 */
import { useContext, useEffect, useEffectEvent, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import {
  KIND_CHANGED_REOPEN, WORK_KINDS, firstAgentFor, isEditReopenReason, type FactoryStartPick, type MemoryLevel, type StartHarness, type WorkItemMode, type WorkKind,
} from '../../../../shared/factory-contract';
import type { CodexCheckout, LaunchAnswer, LaunchResult } from '../../../../shared/factory-launch';
import { settingsStopStart } from '../../../../shared/factory-permission';
import { makesBranch, type BranchTarget } from '../../../../shared/factory-branch';
import type { WorktreeTarget } from '../../../../shared/factory-worktree';
import { factoryLaunch } from '../../../platform/host';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { Collapsible } from '../../components/ui/Collapsible';
import Select from '../../components/ui/Select';
import { useKeysGiveWay } from '../../components/ui/useKeysGiveWay';
import { shortcut, shortcutAria } from '../../lib/shortcutLabel';
import { isRowStartKey } from '../asks/AskRow';
import { AskText } from '../asks/AskText';
import { AutoTag, autoTagKind } from '../asks/AutoTag';
import { askIdentity } from '../asks/focusAsk';
import type { FactoryAsk } from '../asks/types';
import { hasOpeningSequence } from '../asks/types';
import { isAskReopened } from '../asks/useFactoryAsks';
import { BranchLine } from '../start/BranchLine';
import { changedPicks, heldPicks, layeredPick, shownOwnPicks, suggestionHolds, switchedPicks, type OwnPicks } from '../start/coordinatorSuggestion';
import { menuPick, proposalPick } from '../start/firstStart';
import { keepSpawnChecks } from '../start/spawnChecks';
import { HostedStartNotes, useHostedStart } from '../start/HostedStartComposer';
import {
  needsAutoClick, PermissionLine, permissionPick, permissionTarget, usePermissionView,
} from '../start/PermissionLine';
import type { AnswerAsk } from '../start/ProposalStart';
import { DEFAULT_START_PICK, keepClaudeAlias, resolveClaudeAlias, startEffortLevels, StartPicks, SuggestedTag, useOpeningPick, type StartCatalog } from '../start/StartPicks';
import type { ShownChecks } from '../start/useHostedPreflight';
import { branchRefusalRetries } from '../start/startEndWords';
import { beginFirstStart, type StartRun } from '../start/startRecord';
import { useBranchLine } from '../start/useBranchLine';
import { startTodo, useTodoStartPhase } from '../start/todoStart';
import { useStartPrefill } from '../start/useStartPrefill';
import { patchWorkItem } from '../workItems';
import { StartRequestError } from '../start/startRequest';
import { NameFirstAgentContext } from './firstAgentName';
import { openingKind, type InboxWorkItem } from './inboxModel';
import { REOPEN_WAIT_MS, reopenedSince, type AwaitedReopen } from './startCardReopen';
import { isSuggestedRepository, StartCardRepositories, useStartCardRepositories } from './StartCardRepositories';
import './prepared-start-card.css';

/* Whether `ask` is a new work item's own first start, open with no go and no
   failed launch: the card that waits for the user's Start. The sidecar
   reopens it for an edit of the work item (EDIT_REOPEN_REASONS):
   "work_kind_changed" when its kind changes, as the card's own Start does
   before its go, and "repositories_changed" when its repositories do. It
   stays this card. A reopened ask after a failed launch keeps its row, which
   says why. */
export function isPreparedStart(ask: FactoryAsk): boolean {
  const { proposal } = ask;
  const reopened = ask.launch_failure_reason ?? null;
  return ask.state === 'open' && ask.kind === 'next_agent' && !ask.handoff && proposal != null
    && proposal.flow_agent === firstAgentFor(proposal.work_kind ?? null)
    && proposal.proposed_by_session_id === null && (reopened === null || isEditReopenReason(reopened))
    && hasOpeningSequence(ask.opened_seq);
}

/* The kind menu's value for no kind: Plan picks one as it hands off. */
const NO_KIND = 'no-kind';
/* The waiting pick where no terminal tab runs, one object across renders. */
const SERVICE_START_PICK: FactoryStartPick = { ...DEFAULT_START_PICK, harness: 'codex_engine' };
/* Only the Start box makes a Fix my PR work item. */
const CARD_KINDS = WORK_KINDS.filter(kind => kind !== 'pr_fix');

interface CardPicks extends OwnPicks {
  readonly kind?: WorkKind | null;
  readonly pick?: FactoryStartPick;
  /* The user picked `pick`'s harness and sign-in, in the Start box or with a
     change of any pick here. */
  readonly harness?: boolean;
  /* The harness the user picked, in the Start box or with a switch here,
     whose own row the card reads, as the box reads the row of the harness it
     shows. */
  readonly rowHarness?: StartHarness;
}

/* The picks the user made in the Start box, from the card's proposal. */
function startBoxPicks(ask: FactoryAsk | null): CardPicks {
  const proposal = ask?.proposal;
  const own = proposal?.own_picks;
  if (!proposal || !own) return {};
  const pick = proposalPick(proposal);
  return { ...own, pick, ...(own.harness && { rowHarness: pick.harness ?? 'claude_code' }) };
}

/* Whether `ask` is the reopen a card's Start waits for: its own ask, opened
   again for an edit since the card began to wait, on the kind it waits for. */
function isAwaitedReopen(ask: FactoryAsk, awaited: AwaitedReopen): boolean {
  return reopenedSince(ask, awaited.ask) && isEditReopenReason(ask.launch_failure_reason)
    && (ask.proposal?.work_kind ?? null) === awaited.kind;
}

/* The opening the page last drew the card on, while its ask is closed for an
   edit the card doesn't wait for, as the coordinator's pick of repositories.
   The Inbox keeps each closed opening of the ask as its own row, so the card
   stays only while an edit closed the drawn opening and every later one. */
export function closedForEdit(asks: readonly FactoryAsk[], drawn: FactoryAsk | null): FactoryAsk | undefined {
  if (!drawn || !hasOpeningSequence(drawn.opened_seq)) return undefined;
  const from = drawn.opened_seq;
  const openings = asks.filter(row => row.ask_id === drawn.ask_id && hasOpeningSequence(row.opened_seq) && row.opened_seq >= from);
  return openings.length > 0 && openings.every(row => row.state === 'withdrawn' && isEditReopenReason(row.withdrawal_reason)) ? drawn : undefined;
}

/* The opening a card keeps between the close and the reopen it waits for,
   which the sidecar writes together and the window draws one at a time.
   None once the ask reopened, or closed for any reason but an edit of the
   card, as when another window started it. */
export function openingBetween(asks: readonly FactoryAsk[], awaited: AwaitedReopen | null): FactoryAsk | undefined {
  if (!awaited || awaited.arrived) return undefined;
  const { ask } = awaited;
  return asks.some(row => row.ask_id === ask.ask_id && !(row.state === 'withdrawn' && isEditReopenReason(row.withdrawal_reason)))
    ? undefined : ask;
}

/* The go that waits for the ask to reopen, on the kind the Start sets or
   after an answer the reopen beat. `fail` ends the Start with `cause`;
   `reopened` keeps the card for the ask that reopened on another kind. */
interface HeldGo {
  readonly awaited: AwaitedReopen;
  readonly send: (reopened: FactoryAsk) => void;
  readonly fail: (cause: unknown, reopened: boolean) => void;
}

/* What the coordinator noted for Plan, folded until the user opens it, with a
   line that says whose words they are. */
function CoordinatorNotes({ notes }: { notes: string }) {
  const { t } = useTranslation('factoryInbox');
  return <Collapsible variant="compact" chevron="right" title={t('workItemPage.startCard.notes')} className="factory-wi-prepared__coordinator"
    triggerClassName="w-fit flex-row-reverse justify-end gap-1.5" panelClassName="pt-0.5">
    <div className="factory-wi-prepared__coordinator-text">
      <AskText text={notes} headingShift={3} />
      <p>{t('workItemPage.startCard.notesReading')}</p>
    </div>
  </Collapsible>;
}

/* What the card reads of its work item or to-do. */
export type StartCardItem = Pick<InboxWorkItem,
  'id' | 'project_id' | 'title' | 'notes_page_id' | 'mode' | 'work_kind' | 'suggestion' | 'coordinator_notes' | 'repositories'>;

export function PreparedStartCard({ ask, item, source, workItemMode, live, revealed = false, onAwaitReopen, onAnswer, onOutcome, models, modelMeta }: StartCatalog & {
  /* Null on a to-do, whose Start opens it. */
  ask: FactoryAsk | null;
  item: StartCardItem;
  /* Where a to-do came from, under the foot's line. */
  source?: ReactNode;
  /* The work item's mode: in Auto, the foot holds the Auto line, and the
     agent's permission line names it. */
  workItemMode?: WorkItemMode;
  /* The Inbox's stream runs, so an answer can go. */
  live: boolean;
  /* The notification the user opened the page from names this ask, so the
     card scrolls into view. */
  revealed?: boolean;
  /* The reopen this card's Start or its change of repositories waits for,
     and null when no reopen comes. The page keeps the card until that
     opening and for it, since a card that leaves drops its Start, its open
     list and the refusal it shows. */
  onAwaitReopen: (awaited: AwaitedReopen | null) => void;
  onAnswer: AnswerAsk;
  /* The launch's result, which opens the agent's page once it starts. */
  onOutcome?: (result: LaunchResult) => void;
}) {
  const { t } = useTranslation('factoryInbox');
  const { t: factory } = useTranslation('factory');
  const { t: writer } = useTranslation('factoryLibrary');
  const kindTagId = useId();
  const suggestion = item.suggestion ?? null;
  const [own, setOwn] = useState<CardPicks>(() => startBoxPicks(ask));
  const held = useRef<HeldGo | null>(null);
  const run = useRef<StartRun | null>(null);
  /* A change of harness waits for Codex's models, and Start waits for it. */
  const [switching, setSwitching] = useState(false);
  const [foot, setFoot] = useState<HTMLElement | null>(null);
  const keysOut = useKeysGiveWay(foot);
  /* A kind picked in the Start box stays; with none, the suggested kind takes its place until the user picks one here. */
  const kind = own.kind !== undefined ? own.kind : openingKind(item);
  const suggestedKind = item.work_kind === null && own.kind === undefined ? kind : null;
  /* PR review and Fix my PR start their own agents, whose name and checks the card shows. */
  const flowAgent = firstAgentFor(kind);
  /* The page's stage row names the same agent, through a kind the user picks here. */
  const nameFirstAgent = useContext(NameFirstAgentContext);
  useEffect(() => {
    nameFirstAgent(flowAgent);
    return () => nameFirstAgent(null);
  }, [nameFirstAgent, flowAgent]);
  /* Fix my PR's PR sets its kind and its repository. */
  const fixed = item.work_kind === 'pr_fix';
  const agent = writer('writers.' + flowAgent);
  const claude = factoryLaunch.supportsHostedClaude();
  const engine = factoryLaunch.supportsEngine?.() === true;
  const prefill = useStartPrefill(item.project_id, kind, own.rowHarness ?? (engine ? undefined : 'claude_code'), { serviceOnly: engine && !claude });
  const row = prefill.opening;
  const levelsFor = (pick: FactoryStartPick) => startEffortLevels(pick, modelMeta);
  /* A recommended row shows as this card's menus offer it, as in the Start box. */
  const claudeMode = own.harness && own.pick ? own.pick.launch_mode : row?.prefill.launch_mode;
  const rowPick: FactoryStartPick | null = useOpeningPick(row ? {
    ...(row.prefill.harness !== 'claude_code' && { harness: row.prefill.harness }),
    ...(row.prefill.harness === 'claude_code' && claudeMode === 'mindshub' && { launch_mode: 'mindshub' as const }),
    model: row.model_alias ?? row.prefill.model, effort: row.prefill.effort, ultracode: row.prefill.ultracode,
  } : null, row?.prefill_source, { models, modelMeta });
  /* The row, the suggestion over it, then the picks the user made in the
     Start box or here: a harness of the user's own takes the user's whole
     pick, and on the row's harness the user's own login or MindsHub wins, as
     in the Start box. */
  let selectedPick: FactoryStartPick | null = null;
  if (rowPick) {
    const userPick = own.pick;
    selectedPick = userPick && own.harness && (userPick.harness ?? 'claude_code') !== (rowPick.harness ?? 'claude_code')
      ? userPick : layeredPick(rowPick, suggestion, userPick && heldPicks(rowPick, own, userPick), userPick, levelsFor);
  }
  const pick = selectedPick && resolveClaudeAlias(selectedPick, { models, modelMeta }, row?.prefill.model);
  /* The permission line for the picked harness, which says how the work
     item's Mode starts the agent. It shows while the card knows the Mode, or
     while a settings file stops Start. */
  const harness = pick?.harness ?? 'claude_code';
  const { view: permission } = usePermissionView(pick && permissionTarget(ask ?? {}, harness, pick.launch_mode, item.project_id), ask?.agent_folder);
  /* A settings file the reading names as unknown stops the launch after the
     branch and worktree exist, so Start stays off until it reads again. */
  const settingsStop = permission?.kind === 'reading' && settingsStopStart(permission.reading);
  const permissionShown = settingsStop || workItemMode !== undefined;
  const autoClick = pick !== null && needsAutoClick(pick, ask ?? undefined);
  const goPick = pick && permissionPick(pick, ask?.permission);
  const repositories = useStartCardRepositories({ item, ask, agent, fixed, needsBranch: makesBranch(flowAgent, kind), onAwaitReopen });
  /* The to-do's Start, which this card or an earlier one of the to-do began. */
  const starting = useTodoStartPhase(item.id) !== null;
  /* Fix my PR's Review takes the PR's branch. No other first agent makes one. */
  const branch = useBranchLine(item.id, flowAgent, kind);
  /* The checks every next-agent Start reads, for the picks and kind the
     card shows. Until the kind's row answers, the card shows no picks and
     Start stays off, and where no terminal tab runs, the waiting pick is one
     that can, so the card refuses no pick that nobody made. */
  const start = useHostedStart({
    projectId: item.project_id, flowAgent, workKind: kind,
    repositories: ask ? repositories.asked : repositories.chosen.length > 0 ? repositories.chosen : undefined,
    agentFolder: ask?.agent_folder ?? null, pick: goPick ?? (engine && !claude ? SERVICE_START_PICK : DEFAULT_START_PICK), modelMeta, ready: live && goPick !== null,
    startOff: settingsStop || switching || starting || branch.startOff || repositories.unread || repositories.blocksStart,
    failureMessage: t('workItemPage.startCard.failed', { agent }), onStart: go,
    onBegin: ask && hasOpeningSequence(ask.opened_seq) && branch.active ? (chosen, accepted) => {
      run.current = beginFirstStart({ ask_id: ask.ask_id, opened_seq: ask.opened_seq!, store_epoch: ask.storeEpoch, work_item_id: item.id, agent: flowAgent,
        pick: menuPick(chosen), own_pick: false, accepted });
      return run.current;
    } : undefined,
  });
  const shownPick = goPick && start.shownPick;
  const suggested = suggestion && rowPick && shownPick ? suggestionHolds(shownPick, rowPick, suggestion, levelsFor) : null;
  /* A pick of the user's own is no suggestion, even where the two are equal. */
  const kept = own.pick && shownPick ? shownOwnPicks(shownPick, own, own.pick, levelsFor) : undefined;
  const holds = suggested && { model: suggested.model && !kept?.model, effort: suggested.effort && !kept?.effort };
  const kindTagged = suggestedKind !== null && kind === suggestedKind;
  const suggestedRepositories = suggestion?.repositories ?? [];
  const suggests = kindTagged || Boolean(holds?.model) || Boolean(holds?.effort)
    || repositories.chosen.some(repository => isSuggestedRepository(repository, suggestedRepositories));
  /* A to-do's first ask waits on the user, as every first start's does. */
  const tag = ask ? autoTagKind(ask, workItemMode) : workItemMode === 'auto' ? 'waits' : null;
  const busy = start.busy || starting;

  /* The Start useHostedStart sends once the checks allow it, on the kind and
     repositories the card showed at the click. An edit can reopen the ask
     while the answer is on its way, as the coordinator's pick of repositories
     does, which the sidecar refuses as `ask_reopened`: the card reads its ask
     again, and the same Start goes to the new opening once. */
  async function go(chosen: FactoryStartPick, memory: MemoryLevel | null, signal: AbortSignal, _action: unknown,
    shownChecks: ShownChecks, codexCheckouts?: readonly CodexCheckout[]): Promise<LaunchResult | null> {
    if (!ask) {
      const ownPicks = { harness: own.harness === true || kept?.model === true, model: kept?.model === true, effort: kept?.effort === true };
      const { askId, result } = await startTodo({
        item, kind, pick: chosen, ownPicks: ownPicks.harness || ownPicks.effort ? ownPicks : undefined, memoryLevel: memory,
        repositories: repositories.unsaved, shownRepositories: repositories.shown,
        answer: (askId, openedSeq) => onAnswer(askId, { decision: 'start', opened_seq: openedSeq, pick: chosen, memory_level: memory }, shownChecks,
          undefined, undefined, codexCheckouts, { workItemId: item.id }),
      });
      return finished(askId, result);
    }
    /* The trailing arguments go only when set, as the next-agent card sends them. */
    const trailing: [BranchTarget?, WorktreeTarget?, (readonly CodexCheckout[])?] = codexCheckouts
      ? [branch.target, undefined, codexCheckouts] : branch.target ? [branch.target] : [];
    const send = (target: FactoryAsk) => {
      const body: LaunchAnswer = { decision: 'start', opened_seq: target.opened_seq!, pick: chosen, memory_level: memory };
      run.current?.asks(body);
      return onAnswer(target.ask_id, body, shownChecks, ...trailing);
    };
    branch.clearRefusal();
    let target = await onShownPicks(await repositories.settled(ask, signal), signal);
    let result: void | LaunchResult;
    try {
      result = await send(target);
    } catch (cause) {
      if (!isAskReopened(cause)) throw cause;
      target = await onShownPicks(await nextOpening(target, signal), signal);
      try {
        result = await send(target);
      } catch (again) {
        throw isAskReopened(again) ? new StartRequestError(factory('startBox.proposalChanged')) : again;
      }
    }
    return finished(target.ask_id, result);
  }

  function finished(askId: string, result: void | LaunchResult): LaunchResult | null {
    if (!result) return null;
    if (!result.ok && result.refusal.code === 'branch_refused') branch.refused(result.refusal.refusal);
    /* The ask the sidecar reopens for a failed spawn shows as its row, which
       shows the checks a Codex tab's spawn refused, or Anton's refusal, and
       holds Start until a Retry, as after any next-agent card's go. */
    keepSpawnChecks(askId, result);
    onOutcome?.(result);
    return result;
  }

  /* `current` while it is on the kind and repositories the card showed at the
     click, else the ask once it reopened on them. "Plan decides" clears a kind
     the ask holds. An ask already on the kind, as when another window saved it
     first, reopens for no save, so the go goes to it. */
  async function onShownPicks(current: FactoryAsk, signal: AbortSignal): Promise<FactoryAsk> {
    let target = current;
    if ((target.proposal?.work_kind ?? null) !== kind) {
      const reopened = reopenedAsk({ ask: target, kind }, signal);
      /* After a failed patch nothing awaits the wait, so its end must not
         surface as an unhandled rejection. */
      void reopened.catch(() => undefined);
      try {
        await patchWorkItem(item.id, { work_kind: kind });
      } catch (cause) {
        held.current?.fail(cause, false);
        throw cause;
      }
      target = await inTime(reopened, t('workItemPage.startCard.noReopen'));
    }
    return repositories.holding(target, signal);
  }

  /* The opening after `refused`: the one the card already drew, or the next
     one the window reads. */
  async function nextOpening(refused: FactoryAsk, signal: AbortSignal): Promise<FactoryAsk> {
    const drawn = await repositories.settled(refused, signal);
    if (reopenedSince(drawn, refused)) return drawn;
    return inTime(reopenedAsk({ ask: refused, kind: refused.proposal?.work_kind ?? null }, signal), factory('startBox.proposalChanged'));
  }

  /* The reopened ask, or the Start's end with `message` once REOPEN_WAIT_MS
     passed without it. */
  async function inTime(reopened: Promise<FactoryAsk>, message: string): Promise<FactoryAsk> {
    const late = setTimeout(() => held.current?.fail(new StartRequestError(message), false), REOPEN_WAIT_MS);
    try {
      return await reopened;
    } finally {
      clearTimeout(late);
    }
  }

  /* The ask once it reopens as `awaited`, or the end of the card's Start:
     its abort, or a fail. The wait ends once, and tells the page whether to
     keep the card for the reopened ask. */
  function reopenedAsk(awaited: AwaitedReopen, signal: AbortSignal): Promise<FactoryAsk> {
    return new Promise((resolve, reject) => {
      function end(next: AwaitedReopen | null) {
        held.current = null;
        signal.removeEventListener('abort', abort);
        onAwaitReopen(next);
      }
      function abort() {
        end(null);
        reject(signal.reason);
      }
      held.current = {
        awaited,
        send: target => { end({ ...awaited, arrived: true }); resolve(target); },
        fail: (cause, reopened) => { end(reopened ? { ...awaited, arrived: true } : null); reject(cause); },
      };
      onAwaitReopen(awaited);
      signal.addEventListener('abort', abort, { once: true });
    });
  }

  /* The ask reopened on the kind the click set: the held go goes to it. An
     ask that reopened on another kind, as when another window changed it
     since, ends the Start. The card then shows the work item's kind and
     names it. */
  const sendHeld = useEffectEvent((target: FactoryAsk) => {
    const waiting = held.current;
    if (!waiting || !reopenedSince(target, waiting.awaited.ask)) return;
    if (isAwaitedReopen(target, waiting.awaited)) {
      waiting.send(target);
      return;
    }
    const changed = target.proposal?.work_kind ?? null;
    /* The coordinator's pick of repositories reopened it first, still on the
       kind it had, so the reopen on the kind this Start saved is yet to come. */
    if (changed === (waiting.awaited.ask.proposal?.work_kind ?? null) && target.launch_failure_reason !== KIND_CHANGED_REOPEN) return;
    setOwn(current => ({ ...current, kind: undefined }));
    waiting.fail(new StartRequestError(changed ? t('workItemPage.startCard.kindChanged', { kind: factory('startBox.kindLabels.' + changed) })
      : t('workItemPage.startCard.kindCleared')), true);
  });
  useEffect(() => { if (ask) sendHeld(ask); }, [ask]);

  function changePick(next: FactoryStartPick) {
    if (!shownPick) return;
    const switched = (next.harness ?? 'claude_code') !== harness;
    const changed = menuPick(keepClaudeAlias(selectedPick, shownPick, next));
    if (!switched && (next.launch_mode ?? 'own_login') !== (shownPick.launch_mode ?? 'own_login')) {
      setOwn(current => ({ ...current, harness: true, pick: changed }));
      return;
    }
    setOwn(current => ({ kind: current.kind, rowHarness: switched ? next.harness ?? 'claude_code' : current.rowHarness, harness: true, pick: changed,
      ...(switched ? switchedPicks(next) : changedPicks(shownPick, next, { model: current.model, effort: current.effort })) }));
  }

  const card = useRef<HTMLElement>(null);
  useEffect(() => { if (revealed) card.current?.scrollIntoView?.({ block: 'nearest' }); }, [revealed]);
  /* A menu or a dialog the card opened draws outside it, so its keys, which
     React bubbles here, start nothing. */
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!isRowStartKey(event) || !(event.target instanceof Node) || !card.current?.contains(event.target)) return;
    event.preventDefault();
    void start.submit();
  }

  /* The key handler sits on a presentation wrapper that draws no box, as the
     stage row's does, so the card keeps its role and takes the focus. */
  return <div role="presentation" className="contents" onKeyDown={onKeyDown}><section ref={card} className="factory-wi-prepared" tabIndex={-1}
    data-factory-first-agent={item.id} aria-label={agent} {...(ask && askIdentity(ask))}>
    <div>
      <h3 className="factory-wi-prepared__name">{agent}</h3>
      <p className="factory-wi-prepared__reason">{suggestion?.reason || t('workItemPage.startCard.does.' + flowAgent)}</p>
      {flowAgent === 'start_work' && item.coordinator_notes && <CoordinatorNotes notes={item.coordinator_notes} />}
    </div>
    <div className="factory-wi-prepared__rows">
      <span className="factory-wi-prepared__label" aria-hidden>{t('workItemPage.startCard.kind')}</span>
      <div className="factory-wi-prepared__picks">
        {fixed ? <span className="factory-wi-prepared__fixed">{factory('startBox.kindLabels.pr_fix')}</span>
          : <Select variant="pill" size="sm" showLabel={false} value={kind ?? NO_KIND} disabled={busy}
            ariaLabel={factory('startBox.kind')} aria-describedby={kindTagged ? kindTagId : undefined}
            trailing={kindTagged ? <SuggestedTag /> : undefined} menuMinWidth={200} menuLabel={factory('startBox.kind')}
            onValueChange={value => setOwn(current => ({ ...current, kind: value === NO_KIND ? null : CARD_KINDS.find(entry => entry === value) ?? null }))}
            options={[{ value: NO_KIND, label: factory('startBox.noKind') },
              ...CARD_KINDS.map(entry => ({ value: entry, label: factory('startBox.kindLabels.' + entry) }))]} />}
        {kindTagged && <span id={kindTagId} hidden>{factory('startBox.suggested')}</span>}
      </div>
      {!repositories.unread && <>
        <span className="factory-wi-prepared__label" aria-hidden>{t('workItemPage.startCard.repositories.label')}</span>
        <StartCardRepositories projectId={item.project_id} edits={repositories} suggested={suggestedRepositories} disabled={busy} />
      </>}
      <span className="factory-wi-prepared__label">{factory('startBox.runsOn')}</span>
      <div className="factory-wi-prepared__picks">
        {shownPick && <StartPicks agent={agent} pick={shownPick} onChange={changePick} onSwitching={setSwitching} supported={claude}
          engineSupported={engine} disabled={busy} flexibleUltracode={start.flexibleUltracode} models={models} modelMeta={modelMeta}
          coordinatorTags={holds ?? undefined} />}
      </div>
    </div>
    {/* The branch line where the start makes or takes a branch, the permission line while the card knows the Mode or a
        settings file stops Start, and any note that warns or blocks Start. */}
    <div className="factory-wi-prepared__notes">
      {/* While the stream is down, the page says Factory is reconnecting. */}
      {prefill.failed && live && <p role="alert" className="factory-start__picks-failed">{factory('startBox.prefillUnavailable')}{' '}
        <Button variant="link" onClick={prefill.retry}>{factory('startBox.retry')}</Button></p>}
      {repositories.blocksStart && <p role="note">{factory('worktree.refused.noRepository')}</p>}
      {repositories.error && <p role="alert">{repositories.error}</p>}
      {autoClick && <p role="note">{factory('launch.refusals.go_auto_skips_asks')}</p>}
      {branch.active && <BranchLine line={branch} agent={agent} projectId={item.project_id} launching={busy} />}
      {permission && permissionShown && <PermissionLine view={permission} flowAgent={flowAgent} agent={agent} workItemMode={workItemMode}
        model={goPick?.model} />}
      <HostedStartNotes start={start} agent={agent} />
    </div>
    <div ref={setFoot} className="factory-wi-prepared__foot" data-keys-out={keysOut ? '' : undefined}>
      <div className="factory-wi-prepared__line">
        {suggests && <span>{factory('handoff.suggests', { agent: writer('writers.coordinator') })}</span>}
        {source}
      </div>
      {tag && <AutoTag kind={tag} />}
      <Button size="sm" variant="primary" disabled={!start.canStart} aria-busy={busy || undefined} aria-keyshortcuts={shortcutAria('Enter')}
        onClick={() => { void start.submit(); }}>
        {factory(branchRefusalRetries(branch.refusal) ? 'asks.rows.retry' : start.gate === 'warned' ? 'launch.startAnyway' : 'startBox.start')}<kbd aria-hidden="true" className="ml-1.5 text-xs opacity-75">{shortcut('↵')}</kbd>
      </Button>
    </div>
  </section></div>;
}
