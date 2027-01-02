/*
 * "Report to {agent}, then end": the press asks the sub-session for its
 * report, and the window ends it once that report arrived and its turn is
 * over. The wait is the window's alone, so a quit drops it: the sub-session
 * comes back open, and its End offers the same choice again.
 *
 * The wait also ends once no report can come: the sub-session waits for the
 * user or stopped, its asked turn ended without a report, or its line never
 * went. The End dialog then says why and offers the choice again.
 *
 * The person agreed to lose what the End dialog named. A question, a request,
 * an uncommitted file or a folder Cowork can't read that came after it stops
 * the wait as `changed`, and only a new click in the dialog ends the agent.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { HOSTED_HARNESSES, isOneOf } from '../../../../shared/factory-contract';
import { endAgent, readCloseCheck, type CloseCheck } from '../agents/agentsRequests';
import { agentWorks, type InboxAgent, type SubSessionReport } from '../inbox/inboxModel';
import { reportBlock } from './sessionReport';
import { askForReport, type ReportAsked } from './subSessionRequests';

/* `waiting` for the report or the turn's end, `ending` while the End runs,
   `changed` when something new would be lost, `failed` when the End didn't
   go through, `no_report` when the asked turn ended without one, and
   `not_asked` when the line never reached the agent. */
export type ReportThenEndPhase = 'waiting' | 'ending' | 'changed' | 'failed' | 'no_report' | 'not_asked';

interface Wait {
  readonly phase: ReportThenEndPhase;
  /* The press before this one, so an older report never ends the agent. */
  readonly askedBefore: string | null;
  /* What the End dialog said the end loses. */
  readonly agreed: CloseCheck;
  /* This press's report, as the newest row that holds it shows it. */
  readonly report: SubSessionReport | null;
  /* The next turn to end is the one that writes the report. */
  readonly askedTurn: boolean;
  /* The row the last End was tried on. */
  readonly triedOn: InboxAgent | null;
}

const waits = new Map<string, Wait>();
const listeners = new Set<() => void>();
/* Counts the changes, so the window looks at every wait again after one. */
let changes = 0;

function set(sessionId: string, wait: Wait | null): void {
  if (wait) waits.set(sessionId, wait);
  else waits.delete(sessionId);
  changes += 1;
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
    phase: 'waiting', askedBefore: agent.sub_session_report?.asked_at ?? null, agreed: check, report: null, triedOn: null,
    /* A hosted agent reads a line in the turn that runs, and any other
       agent's opens a turn of its own after it. */
    askedTurn: isOneOf(HOSTED_HARNESSES, agent.harness) || !agentWorks(agent),
  };
  const asked = await askForReport(agent);
  if (asked.kind === 'asked' || asked.kind === 'queued') set(agent.session_id, wait);
  return asked;
}

/* Drops the wait, as when the person ends the agent now or keeps it. */
export function forgetReportThenEnd(sessionId: string): void {
  if (waits.has(sessionId)) set(sessionId, null);
}

/* The waiting `wait` once the agent's newest row is read, or null when no
   report can come: the row itself then says why (reportBlock). */
function afterRow(agent: InboxAgent, wait: Wait): Wait | null {
  if (reportBlock(agent)) return null;
  const now = agent.sub_session_report;
  const report = now?.asked_at && now.asked_at !== wait.askedBefore ? now : null;
  if (!report?.asked_at) {
    /* The row doesn't show the press yet. Once it did, the sidecar took the
       press back, or a newer turn of the user's made the report old. */
    return wait.report ? { ...wait, phase: wait.report.arrived_at ? 'changed' : 'not_asked' } : wait;
  }
  const sincePress = Date.parse(agent.state_since) > Date.parse(report.asked_at);
  const askedTurn = wait.askedTurn || (agent.group === 'working' && sincePress);
  const over = askedTurn && sincePress && !report.arrived_at && agent.group === 'idle' && !agentWorks(agent);
  return { ...wait, report, askedTurn, ...(over && { phase: 'no_report' }) };
}

/* Whether the report this wait asked for arrived and the agent is at rest. */
function reported(agent: InboxAgent, { report }: Wait): boolean {
  return Boolean(report?.arrived_at) && agent.group === 'idle' && !agent.text_on_its_way;
}

/* Whether `check` finds something the person never agreed to lose. The lists
   of files are cut short, so a file may count as new that isn't. */
function losesMore(check: CloseCheck, agreed: CloseCheck): boolean {
  const more = (now: readonly string[] = [], before: readonly string[] = []) => now.some(name => !before.includes(name));
  return more(check.open_asks.map(ask => ask.ask_id), agreed.open_asks.map(ask => ask.ask_id))
    || more(check.uncommitted_files, agreed.uncommitted_files) || more(check.unread_folders, agreed.unread_folders)
    || (check.uncommitted_count ?? 0) > (agreed.uncommitted_count ?? 0);
}

async function endReported(agent: InboxAgent, waiting: Wait): Promise<void> {
  const sessionId = agent.session_id;
  const wait: Wait = { ...waiting, triedOn: agent };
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
  /* A turn that started since: a newer row says when it is over. It may have
     come while the check ran, and this change has the window look again. */
  if (check.running_turn) return set(sessionId, wait);
  if (losesMore(check, wait.agreed)) return set(sessionId, { ...wait, phase: 'changed' });
  const ended = await endAgent(sessionId, check.open_asks.map(ask => ask.ask_id));
  if (!still()) return;
  if (ended.ok || ended.reason === 'not_found') set(sessionId, null);
  else set(sessionId, { ...wait, phase: ended.reason === 'close_check_changed' ? 'changed' : 'failed' });
}

/* Mounted once for the window. Ends each waiting sub-session whose report
   arrived, and leaves the wait of one that can't send it. */
export function useReportThenEnd(agents: readonly InboxAgent[], live: boolean): void {
  const seen = useSyncExternalStore(subscribe, () => changes);
  useEffect(() => {
    if (!live) return;
    for (const agent of agents) {
      const wait = waits.get(agent.session_id);
      if (!wait) continue;
      if (agent.group === 'ended') { set(agent.session_id, null); continue; }
      if (wait.phase !== 'waiting') continue;
      const next = afterRow(agent, wait);
      if (next?.phase !== 'waiting') set(agent.session_id, next);
      else if (reported(agent, next) && next.triedOn !== agent) void endReported(agent, next);
      /* Only what the row showed changed, which nothing draws. */
      else waits.set(agent.session_id, next);
    }
  }, [agents, live, seen]);
}

/* Where the session's wait stands, or null with none. */
export function useReportThenEndPhase(sessionId: string): ReportThenEndPhase | null {
  return useSyncExternalStore(subscribe, () => waits.get(sessionId)?.phase ?? null);
}
