/*
 * A hosted agent's picks as its info line, its Chat's composer and the note
 * under each show and change them. A page calls this once and passes the
 * result to every part it draws, so a pick, a save on its way and a failure
 * read the same in each. A pick saves to the sidecar at once
 * (sessionPicks.ts). A running Claude Code agent takes it when desktop main
 * next starts its process: once the agent is at rest (usePicksRestarts), or
 * at once on Restart now. A stopped one takes it at its next resume. Cowork
 * never types /model or /effort, which would write the user's own Claude
 * Code settings.
 */
import { useRef, useState } from 'react';
import { FLEXIBLE_ULTRACODE_CLAUDE_CODE_VERSION, isOlderVersion } from '../../../../shared/factory-cli';
import { CLAUDE_EFFORT_LEVELS, isOneOf, type FactoryStartPick, type HostedHarness, type PlanRestart, type ProposalLaunchMode, type SessionPicks } from '../../../../shared/factory-contract';
import type { HostedAgentInfo } from '../../../../shared/factory-launch';
import { factoryLaunch } from '../../../platform/host';
import type { AgentPick, InboxAgent } from '../inbox/inboxModel';
import { agentExit } from './agentExit';
import { saveSessionPicks, type SessionPicksRefusal } from './sessionPicks';

export type PicksFailure = SessionPicksRefusal | 'failed' | 'restart_failed';

/* Each failure's line. Only `failed` and `restart_failed` say to try again,
   since the sidecar answers each refusal the same way again. */
export const PICKS_FAILURE_LINES: Readonly<Record<PicksFailure, string>> = {
  failed: 'agent.chatView.composer.picksFailed',
  locked: 'agent.chatView.composer.picksLocked',
  effort_required: 'agent.chatView.composer.picksEffortRequired',
  not_found: 'agent.chatView.composer.picksNotFound',
  refused: 'agent.chatView.composer.picksRefused',
  restart_failed: 'agent.picks.restartFailed',
};

/* The Claude path a Claude Code agent runs on, which its harness pill names:
   the row's, else the launch's own. null for every other harness, and where
   neither knows it: a row from a sidecar that sends none, with a tab an older
   shell opened. */
function claudePath(harness: HostedHarness | null, row: InboxAgent | null | undefined, hosted: HostedAgentInfo | null): ProposalLaunchMode | null {
  return harness === 'claude_code' ? row?.pick?.launch_mode ?? hosted?.launchMode ?? null : null;
}

/* The picks the agent runs on, as its row says, else as its tab's go said. */
function agentPicks(harness: HostedHarness | null, row: InboxAgent | null | undefined, hosted: HostedAgentInfo | null): FactoryStartPick {
  const known = row?.pick ?? hosted;
  const launchMode = claudePath(harness, row, hosted);
  return {
    ...(harness && { harness }), ...(launchMode && { launch_mode: launchMode }),
    model: known?.model ?? null, effort: known?.effort ?? null, ultracode: known?.ultracode === true,
  };
}

export type Picks = Pick<AgentPick, 'model' | 'effort' | 'ultracode'>;

function samePicks(a: Picks, b: Picks): boolean {
  return (a.model ?? null) === (b.model ?? null) && (a.effort ?? null) === (b.effort ?? null) && (a.ultracode === true) === (b.ultracode === true);
}

/* Whether the agent takes a pick now. `off`: it runs or comes back on its
   picks, and keeps them for the moment. `none`: it takes no pick at all. */
export type PicksControl = 'on' | 'off' | 'none';

/* The one rule for every place that shows the picks. Only Claude Code takes
   a pick after its Start, and the sidecar's row says which picks it holds.
   An agent that ended for good takes none, and one whose process exited
   takes them for its next resume (agentExit). Desktop main keeps the tab
   while it starts the agent again, and a running coordinator keeps its picks
   until it stops, as the sidecar's picks route holds them. */
export function picksControl({ harness, row, hosted, restarting = false }: {
  harness: HostedHarness | null; row: InboxAgent | null | undefined; hosted: HostedAgentInfo | null; restarting?: boolean;
}): PicksControl {
  if (harness !== 'claude_code' || !row || row.group === 'ended') return 'none';
  if (restarting || hosted?.planRestart || hosted?.picksRestart) return 'off';
  const { ends, exitedAlone } = agentExit(hosted, row, false);
  if (ends && !exitedAlone) return 'none';
  return row.flow_agent === 'coordinator' && hosted?.running ? 'off' : 'on';
}

/* Whether the agent's info line shows its picks as the control (AgentPicks)
   rather than as text. A stopped coordinator's line stays text, since its
   own panel holds the picks it starts on. */
export function lineShowsPicks(control: PicksControl, flowAgent: string): boolean {
  return control === 'off' || (control === 'on' && flowAgent !== 'coordinator');
}

/* What the one line under the Terminal and under the Chat's box says
   (PicksNote). */
export type PicksNoteState =
  | { readonly kind: 'restarting'; readonly plan: PlanRestart | null }
  | { readonly kind: 'held' }
  | { readonly kind: 'failed'; readonly failure: PicksFailure }
  /* The picks the agent restarts on, once its turn ends or, with no turn open, once it rests. */
  | { readonly kind: 'waiting'; readonly picks: Picks; readonly turnOpen: boolean }
  | { readonly kind: 'resume' };

export interface RunningPicks {
  /* What the pickers show: the agent's own picks, or the ones saved here until its row says them. */
  readonly pick: FactoryStartPick;
  readonly control: PicksControl;
  readonly saving: boolean;
  /* Why the last save kept the picks as they were, or that Restart now failed. */
  readonly failure: PicksFailure | null;
  readonly note: PicksNoteState | null;
  /* The agent's process runs, so a pick applies from its next turn, not at its next resume. */
  readonly running: boolean;
  /* The picks the running process still runs on while `pick` waits for its next start. */
  readonly runsOn: Picks | null;
  /* The Claude Code the agent runs takes Ultracode at any effort. */
  readonly flexibleUltracode: boolean;
  /* Saves a pick. It changes nothing while another save is on its way or the control isn't on. */
  readonly change: (next: FactoryStartPick) => Promise<void>;
  /* Restart now, after a save on its way. */
  readonly restartNow: () => Promise<void>;
}

/* `harness`: null for an agent with no Terminal, which takes no pick here. */
export function useRunningPicks({ sessionId, harness, row, hosted }: {
  sessionId: string; harness: HostedHarness | null; row: InboxAgent | null | undefined; hosted: HostedAgentInfo | null;
}): RunningPicks {
  const source = agentPicks(harness, row, hosted);
  const launchSeq = hosted?.launchSeq;
  /* A new launch can resolve a saved alias to the very same version the
     previous launch ran. Its report still replaces the saved alias. */
  const sourceKey = JSON.stringify([launchSeq, source.model, source.effort, source.ultracode]);
  /* The picks the sidecar took, and the ones on their way to it. The pickers
     show the latter at once. The note names only picks the sidecar holds. */
  const [saved, setSaved] = useState<{ readonly picks: SessionPicks; readonly over: string } | null>(null);
  const [sending, setSending] = useState<{ readonly picks: SessionPicks; readonly over: string } | null>(null);
  const settled: FactoryStartPick = saved?.over === sourceKey ? { ...source, ...saved.picks } : source;
  const pick: FactoryStartPick = sending?.over === sourceKey ? { ...source, ...sending.picks } : settled;
  /* A failure belongs to the launch it happened on, so the agent's next start ends it. */
  const [failed, setFailed] = useState<{ readonly failure: PicksFailure; readonly launchSeq: number | undefined } | null>(null);
  const failure = failed && failed.launchSeq === launchSeq ? failed.failure : null;
  const [resumeSave, setResumeSave] = useState<{ readonly picks: SessionPicks; readonly launchSeq: number | undefined } | null>(null);
  /* Restart now, from its click until main answers, which starts before main marks the tab. */
  const [restarting, setRestarting] = useState(false);
  const save = useRef<Promise<{ readonly ok: boolean }> | null>(null);
  const cliVersion = hosted?.cliVersion ?? null;
  const running = hosted?.running === true;
  const control = picksControl({ harness, row, hosted, restarting });
  const processPicks: Picks = row?.runs_on ?? source;
  const behind = (picks: Picks) => harness === 'claude_code' && running && !samePicks(processPicks, picks);

  let note: PicksNoteState | null = null;
  if (restarting || hosted?.planRestart || hosted?.picksRestart) note = { kind: 'restarting', plan: hosted?.planRestart ?? null };
  else if (control === 'off') note = { kind: 'held' };
  else if (control === 'on') {
    if (failure) note = { kind: 'failed', failure };
    else if (behind(settled)) note = { kind: 'waiting', picks: settled, turnOpen: row?.state !== 'idle' && row?.state !== 'needs_you' };
    else if (!running && resumeSave?.launchSeq === launchSeq && resumeSave && samePicks(resumeSave.picks, settled)) note = { kind: 'resume' };
  }

  async function change(next: FactoryStartPick) {
    if (control !== 'on' || save.current) return;
    /* The menus offer a running Claude Code agent only Claude Code's levels,
       and a model that takes none of them leaves the effort null. The sidecar
       reads a null effort as Default effort, so the next start passes no
       --effort. */
    const effort = isOneOf(CLAUDE_EFFORT_LEVELS, next.effort) ? next.effort : null;
    /* Desktop main passes Ultracode only beside --effort. */
    if (next.ultracode && effort === null) {
      setFailed({ failure: 'effort_required', launchSeq });
      return;
    }
    const picks = { model: next.model, effort, ultracode: next.ultracode };
    setSending({ picks, over: sourceKey });
    setFailed(null);
    const saveNow = saveSessionPicks(sessionId, picks);
    save.current = saveNow;
    const answer = await saveNow;
    save.current = null;
    setSending(null);
    if (answer.ok) {
      setSaved({ picks: answer.picks, over: sourceKey });
      setResumeSave({ picks: answer.picks, launchSeq });
    } else setFailed({ failure: answer.reason, launchSeq });
  }

  async function restartNow() {
    if (launchSeq === undefined || control !== 'on') return;
    setRestarting(true);
    setFailed(null);
    /* A refused save leaves the agent on the picks it had, so its failure
       shows and no turn ends for it. */
    if (save.current && !(await save.current).ok) {
      setRestarting(false);
      return;
    }
    const outcome = await factoryLaunch.restartForPicks?.({ sessionId, launchSeq, now: true }).catch(() => undefined);
    setRestarting(false);
    if (outcome?.kind !== 'restarted') setFailed({ failure: 'restart_failed', launchSeq });
  }

  return {
    pick, control, saving: sending !== null, failure, note, running, change, restartNow,
    runsOn: behind(pick) ? processPicks : null,
    flexibleUltracode: harness === 'claude_code' && cliVersion !== null && !isOlderVersion(cliVersion, FLEXIBLE_ULTRACODE_CLAUDE_CODE_VERSION),
  };
}
