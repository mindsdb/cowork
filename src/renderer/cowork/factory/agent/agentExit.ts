/*
 * How a hosted agent's process ended, as the pages that offer its Resume
 * read it: the agent's own page (FactoryAgentTab) and the stage row on its
 * work item's page (WorkItemStageRow). Both read it here, so a process that
 * exited without Cowork asking gets the same Resume in both places.
 *
 * A Codex tab's trust step opened Codex with no start line, so its Terminal
 * offers the trust step's button, running or exited, and never the agent's
 * own Resume. End agent shows while the agent runs, and also after its
 * process exited without Cowork asking, or after its trust step's process
 * exited, since the agent still holds its worktree. Resume shows beside it
 * unless a records delete took the closed launch a Resume relaunches. That
 * delete drops the row's `resume` action (`delete_session_records` in
 * cowork-server's cowork/factory/records_delete.py), and the sidecar answers
 * every Resume with 409 `not_resumable`. A delete while the process still
 * ran keeps its launch and the row's `resume`, so a Resume after its exit
 * relaunches the kept conversation. An agent on MindsHub with no access
 * offers no Resume, since its page shows the access notice instead.
 */
import type { HostedAgentInfo } from '../../../../shared/factory-launch';
import type { InboxAgent } from '../inbox/inboxModel';

export type AgentExitRow = Pick<InboxAgent, 'group' | 'records_deleted' | 'action_code'>;

export interface AgentExit {
  /* The registry holds the agent's tab, and its process no longer runs. */
  readonly ends: boolean;
  readonly trustStep: boolean;
  /* The process exited without Cowork asking, or its trust step's did. */
  readonly exitedAlone: boolean;
  /* A relaunch of the closed launch can bring the agent back. */
  readonly resumable: boolean;
}

export function agentExit(hosted: HostedAgentInfo | null, row: AgentExitRow | undefined, mindsHubAccess: boolean): AgentExit {
  const ends = Boolean(hosted && !hosted.running);
  const trustStep = hosted?.trustStep === true && row?.group !== 'ended';
  const exitedAlone = ends && Boolean(hosted?.resumable || trustStep) && row?.group !== 'ended';
  const resumable = !mindsHubAccess && exitedAlone && !trustStep && !(row?.records_deleted && row.action_code !== 'resume');
  return { ends, trustStep, exitedAlone, resumable };
}
