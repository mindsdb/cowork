/*
 * What holds the start a sign-off's button leads to, such as "This project's
 * skills are off": the next agent's launch checks and skill preview, under
 * the sign-off's buttons, before the click that starts it. The opened ask's
 * own Start card, which shows them otherwise, never waits on the person on
 * that path, since the window starts the ask by itself (useAutoAnswers).
 *
 * The card reads them as a Start card does (useStartReads), for the pick the
 * picks pill shows and the work item's own repositories, which the opened
 * ask's proposal takes, so the sender's read a moment later says the same of
 * the same start. What the lines show is what the click sends as seen
 * (`shown`), and the sender goes past those warnings and no other. Nothing
 * shows until every read answered, and a click before then sends none as
 * seen, so a warning the person never saw still holds the start.
 *
 * The sign-off itself starts nothing, so nothing here turns its button off:
 * a refusal or a wait shows in the Start card's words, and the opened ask
 * then waits with it. The picks menu's "Before <agent> starts" (SignOffBefore)
 * holds what else that start shows, and leaves out what a line here says.
 */
import { useState } from 'react';
import type { FlowAgent, WorkKind, FactoryStartPick } from '../../../../shared/factory-contract';
import type { LaunchCheck } from '../../../../shared/factory-launch-checks';
import { launchGate, RefusalLinesContext } from '../launch/LaunchChecks';
import { skillPreviewGate } from '../skills/DependencyChecks';
import { StartReadNotes, useStartReads, type RepositoryCheck, type SkillRead } from '../start/HostedStartComposer';
import { shellRunsHarness } from '../start/startGate';
import type { WorkItemRepository } from '../workItems';
import { NO_SIGN_OFF_CHECKS, type SignOffChecks } from './signOffStarts';
import type { FactoryAsk } from './types';
import './next-agent-checks.css';

/** Whether `ask` is an open sign-off whose answer opens the next agent, so
 * its card reads the work item's repositories, which the state leaves out
 * unless a view follows them (useFollowPart). */
export function opensNextAgent(ask: FactoryAsk): boolean {
  return ask.state === 'open' && ask.handoff?.kind === 'sign_off' && Boolean(ask.handoff.then?.next_agent);
}

/* The reads once each answered, which the lines draw and the click sends. */
interface Answered {
  /* The start they are of: a pick on another harness or launch mode, or
     other repositories, is another start. */
  readonly start: string;
  readonly repoCheck: RepositoryCheck;
  readonly skillRead: SkillRead;
  readonly checks: readonly LaunchCheck[];
}

export interface NextAgentChecks {
  /** What the card shows of the next agent's start, for the click's request. */
  readonly shown: SignOffChecks;
  /** A warning the start goes past only on the person's word, and nothing
   * else that holds it, so the button reads Start anyway. */
  readonly warned: boolean;
  /** What NextAgentNotes draws, or null until every read answered. */
  readonly notes: (Omit<Answered, 'start'> & { readonly pick: Pick<FactoryStartPick, 'harness' | 'launch_mode'>; readonly supported: boolean; readonly tabNotes: boolean; readonly reread: () => void }) | null;
}

/* One object, since the read makes a new one at each render. */
const UNSUPPORTED: SkillRead = { status: 'unsupported' };
const CLEAR: NextAgentChecks = { shown: NO_SIGN_OFF_CHECKS, warned: false, notes: null };

/** The checks of the agent `nextAgent` that `ask`'s Sign off starts on
 * `pick`. It reads nothing with no agent or no pick, and while
 * `repositories` is null: the snapshot left the work item's out, or holds no
 * such item. A read again, as on focus, keeps the last lines until it
 * answers, so a click that brings the window forward still sends what the
 * card shows, and the lines and their links stay put. */
export function useNextAgentChecks({ ask, nextAgent, pick, workKind, repositories }: {
  ask: FactoryAsk;
  nextAgent: FlowAgent | null;
  pick: FactoryStartPick | null;
  workKind: WorkKind | null;
  repositories: readonly WorkItemRepository[] | null;
}): NextAgentChecks {
  const enabled = nextAgent !== null && pick !== null && repositories !== null;
  const { harness, launch_mode: launchMode } = pick ?? {};
  const folder = ask.agent_folder ?? null;
  /* Off, the read takes the signed-off agent's name and reads nothing for it. */
  const { supported, service, repoCheck, preview, checks, reread } = useStartReads({
    projectId: ask.project_id, flowAgent: nextAgent ?? 'build', workKind, repositories: repositories ?? undefined, includeCopy: true,
    pick: { harness, launch_mode: launchMode }, agentFolder: folder, enabled,
  });
  const start = JSON.stringify([ask.project_id, nextAgent, workKind, harness, launchMode, folder,
    repositories?.map(repository => [repository.resource_id, repository.base_branch])]);
  const skillRead = preview.read.status === 'unsupported' ? UNSUPPORTED : preview.read;
  /* A window that can't run Claude Code reads no checks, and its note says so. */
  const answeredChecks = checks ?? (supported ? null : NO_SIGN_OFF_CHECKS.checks);
  const [kept, setKept] = useState<Answered | null>(null);
  if (enabled && repoCheck !== 'loading' && skillRead.status !== 'loading' && answeredChecks !== null
    && (kept?.start !== start || kept.repoCheck !== repoCheck || kept.skillRead !== skillRead || kept.checks !== answeredChecks)) {
    setKept({ start, repoCheck, skillRead, checks: answeredChecks });
  }
  if (!enabled || kept?.start !== start) return CLEAR;
  const gate = skillPreviewGate(launchGate(kept.checks), kept.skillRead);
  return {
    shown: { checks: kept.checks, skills: kept.skillRead.status === 'ready' ? kept.skillRead.value : null },
    warned: gate === 'warned' && kept.repoCheck === 'ready' && shellRunsHarness(harness),
    notes: { repoCheck: kept.repoCheck, skillRead: kept.skillRead, checks: kept.checks, pick: { harness, launch_mode: launchMode }, supported, tabNotes: !service, reread },
  };
}

/** The lines under a sign-off's buttons: each warning, refusal or wait of the
 * next agent's start on a line of its own, with its fix's link. The box
 * stays mounted while it has none, so a screen reader hears a line as it
 * comes, such as after a new pick. */
export function NextAgentNotes({ checks, agent, projectId, id }: {
  checks: NextAgentChecks;
  /* The next agent's name, as "Build". */
  agent: string;
  projectId: string;
  /* What the button that starts it points at. */
  id: string;
}) {
  return <div id={id} role="status" className="factory-ask__next-checks">
    {checks.notes && <RefusalLinesContext value={true}>
      <StartReadNotes {...checks.notes} agent={agent} projectId={projectId} signOff showRoleLines={false} />
    </RefusalLinesContext>}
  </div>;
}
