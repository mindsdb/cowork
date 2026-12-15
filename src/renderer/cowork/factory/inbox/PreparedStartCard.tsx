/*
 * Start work's card on a work item whose Start the project's coordinator
 * prepares: the Start box created the Draft and opened Start work's Next
 * agent ask with no go, and Start work starts only on the user's Start here.
 * The card opens on the kind's row, the kind the user picked in the Start
 * box or else the one the coordinator suggested, with each suggested pick in
 * its place and a "Suggested" tag on each pick that still holds the
 * suggestion, under "<coordinator> suggests these picks". With no suggestion,
 * as with "Suggest each agent's picks" off, it shows the row with no tag and
 * no line. The user can change any pick.
 *
 * Start sends the go through the Inbox's answer, the next-agent Start every
 * card uses. A kind other than the work item's is set first, which reopens
 * the ask on that kind, and the go goes to the reopened ask.
 */
import { useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import {
  WORK_KINDS, type FactoryStartPick, type WorkItemSuggestion, type WorkKind,
} from '../../../../shared/factory-contract';
import type { LaunchResult } from '../../../../shared/factory-launch';
import { factoryLaunch } from '../../../platform/host';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import Select from '../../components/ui/Select';
import type { FactoryAsk } from '../asks/types';
import { hasOpeningSequence } from '../asks/types';
import { suggestedPick, suggestionHolds } from '../start/coordinatorSuggestion';
import { startBoxPick } from '../start/firstStart';
import type { AnswerAsk } from '../start/ProposalStart';
import { startEffortLevels, StartPicks, SuggestedTag, type StartCatalog } from '../start/StartPicks';
import { useStartPrefill } from '../start/useStartPrefill';
import { patchWorkItem, type WorkItem } from '../workItems';
import './prepared-start-card.css';

/* Whether `ask` is the Start box's own first start of Start work, open with
   no go and no failed launch: the card the coordinator's preparation leaves
   waiting. A reopened ask after a failed launch keeps its row, which says
   why. */
export function isPreparedStart(ask: FactoryAsk): boolean {
  const { proposal } = ask;
  return ask.state === 'open' && ask.kind === 'next_agent' && !ask.handoff && proposal?.flow_agent === 'start_work'
    && proposal.proposed_by_session_id === null && !ask.launch_failure_reason && hasOpeningSequence(ask.opened_seq);
}

/* The kind menu's value for no kind: Start work picks one as it hands off. */
const NO_KIND = 'no-kind';
/* Only the Start box makes a Fix my PR work item. */
const CARD_KINDS = WORK_KINDS.filter(kind => kind !== 'pr_fix');

interface OwnPicks {
  readonly kind?: WorkKind | null;
  readonly pick?: FactoryStartPick;
  readonly model?: boolean;
  readonly effort?: boolean;
}

export function PreparedStartCard({ ask, item, live, onAnswer, onOutcome, models, modelMeta }: StartCatalog & {
  ask: FactoryAsk;
  item: Pick<WorkItem, 'id' | 'project_id' | 'work_kind'> & { suggestion?: WorkItemSuggestion | null };
  /* The Inbox's stream runs, so an answer can go. */
  live: boolean;
  onAnswer: AnswerAsk;
  /* The launch's result, which opens Start work's page once it starts. */
  onOutcome?: (result: LaunchResult) => void;
}) {
  const { t } = useTranslation('factoryInbox');
  const { t: factory } = useTranslation('factory');
  const { t: writer } = useTranslation('factoryLibrary');
  const kindTagId = useId();
  const suggestion = item.suggestion ?? null;
  const [own, setOwn] = useState<OwnPicks>({});
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  /* The go a kind change waits to send once the ask reopens on that kind. */
  const pending = useRef<{ readonly afterSeq: number; readonly kind: WorkKind; readonly pick: FactoryStartPick } | null>(null);
  /* A kind picked in the Start box stays; with none, the suggested kind takes its place until the user picks one here. */
  const suggestedKind = item.work_kind === null && own.kind === undefined ? suggestion?.work_kind ?? null : null;
  const kind = own.kind !== undefined ? own.kind : item.work_kind ?? suggestedKind;
  const claude = factoryLaunch.supportsHostedClaude();
  const engine = factoryLaunch.supportsEngine?.() === true;
  const row = useStartPrefill(item.project_id, kind, engine ? undefined : 'claude_code', engine && !claude).opening;
  const levelsFor = (pick: FactoryStartPick) => startEffortLevels(pick, modelMeta);
  const rowPick: FactoryStartPick | null = row ? {
    ...(row.prefill.harness !== 'claude_code' && { harness: row.prefill.harness }),
    ...(row.prefill.harness === 'claude_code' && row.prefill.launch_mode === 'mindshub' && { launch_mode: 'mindshub' as const }),
    model: row.prefill.model, effort: row.prefill.effort, ultracode: row.prefill.ultracode,
  } : null;
  /* The row, the suggestion over it, then the picks the user changed here. */
  let pick: FactoryStartPick | null = null;
  if (rowPick) {
    const userPick = own.pick;
    const base = own.model && userPick ? { ...rowPick, model: userPick.model } : rowPick;
    const suggested = suggestion ? suggestedPick(base, own.model ? { ...suggestion, model: null } : suggestion, levelsFor) : base;
    pick = own.effort && userPick ? { ...suggested, effort: userPick.effort, ultracode: userPick.ultracode } : suggested;
    if (userPick && (userPick.harness ?? 'claude_code') !== (rowPick.harness ?? 'claude_code')) pick = userPick;
  }
  const holds = suggestion && rowPick && pick ? suggestionHolds(pick, rowPick, suggestion, levelsFor) : null;
  const kindTagged = suggestedKind !== null && kind === suggestedKind;
  const suggests = kindTagged || Boolean(holds?.model) || Boolean(holds?.effort);

  async function go(target: FactoryAsk, chosen: FactoryStartPick) {
    try {
      const result = await onAnswer(target.ask_id, { decision: 'start', opened_seq: target.opened_seq!, pick: startBoxPick(chosen), memory_level: null });
      if (result) onOutcome?.(result);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  async function start() {
    if (!pick || busy) return;
    setBusy(true);
    setFailed(false);
    if (kind !== null && kind !== item.work_kind) {
      /* The ask reopens on the kind, and the go waits for it. */
      try {
        pending.current = { afterSeq: ask.opened_seq!, kind, pick };
        await patchWorkItem(item.id, { work_kind: kind });
      } catch {
        pending.current = null;
        setBusy(false);
        setFailed(true);
      }
      return;
    }
    await go(ask, pick);
  }

  /* The ask reopened on the kind the click set: the held go goes to it. */
  const sendHeld = useEffectEvent((target: FactoryAsk) => {
    const held = pending.current;
    if (!held || !hasOpeningSequence(target.opened_seq) || target.opened_seq <= held.afterSeq || target.proposal?.work_kind !== held.kind) return;
    pending.current = null;
    void go(target, held.pick);
  });
  useEffect(() => { sendHeld(ask); }, [ask]);

  function changePick(next: FactoryStartPick) {
    if (!pick) return;
    setOwn(current => ({
      ...current, pick: next,
      model: current.model || next.model !== pick!.model,
      effort: current.effort || next.effort !== pick!.effort || next.ultracode !== pick!.ultracode,
    }));
  }

  return <section className="factory-wi-prepared" aria-label={writer('writers.start_work')}>
    <div className="factory-wi-prepared__head">
      <div className="factory-wi-prepared__title">
        <h3 className="factory-wi-prepared__name">{writer('writers.start_work')}</h3>
        {suggests && suggestion && <p className="factory-wi-prepared__line">
          {factory('handoff.suggests', { agent: suggestion.coordinator_name })}</p>}
      </div>
      <Button size="sm" variant="primary" disabled={!live || busy || !pick} aria-busy={busy || undefined} onClick={() => { void start(); }}>
        {t('workItemPage.startCard.start')}
      </Button>
    </div>
    <div className="factory-wi-prepared__picks">
      <span className="factory-wi-prepared__label" aria-hidden>{t('workItemPage.startCard.kind')}</span>
      <Select variant="pill" size="sm" showLabel={false} value={kind ?? NO_KIND} disabled={busy}
        ariaLabel={factory('startBox.kind')} aria-describedby={kindTagged ? kindTagId : undefined}
        trailing={kindTagged ? <SuggestedTag /> : undefined} menuMinWidth={200} menuLabel={factory('startBox.kind')}
        onValueChange={value => setOwn(current => ({ ...current, kind: value === NO_KIND ? null : CARD_KINDS.find(entry => entry === value) ?? null,
          pick: undefined, model: false, effort: false }))}
        options={[{ value: NO_KIND, label: factory('startBox.noKind') },
          ...CARD_KINDS.map(entry => ({ value: entry, label: factory('startBox.kindLabels.' + entry) }))]} />
      {kindTagged && <span id={kindTagId} hidden>{factory('startBox.suggested')}</span>}
      <span className="factory-wi-prepared__label factory-wi-prepared__runs-on">{factory('startBox.runsOn')}</span>
      {pick && <StartPicks agent={writer('writers.start_work')} pick={startBoxPick(pick)} onChange={changePick} supported={claude}
        engineSupported={engine} disabled={busy} flexibleUltracode models={models} modelMeta={modelMeta}
        coordinatorTags={holds ?? undefined} />}
    </div>
    {failed && <p role="alert" className="factory-wi-prepared__failed">{t('workItemPage.startCard.failed')}</p>}
  </section>;
}
