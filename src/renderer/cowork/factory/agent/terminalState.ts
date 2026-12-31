import { stoppedStartAgain, type InboxAgent } from '../inbox/inboxModel';
import { offersNoteResume } from '../resume/NoteResumeButton';
import type { HostedAgentRead } from './useHostedAgent';

/* An open ask can put a stopped agent in Needs you. A restored agent
   waiting for input is Idle, even when it offers Resume. */
function stopped(row: InboxAgent): boolean {
  return row.group === 'stopped' || row.state === 'stopped' || row.state === 'interrupted';
}

/* A trust step can stand in for a Codex restore. Once the user ends that
   agent, the previous conversation remains. An initial setup still owes
   its first instruction, and a stopped setup keeps its Terminal action. */
export function missingTerminalOutput(row: InboxAgent | null | undefined, status: HostedAgentRead): boolean {
  if (!row || row.records_deleted || (row.harness !== 'claude_code' && row.harness !== 'codex_tab')) return false;
  if (status.registry !== 'loaded' || status.starting) return false;
  if (status.hosted && (status.hosted.running || status.hasOutput !== false)) return false;
  if (row.group === 'ended') return !row.trust_step || !row.owes_start_line;
  return stopped(row) && !row.trust_step && stoppedStartAgain(row) === null;
}

/* A missing transcript changes the note's action to Start new agent. */
export function terminalCanResume(row: InboxAgent | null | undefined): boolean {
  return !!row && stopped(row) && offersNoteResume(row) && row.line_code !== 'transcript_missing';
}
