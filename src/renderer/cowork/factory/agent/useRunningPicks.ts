/*
 * A hosted agent's picks as its Chat's composer and its info line show and
 * change them. A pick saves to the sidecar at once (sessionPicks.ts). A
 * running Claude Code agent takes it when desktop main next starts its
 * process: once the agent is at rest (usePicksRestarts), or at once on
 * Restart now. A stopped one takes it at its next resume. Cowork never types
 * /model or /effort, which would write the user's own Claude Code settings.
 */
import { useRef, useState } from 'react';
import { FLEXIBLE_ULTRACODE_CLAUDE_CODE_VERSION, isOlderVersion } from '../../../../shared/factory-cli';
import { CLAUDE_EFFORT_LEVELS, isOneOf, type FactoryStartPick, type HostedHarness, type ProposalLaunchMode, type SessionPicks } from '../../../../shared/factory-contract';
import type { HostedAgentInfo } from '../../../../shared/factory-launch';
import { factoryLaunch } from '../../../platform/host';
import type { AgentPick, InboxAgent } from '../inbox/inboxModel';
import { saveSessionPicks, type SessionPicksRefusal } from './sessionPicks';

export type PicksFailure = SessionPicksRefusal | 'failed';

/* Each failure's line, under agent.chatView.composer. Only `failed` says to
   try again, since the sidecar answers each refusal the same way again. */
export const PICKS_FAILURE_LINES: Readonly<Record<PicksFailure, string>> = {
  failed: 'picksFailed',
  locked: 'picksLocked',
  effort_required: 'picksEffortRequired',
  not_found: 'picksNotFound',
  refused: 'picksRefused',
};

/* The Claude path a Claude Code agent runs on, which its harness pill names:
   the row's, else the launch's own. null for every other harness, and where
   neither knows it: a row from a sidecar that sends none, with a tab an older
   shell opened. */
export function claudePath(harness: HostedHarness, row: InboxAgent | null | undefined, hosted: HostedAgentInfo | null): ProposalLaunchMode | null {
  return harness === 'claude_code' ? row?.pick?.launch_mode ?? hosted?.launchMode ?? null : null;
}

/* The picks the agent runs on, as its row says, else as its tab's go said. */
function agentPicks(harness: HostedHarness, row: InboxAgent | null | undefined, hosted: HostedAgentInfo | null): FactoryStartPick {
  const known = row?.pick ?? hosted;
  const launchMode = claudePath(harness, row, hosted);
  return {
    harness, ...(launchMode && { launch_mode: launchMode }),
    model: known?.model ?? null, effort: known?.effort ?? null, ultracode: known?.ultracode === true,
  };
}

type Picks = Pick<AgentPick, 'model' | 'effort' | 'ultracode'>;

function samePicks(a: Picks, b: Picks): boolean {
  return (a.model ?? null) === (b.model ?? null) && (a.effort ?? null) === (b.effort ?? null) && (a.ultracode === true) === (b.ultracode === true);
}

export interface RunningPicks {
  /* What the pickers show: the agent's own picks, or the ones saved here until its row says them. */
  readonly pick: FactoryStartPick;
  readonly saving: boolean;
  /* Why the last save kept the picks as they were. */
  readonly failure: PicksFailure | null;
  /* The picks saved here while no process of the agent runs. */
  readonly savedForResume: boolean;
  /* The picks the running process still runs on while `pick` waits for its next start. */
  readonly runsOn: Picks | null;
  /* The Claude Code the agent runs takes Ultracode at any effort. */
  readonly flexibleUltracode: boolean;
  readonly change: (next: FactoryStartPick) => Promise<void>;
  /* Restart now, after a save on its way. */
  readonly restartNow: () => Promise<void>;
  readonly restarting: boolean;
  readonly restartFailed: boolean;
}

export function useRunningPicks({ sessionId, harness, row, hosted }: {
  sessionId: string; harness: HostedHarness; row: InboxAgent | null | undefined; hosted: HostedAgentInfo | null;
}): RunningPicks {
  const source = agentPicks(harness, row, hosted);
  /* A new launch can resolve a saved alias to the very same version the
     previous launch ran. Its report still replaces the saved alias. */
  const sourceKey = JSON.stringify([hosted?.launchSeq, source.model, source.effort, source.ultracode]);
  const [saved, setSaved] = useState<{ readonly picks: SessionPicks; readonly over: string } | null>(null);
  const pick: FactoryStartPick = saved?.over === sourceKey ? { ...source, ...saved.picks } : source;
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<PicksFailure | null>(null);
  const [resumeSave, setResumeSave] = useState<{ readonly picks: SessionPicks; readonly launchSeq: number | undefined } | null>(null);
  const [restarting, setRestarting] = useState(false);
  const [restartFailed, setRestartFailed] = useState(false);
  const save = useRef<Promise<unknown>>(Promise.resolve());
  const launchSeq = hosted?.launchSeq;
  const cliVersion = hosted?.cliVersion ?? null;
  const processPicks: Picks = row?.runs_on ?? source;

  async function change(next: FactoryStartPick) {
    /* StartPicks and the info line offer a running Claude Code agent only
       Claude Code's levels, and a model that takes none of them leaves the
       effort null. The sidecar reads a null effort as Default effort, so the
       next start passes no --effort. */
    const effort = isOneOf(CLAUDE_EFFORT_LEVELS, next.effort) ? next.effort : null;
    /* Desktop main passes Ultracode only beside --effort. */
    if (next.ultracode && effort === null) {
      setFailure('effort_required');
      return;
    }
    const before = saved;
    const picks = { model: next.model, effort, ultracode: next.ultracode };
    setSaved({ picks, over: sourceKey });
    setFailure(null);
    setRestartFailed(false);
    setSaving(true);
    const saveNow = saveSessionPicks(sessionId, picks);
    save.current = saveNow;
    const answer = await saveNow;
    setSaving(false);
    setSaved(answer.ok ? { picks: answer.picks, over: sourceKey } : before);
    if (answer.ok) setResumeSave({ picks: answer.picks, launchSeq });
    else setFailure(answer.reason);
  }

  async function restartNow() {
    if (launchSeq === undefined) return;
    setRestarting(true);
    setRestartFailed(false);
    setFailure(null);
    await save.current;
    const outcome = await factoryLaunch.restartForPicks?.({ sessionId, launchSeq, now: true }).catch(() => undefined);
    setRestarting(false);
    if (outcome?.kind !== 'restarted') setRestartFailed(true);
  }

  return {
    pick, saving, failure, change, restartNow, restarting, restartFailed,
    savedForResume: hosted?.running !== true && resumeSave !== null && resumeSave.launchSeq === launchSeq && samePicks(resumeSave.picks, pick),
    runsOn: harness === 'claude_code' && hosted?.running && !samePicks(processPicks, pick) ? processPicks : null,
    flexibleUltracode: harness === 'claude_code' && cliVersion !== null && !isOlderVersion(cliVersion, FLEXIBLE_ULTRACODE_CLAUDE_CODE_VERSION),
  };
}
