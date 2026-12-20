/*
 * Start work's card on a work item whose Start the project's coordinator
 * prepares: the Start box created the Draft and opened Start work's Next
 * agent ask with no go, and Start work starts only on the user's Start here.
 * The card opens on the picks the user made in the Start box, which the
 * ask's proposal names (`own_picks`). Every other pick opens on the kind's
 * row, the kind the user picked in the Start box or else the one the
 * coordinator suggested, with each suggested pick in its place and a
 * "Suggested" tag on it, under "<coordinator> suggests these picks". A pick
 * of the user's own carries no tag. With no suggestion, as with "Suggest
 * each agent's picks" off, the card shows no tag and no line. The user can
 * change any pick.
 *
 * Start reads what every next-agent Start reads before its go
 * (useHostedStart): the Project's repositories, the launch checks and the
 * agent's skill preview, for the kind the card shows. Under the picks, the
 * card shows each blocker as the next-agent card does (HostedStartNotes),
 * and Start stays off while one blocks; a warning turns Start into Start
 * anyway. The permission line shows there too, as the next-agent card words
 * it (PermissionLine). A Claude Code agent's line names the mode its work
 * item's Mode starts it in, while the card knows the Mode. A Codex agent's
 * line shows only while it warns that the Inbox gets no asks from the agent,
 * with "Ask in the Inbox for this agent" beside the warning. Either line
 * names a settings file that keeps Start off. A "Claude · MindsHub" pick
 * also says when Auto can't start it. A Claude Code pick carries no
 * ask_first, since the sidecar sets the agent's permission mode from the
 * work item's Mode at the go, and a Codex pick carries it only while its
 * line shows and the user turned it on. The go goes through the
 * Inbox's answer, the next-agent Start every card uses, with the checks it
 * showed. A kind other than the work item's, or no kind where the work item
 * holds one, is set first, which reopens the ask on that kind or with none,
 * and the go goes to the reopened ask. A go whose launch fails leaves the
 * checks a Codex tab's spawn refused, or Anton's refusal, for the reopened
 * ask's row. In an Auto work item, the head shows the Auto line beside
 * Start, where the ask's row shows it beside its buttons (AutoTag). It reads
 * the ask's `auto` field, which the sidecar leaves empty on a first start,
 * so the card says "Waits on you".
 *
 * Its last row lists the work item's repositories, which the user can change
 * before Start (StartCardRepositories). Each change saves at once, which
 * reopens the ask with the new ones, and a Start clicked meanwhile goes to
 * the reopened ask. With no repository left, Start stays off.
 */
import { useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import {
  WORK_KINDS, isEditReopenReason, type FactoryStartPick, type FlowAgent, type MemoryLevel, type StartHarness, type WorkItemMode, type WorkKind,
} from '../../../../shared/factory-contract';
import type { CodexCheckout, LaunchAnswer, LaunchResult } from '../../../../shared/factory-launch';
import { settingsStopStart } from '../../../../shared/factory-permission';
import { factoryLaunch } from '../../../platform/host';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import Select from '../../components/ui/Select';
import { AutoTag, autoTagKind } from '../asks/AutoTag';
import type { FactoryAsk } from '../asks/types';
import { hasOpeningSequence } from '../asks/types';
import { changedPicks, heldPicks, layeredPick, shownOwnPicks, suggestionHolds, switchedPicks, type OwnPicks } from '../start/coordinatorSuggestion';
import { menuPick, proposalPick } from '../start/firstStart';
import { keepSpawnChecks } from '../start/spawnChecks';
import { HostedStartNotes, useHostedStart } from '../start/HostedStartComposer';
import {
  needsAutoClick, PermissionLine, permissionPick, permissionTarget, permissionWarns, useAskFirst, usePermissionView,
} from '../start/PermissionLine';
import type { AnswerAsk } from '../start/ProposalStart';
import { DEFAULT_START_PICK, startEffortLevels, StartPicks, SuggestedTag, useOpeningPick, type StartCatalog } from '../start/StartPicks';
import type { ShownChecks } from '../start/useHostedPreflight';
import { useStartPrefill } from '../start/useStartPrefill';
import { patchWorkItem } from '../workItems';
import { StartRequestError } from '../start/startRequest';
import type { InboxWorkItem } from './inboxModel';
import { REOPEN_WAIT_MS, reopenedSince, type AwaitedReopen } from './startCardReopen';
import { StartCardRepositories, useStartCardRepositories } from './StartCardRepositories';
import './prepared-start-card.css';

/* Whether `ask` is the Start box's own first start of Start work, open with
   no go and no failed launch: the card the coordinator's preparation leaves
   waiting. The sidecar reopens it for an edit of the card
   (EDIT_REOPEN_REASONS): "work_kind_changed" when the work item's kind
   changes, as the card's own Start does before its go, and
   "repositories_changed" when its repositories do. It stays this card. A
   reopened ask after a failed launch keeps its row, which says why. */
export function isPreparedStart(ask: FactoryAsk): boolean {
  const { proposal } = ask;
  const reopened = ask.launch_failure_reason ?? null;
  return ask.state === 'open' && ask.kind === 'next_agent' && !ask.handoff && proposal?.flow_agent === 'start_work'
    && proposal.proposed_by_session_id === null && (reopened === null || isEditReopenReason(reopened))
    && hasOpeningSequence(ask.opened_seq);
}

/* The kind menu's value for no kind: Start work picks one as it hands off. */
const NO_KIND = 'no-kind';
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
function startBoxPicks({ proposal }: FactoryAsk): CardPicks {
  const own = proposal?.own_picks;
  if (!proposal || !own) return {};
  const pick = proposalPick(proposal);
  return { ...own, pick, ...(own.harness && { rowHarness: pick.harness ?? 'claude_code' }) };
}

/* Whether `ask` is the card's own ask reopened for an edit of the card
   since the card began to wait, on any kind: the card stays for it, and
   says so when the kind isn't the one the click set. A reopen after a
   failed launch keeps its row, as in isPreparedStart. */
export function isEditReopen(ask: FactoryAsk, awaited: AwaitedReopen): boolean {
  return reopenedSince(ask, awaited.ask) && isEditReopenReason(ask.launch_failure_reason);
}

/* Whether `ask` is the reopen a card's Start waits for, whichever agent the
   kind starts: PR review's card reopens for the PR review agent. */
export function isAwaitedReopen(ask: FactoryAsk, awaited: AwaitedReopen): boolean {
  return isEditReopen(ask, awaited) && (ask.proposal?.work_kind ?? null) === awaited.kind;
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

/* The go a kind change waits to send once the ask reopens on that kind, or
   with none. `fail` ends the Start with `cause`; `reopened` keeps the card
   for the ask that reopened on another kind. */
interface HeldGo {
  readonly awaited: AwaitedReopen;
  readonly send: (reopened: FactoryAsk) => void;
  readonly fail: (cause: unknown, reopened: boolean) => void;
}

export function PreparedStartCard({ ask, item, workItemMode, live, revealed = false, onAwaitReopen, onAnswer, onOutcome, models, modelMeta }: StartCatalog & {
  ask: FactoryAsk;
  item: Pick<InboxWorkItem, 'id' | 'project_id' | 'work_kind' | 'suggestion' | 'repositories'>;
  /* The work item's mode: in Auto, the head ends with the Auto line, and a
     Claude Code agent's permission line names it. */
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
  /* The launch's result, which opens Start work's page once it starts. */
  onOutcome?: (result: LaunchResult) => void;
}) {
  const { t } = useTranslation('factoryInbox');
  const { t: factory } = useTranslation('factory');
  const { t: writer } = useTranslation('factoryLibrary');
  const kindTagId = useId();
  const suggestion = item.suggestion ?? null;
  const [own, setOwn] = useState<CardPicks>(() => startBoxPicks(ask));
  const held = useRef<HeldGo | null>(null);
  /* A change of harness waits for Codex's models, and Start waits for it. */
  const [switching, setSwitching] = useState(false);
  /* A kind picked in the Start box stays; with none, the suggested kind takes its place until the user picks one here. */
  const suggestedKind = item.work_kind === null && own.kind === undefined ? suggestion?.work_kind ?? null : null;
  const kind = own.kind !== undefined ? own.kind : item.work_kind ?? suggestedKind;
  /* PR review starts its own agent, whose name and checks the card shows. */
  const flowAgent: FlowAgent = kind === 'pr_review' ? 'pr_review' : 'start_work';
  const agent = writer('writers.' + flowAgent);
  const claude = factoryLaunch.supportsHostedClaude();
  const engine = factoryLaunch.supportsEngine?.() === true;
  const row = useStartPrefill(item.project_id, kind, own.rowHarness ?? (engine ? undefined : 'claude_code'), { serviceOnly: engine && !claude }).opening;
  const levelsFor = (pick: FactoryStartPick) => startEffortLevels(pick, modelMeta);
  /* A recommended row shows as this card's menus offer it, as in the Start box. */
  const rowPick: FactoryStartPick | null = useOpeningPick(row ? {
    ...(row.prefill.harness !== 'claude_code' && { harness: row.prefill.harness }),
    ...(row.prefill.harness === 'claude_code' && row.prefill.launch_mode === 'mindshub' && { launch_mode: 'mindshub' as const }),
    model: row.prefill.model, effort: row.prefill.effort, ultracode: row.prefill.ultracode,
  } : null, row?.prefill_source, { models, modelMeta });
  /* The row, the suggestion over it, then the picks the user made in the
     Start box or here: a harness of the user's own takes the user's whole
     pick, and on the row's harness the user's own login or MindsHub wins, as
     in the Start box. */
  let pick: FactoryStartPick | null = null;
  if (rowPick) {
    const userPick = own.pick;
    pick = layeredPick(rowPick, suggestion, userPick && heldPicks(rowPick, own, userPick), userPick, levelsFor);
    if (userPick && own.harness) {
      pick = (userPick.harness ?? 'claude_code') === (rowPick.harness ?? 'claude_code')
        ? menuPick({ ...pick, launch_mode: userPick.launch_mode }) : userPick;
    }
  }
  /* The permission line for the picked harness: a Claude Code agent's names
     the mode the work item's Mode starts it in, while the card knows the
     Mode, and a Codex agent's shows only while it warns. Either shows while
     a settings file stops Start. */
  const harness = pick?.harness ?? 'claude_code';
  const { askFirst, keepAskFirst, forgetAskFirst } = useAskFirst(harness);
  const { view: permission } = usePermissionView(pick && permissionTarget(ask, harness, pick.launch_mode, item.project_id), ask.agent_folder);
  /* A settings file the reading names as unknown stops the launch after the
     branch and worktree exist, so Start stays off until it reads again. */
  const settingsStop = permission?.kind === 'reading' && settingsStopStart(permission.reading);
  const namesMode = permission?.kind === 'reading' && permission.reading.harness === 'claude_code' && workItemMode !== undefined;
  const permissionShown = permission !== null && (permissionWarns(permission) || settingsStop || namesMode);
  const autoClick = pick !== null && needsAutoClick(pick, ask);
  /* "Ask in the Inbox for this agent" goes as the user set it only while
     its line shows. A Claude Code agent's line offers none: its work item's
     Mode sets its permission mode at the go. */
  const goPick = pick && permissionPick(pick, permissionShown && askFirst, ask.permission);
  const repositories = useStartCardRepositories({ item, ask, agent, onAwaitReopen });
  /* The checks every next-agent Start reads, for the picks and kind the
     card shows. Until the kind's row answers, the card shows no picks and
     Start stays off. */
  const start = useHostedStart({
    projectId: item.project_id, flowAgent, workKind: kind, repositories: ask.proposal?.repositories,
    agentFolder: ask.agent_folder ?? null, pick: goPick ?? DEFAULT_START_PICK, modelMeta, ready: live && goPick !== null,
    startOff: settingsStop || switching || repositories.unread || repositories.blocksStart, failureMessage: t('workItemPage.startCard.failed'), onStart: go,
  });
  const shownPick = goPick && start.shownPick;
  const suggested = suggestion && rowPick && shownPick ? suggestionHolds(shownPick, rowPick, suggestion, levelsFor) : null;
  /* A pick of the user's own is no suggestion, even where the two are equal. */
  const kept = own.pick && shownPick ? shownOwnPicks(shownPick, own, own.pick, levelsFor) : undefined;
  const holds = suggested && { model: suggested.model && !kept?.model, effort: suggested.effort && !kept?.effort };
  const kindTagged = suggestedKind !== null && kind === suggestedKind;
  const suggests = kindTagged || Boolean(holds?.model) || Boolean(holds?.effort);
  const tag = autoTagKind(ask, workItemMode);

  /* The Start useHostedStart sends once the checks allow it: on the ask
     that reopened on the card's kind when the kind changed, else on this
     one, once a change of repositories under way reopened it. "Plan
     decides" clears a kind the work item holds. */
  async function go(chosen: FactoryStartPick, memory: MemoryLevel | null, signal: AbortSignal, _action: unknown,
    shownChecks: ShownChecks, codexCheckouts?: readonly CodexCheckout[]): Promise<LaunchResult | null> {
    let target = await repositories.settled(signal);
    /* An ask already on the kind, as when another window saved it first,
       reopens for no save, so the go goes to it. */
    if (kind !== item.work_kind && (target.proposal?.work_kind ?? null) !== kind) {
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
      const late = setTimeout(() => held.current?.fail(new StartRequestError(t('workItemPage.startCard.noReopen')), false), REOPEN_WAIT_MS);
      try {
        target = await reopened;
      } finally {
        clearTimeout(late);
      }
    }
    const body: LaunchAnswer = { decision: 'start', opened_seq: target.opened_seq!, pick: chosen, memory_level: memory };
    /* The trailing argument goes only when set, as the next-agent card sends it. */
    const result = await (codexCheckouts ? onAnswer(target.ask_id, body, shownChecks, undefined, undefined, codexCheckouts)
      : onAnswer(target.ask_id, body, shownChecks));
    if (!result) return null;
    /* The ask the sidecar reopens for a failed spawn shows as its row, which
       shows the checks a Codex tab's spawn refused, or Anton's refusal, and
       holds Start until a Retry, as after any next-agent card's go. */
    keepSpawnChecks(target.ask_id, result);
    onOutcome?.(result);
    return result;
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
    setOwn(current => ({ ...current, kind: undefined }));
    waiting.fail(new StartRequestError(changed ? t('workItemPage.startCard.kindChanged', { kind: factory('startBox.kindLabels.' + changed) })
      : t('workItemPage.startCard.kindCleared')), true);
  });
  useEffect(() => { sendHeld(ask); }, [ask]);

  function changePick(next: FactoryStartPick) {
    if (!shownPick) return;
    /* A switch of harness or launch mode drops the ask-first click, so each
       shows its own default again, as on the next-agent card. */
    const switched = (next.harness ?? 'claude_code') !== harness;
    if (switched || next.launch_mode !== shownPick.launch_mode) forgetAskFirst();
    setOwn(current => ({ kind: current.kind, rowHarness: switched ? next.harness ?? 'claude_code' : current.rowHarness, harness: true, pick: menuPick(next),
      ...(switched ? switchedPicks(next) : changedPicks(shownPick, next, { model: current.model, effort: current.effort })) }));
  }

  const card = useRef<HTMLElement>(null);
  useEffect(() => { if (revealed) card.current?.scrollIntoView?.({ block: 'nearest' }); }, [revealed]);

  return <section ref={card} className="factory-wi-prepared" aria-label={agent}>
    <div className="factory-wi-prepared__head">
      <div className="factory-wi-prepared__title">
        <h3 className="factory-wi-prepared__name">{agent}</h3>
        {suggests && suggestion && <p className="factory-wi-prepared__line">
          {factory('handoff.suggests', { agent: t('writers.coordinator', { ns: 'factoryLibrary' }) })}</p>}
      </div>
      {tag && <AutoTag kind={tag} />}
      <Button size="sm" variant="primary" disabled={!start.canStart} aria-busy={start.busy || undefined} onClick={() => { void start.submit(); }}>
        {start.gate === 'warned' ? factory('launch.startAnyway') : t('workItemPage.startCard.start')}
      </Button>
    </div>
    <div className="factory-wi-prepared__picks">
      <span className="factory-wi-prepared__label" aria-hidden>{t('workItemPage.startCard.kind')}</span>
      <Select variant="pill" size="sm" showLabel={false} value={kind ?? NO_KIND} disabled={start.busy}
        ariaLabel={factory('startBox.kind')} aria-describedby={kindTagged ? kindTagId : undefined}
        trailing={kindTagged ? <SuggestedTag /> : undefined} menuMinWidth={200} menuLabel={factory('startBox.kind')}
        onValueChange={value => setOwn(current => ({ ...current, kind: value === NO_KIND ? null : CARD_KINDS.find(entry => entry === value) ?? null }))}
        options={[{ value: NO_KIND, label: factory('startBox.noKind') },
          ...CARD_KINDS.map(entry => ({ value: entry, label: factory('startBox.kindLabels.' + entry) }))]} />
      {kindTagged && <span id={kindTagId} hidden>{factory('startBox.suggested')}</span>}
      <span className="factory-wi-prepared__label factory-wi-prepared__runs-on">{factory('startBox.runsOn')}</span>
      {shownPick && <StartPicks agent={agent} pick={shownPick} onChange={changePick} onSwitching={setSwitching} supported={claude}
        engineSupported={engine} disabled={start.busy} flexibleUltracode={start.flexibleUltracode} models={models} modelMeta={modelMeta}
        coordinatorTags={holds ?? undefined} />}
    </div>
    {repositories.shown && <StartCardRepositories edits={repositories} suggestion={suggestion} disabled={start.busy} />}
    {/* Empty, and so drawn as nothing, while nothing warns or blocks Start. */}
    <div className="factory-wi-prepared__notes">
      {repositories.blocksStart && <p role="note">{factory('worktree.refused.noRepository')}</p>}
      {repositories.error && <p role="alert">{repositories.error}</p>}
      {autoClick && <p role="note">{factory('launch.refusals.go_auto_skips_asks')}</p>}
      {permission && permissionShown && <PermissionLine key={permission.kind === 'engine' ? 'engine' : permission.reading.harness} view={permission}
        flowAgent={flowAgent} agent={agent} workItemMode={workItemMode} model={goPick?.model} askFirst={askFirst} onAskFirst={keepAskFirst}
        disabled={start.busy} />}
      <HostedStartNotes start={start} agent={agent} />
    </div>
  </section>;
}
