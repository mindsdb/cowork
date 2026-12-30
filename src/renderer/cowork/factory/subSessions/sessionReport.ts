/*
 * What the screens read of a session's report: whether it can send one now,
 * whether one is on its way, and the agent that gets it.
 */
import { agentTitle } from '../agents/agentsLabels';
import type { Translate } from '../inbox/inboxLabels';
import { agentWorks, type InboxAgent, type InboxSnapshot } from '../inbox/inboxModel';

/* Why a session can't write its report now, or null when it can: it isn't
   running, or it waits for the user's answer. */
export type ReportBlock = 'stopped' | 'asks';

export function reportBlock(agent: InboxAgent): ReportBlock | null {
  if (agent.group === 'stopped' || agent.group === 'ended') return 'stopped';
  return agent.group === 'needs_you' ? 'asks' : null;
}

/* The person asked for a report, and the session is still writing it. A
   session at rest that wrote none can be asked again. */
export function reportOnItsWay(agent: InboxAgent): boolean {
  const report = agent.sub_session_report;
  return Boolean(report?.asked_at && !report.arrived_at) && agentWorks(agent);
}

export interface SessionAndParent {
  agent: InboxAgent;
  parent: InboxAgent | undefined;
}

/* The press that asks for the report. An ended agent takes no messages, so
   the report then goes in the findings, as
   sub_session_reports.ask_for_report_in_transaction in cowork-server sends it. */
export function askForReportLabel(t: Translate, parent: InboxAgent): string {
  return parent.group === 'ended' ? t('session.addReport', { ns: 'factoryAgents' })
    : t('session.sendReport', { ns: 'factoryAgents', agent: agentTitle(t, parent) });
}

/* The session with that id and the agent it was started from, or null for an
   agent that no person started from another's work. */
export function sessionAndParent(snapshot: InboxSnapshot | null, sessionId: string): SessionAndParent | null {
  const agent = snapshot?.sessions.find(row => row.session_id === sessionId);
  if (!agent?.sub_session) return null;
  return { agent, parent: snapshot?.sessions.find(row => row.session_id === agent.sub_session?.parent_session_id) };
}
