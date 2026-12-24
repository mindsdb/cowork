import { readScreenTurn, readScreenVerdict, screenOf } from './claude-screen';
import type { TypingTerminal } from './launcher';

/* How long after the user's last key Cowork ends a process nobody asked it to
   end in the agent's terminal. */
export const TERMINAL_KEY_QUIET_MS = 1_000;

/* What on a Claude Code terminal's screen holds the end of its process:
   `unsent_text`, words the user typed and hasn't sent, which the end would
   lose, or `terminal_busy`, a turn, a dialog, a key just typed or a screen
   Cowork can't read, which a later read settles. */
export type TerminalHold = 'unsent_text' | 'terminal_busy';

export type CheckedTerminal = Pick<TypingTerminal, 'editorMode' | 'inputMark' | 'keyAgeMs' | 'screen' | 'userKeysSince'>;

/* What holds the end of the process in `terminal`, or null for nothing. The
   last check runs in the caller's step, so an end right after the answer cuts
   no key typed during the read. */
export async function terminalHold(terminal: CheckedTerminal): Promise<TerminalHold | null> {
  const mark = terminal.inputMark();
  if (terminal.keyAgeMs() < TERMINAL_KEY_QUIET_MS) return 'terminal_busy';
  const editorMode = await terminal.editorMode();
  const screen = screenOf(await terminal.screen());
  const verdict = readScreenVerdict(screen, editorMode);
  if (verdict.kind === 'text') return 'unsent_text';
  if (verdict.kind !== 'clear' || readScreenTurn(screen, editorMode) === 'working' || terminal.userKeysSince(mark)) return 'terminal_busy';
  return null;
}
