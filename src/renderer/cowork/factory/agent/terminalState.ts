import { stoppedStartAgain, type InboxAgent } from '../inbox/inboxModel';
import { offersNoteResume } from '../resume/NoteResumeButton';

/* An open ask can put a stopped agent in Needs you. A restored agent
   waiting for input is Idle, even when it offers Resume. */
function stopped(row: InboxAgent): boolean {
  return row.group === 'stopped' || row.state === 'stopped' || row.state === 'interrupted';
}

/* A stopped Codex setup still has a step to complete. Keep its action in
   the Terminal, even when desktop main has no tab for it. */
export function terminalHasChat(row: InboxAgent | null | undefined): boolean {
  return !!row && (row.harness === 'claude_code' || row.harness === 'codex_tab')
    && (row.group === 'ended' || stopped(row))
    && !row.records_deleted && !row.trust_step && stoppedStartAgain(row) === null;
}

/* A missing transcript changes the note's action to Start new agent. */
export function terminalCanResume(row: InboxAgent | null | undefined): boolean {
  return !!row && stopped(row) && offersNoteResume(row) && row.line_code !== 'transcript_missing';
}
