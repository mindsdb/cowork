/*
 * "Report to {agent}, then end": the press asks the sub-session for its
 * report, and the window ends it once that report arrived and its turn is
 * over. The wait is the window's alone, so a quit drops it: the sub-session
 * comes back open, and its End offers the same choice again.
 *
 * The person agreed to lose what the End dialog named. A question, a request
 * or an uncommitted file that came after it stops the wait as `changed`, and
 * only a new click in the dialog ends the agent.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { endAgent, readCloseCheck, type CloseCheck } from '../agents/agentsRequests';
import type { InboxAgent } from '../inbox/inboxModel';
import { askForReport, type ReportAsked } from './subSessionRequests';

/* `waiting` for the report or the turn's end, `ending` while the End runs,
   `changed` when something new would be lost, and `failed` when the End
   didn't go through. */
export type ReportThenEndPhase = 'waiting' | 'ending' | 'changed' | 'failed';

interface Wait {
  readonly phase: ReportThenEndPhase;
  /* The press before this one, so an older report never ends the agent. */
  readonly askedBefore: string | null;
  readonly askIds: ReadonlySet<string>;
  readonly uncommitted: number;
}

const waits = new Map<string, Wait>();
const listeners = new Set<() => void>();

function set(sessionId: string, wait: Wait | null): void {
  if (wait) waits.set(sessionId, wait);
  else waits.delete(sessionId);
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/* Asks for the report and, once the ask is on its way, waits to end the
   agent. `check` is what the End dialog showed. */
export async function reportThenEnd(agent: InboxAgent, check: CloseCheck): Promise<ReportAsked> {
  const wait: Wait = {
    phase: 'waiting', askedBefore: agent.sub_session_report?.asked_at ?? null,
    askIds: new Set(check.open_asks.map(ask => ask.ask_id)), uncommitted: check.uncommitted_count ?? 0,
  };
  const asked = await askForReport(agent);
  if (asked.kind === 'asked' || asked.kind === 'queued') set(agent.session_id, wait);
  return asked;
}

/* Drops the wait, as when the person ends the agent now or keeps it. */
export function forgetReportThenEnd(sessionId: string): void {
  if (waits.has(sessionId)) set(sessionId, null);
}

/* Whether the report this wait asked for arrived and the agent is at rest. */
function reported(agent: InboxAgent, wait: Wait): boolean {
  const report = agent.sub_session_report;
  return Boolean(report?.asked_at && report.asked_at !== wait.askedBefore && report.arrived_at) && agent.group === 'idle' && !agent.text_on_its_way;
}

async function endReported(sessionId: string, wait: Wait): Promise<void> {
  const still = () => waits.get(sessionId)?.phase === 'ending';
  set(sessionId, { ...wait, phase: 'ending' });
  let check: CloseCheck;
  try {
    check = await readCloseCheck(sessionId, new AbortController().signal);
  } catch {
    if (still()) set(sessionId, { ...wait, phase: 'failed' });
    return;
  }
  if (!still()) return;
  /* A turn that started since: the next snapshot says when it is over. */
  if (check.running_turn) return set(sessionId, wait);
  if (check.open_asks.some(ask => !wait.askIds.has(ask.ask_id)) || (check.uncommitted_count ?? 0) > wait.uncommitted) {
    return set(sessionId, { ...wait, phase: 'changed' });
  }
  const ended = await endAgent(sessionId, check.open_asks.map(ask => ask.ask_id));
  if (!still()) return;
  if (ended.ok || ended.reason === 'not_found') set(sessionId, null);
  else set(sessionId, { ...wait, phase: ended.reason === 'close_check_changed' ? 'changed' : 'failed' });
}

/* Mounted once for the window. Ends each waiting sub-session whose report
   arrived, and forgets one that ended another way. */
export function useReportThenEnd(agents: readonly InboxAgent[], live: boolean): void {
  useEffect(() => {
    if (!live) return;
    for (const agent of agents) {
      const wait = waits.get(agent.session_id);
      if (!wait) continue;
      if (agent.group === 'ended') set(agent.session_id, null);
      else if (wait.phase === 'waiting' && reported(agent, wait)) void endReported(agent.session_id, wait);
    }
  }, [agents, live]);
}

/* Where the session's wait stands, or null with none. */
export function useReportThenEndPhase(sessionId: string): ReportThenEndPhase | null {
  return useSyncExternalStore(subscribe, () => waits.get(sessionId)?.phase ?? null);
}
