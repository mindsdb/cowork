import { KEY_ECHO_MS } from '../../shared/factory-send-queue';
import { readBoxWritten, readScreenTurn, readScreenVerdict, screenOf, type ScreenSnapshot } from './claude-screen';
import type { TypingTerminal } from './launcher';
import { type WrittenPart, writtenParts } from './terminal-typing';

/* How long after the user's last key Cowork ends a process nobody asked it to
   end in the agent's terminal. */
export const TERMINAL_KEY_QUIET_MS = 1_000;

/* What on a Claude Code terminal's screen holds the end of its process:
   `unsent_text`, words the user typed and hasn't sent, which the end would
   lose, or `terminal_busy`, a turn, a dialog, a key just typed or a screen
   Cowork can't read, which a later read settles. */
export type TerminalHold = 'unsent_text' | 'terminal_busy';

export type CheckedTerminal = Pick<TypingTerminal, 'inputMark' | 'keyAgeMs' | 'screen' | 'userKeysSince'>;

/* The one of Cowork's own `texts` that a Claude Code box holds, exactly and
   alone, or undefined. A stop before the agent answered makes Claude Code put
   the interrupted prompt back in the box, and a box that holds only Cowork's
   prompt holds nothing of the user's. */
export function ownWordsIn(screen: ScreenSnapshot | null, texts: readonly string[]): readonly WrittenPart[] | undefined {
  return texts.map(text => writtenParts([{ kind: 'typed', text }], 'claude_code', 'empty'))
    .find(words => readBoxWritten(screen, '', words) === 'whole');
}

/* The screen answers for the key log only once the last key had KEY_ECHO_MS
   to show (redirects.ts's SendContext.screenOverKeys), and a Resume or a
   Pause's note can come right after Cowork's own stop key, so it waits out the
   rest. A key since `mark` ends the wait, as `current` does once it answers
   false, and the checks of the typing that follows refuse it. */
export async function waitOutLastKey(
  terminal: Pick<TypingTerminal, 'running' | 'typedSince' | 'keyAgeMs'>, mark: number, current: () => boolean,
  sleep: (ms: number) => Promise<void>,
): Promise<void> {
  while (current() && terminal.running() && !terminal.typedSince(mark)) {
    const left = KEY_ECHO_MS - terminal.keyAgeMs();
    if (left <= 0) return;
    await sleep(left);
  }
}

/* What holds the end of the process in `terminal`, or null for nothing.
   `ownTexts` are the prompts Cowork itself gave the agent (ownWordsIn). The
   end types nothing, so the box reads the same in vim's normal mode, where
   Cowork can't type. The last check runs in the caller's step, so an end
   right after the answer cuts no key typed during the read. */
export async function terminalHold(terminal: CheckedTerminal, ownTexts: readonly string[] = []): Promise<TerminalHold | null> {
  const mark = terminal.inputMark();
  if (terminal.keyAgeMs() < TERMINAL_KEY_QUIET_MS) return 'terminal_busy';
  const screen = screenOf(await terminal.screen());
  const verdict = readScreenVerdict(screen, 'normal');
  const own = verdict.kind === 'text' && ownWordsIn(screen, ownTexts) !== undefined;
  if (verdict.kind === 'text' && !own) return 'unsent_text';
  if ((verdict.kind !== 'clear' && !own) || readScreenTurn(screen, 'normal') === 'working' || terminal.userKeysSince(mark)) return 'terminal_busy';
  return null;
}
