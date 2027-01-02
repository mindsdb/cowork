import { diagnostic } from '../../shared/diagnostics';
import type { PicksRestartHold, PicksRestartOutcome, PicksRestartRequest } from '../../shared/factory-launch';
import { readScreenTurn, readScreenVerdict, screenOf } from './claude-screen';
import type { TypingTerminal } from './launcher';
import type { AgentRestart } from './plan-restart';
import type { TurnSlot, TypingTurns } from './tray-send';

/*
 * The start again of a running Claude Code agent on the model, effort and
 * Ultracode the window saved for it. Claude Code takes them only as it
 * starts, and Cowork types neither /model nor /effort, which would write the
 * user's own settings. So main ends the process and resumes its conversation
 * (the launcher's restartForPicks), and the sidecar's relaunch answer carries
 * the picks.
 *
 * The sidecar decides when the agent has nothing the end would cut
 * (`picks_restart_due`, cowork-server's cowork/factory/agent_rest.py), and
 * the window asks here. Main adds what only it can see, on the Terminal's
 * screen: a turn or dialog the row doesn't show yet, a key just typed, and
 * text the user hasn't sent. It holds the terminal's typing turn from that
 * check through the restart, so a queued message is typed into the new
 * process and never into the one that ends. Restart now skips the checks.
 *
 * Nothing is typed after the restart: the agent waits at its prompt, or
 * offers Continue for a turn that Restart now cut.
 */

/* How long after the user's last key a restart that nobody clicked waits. */
export const PICKS_RESTART_KEY_QUIET_MS = 1_000;

const LOGGER = 'main.factory.picks-restart';

type CheckedTerminal = Pick<TypingTerminal, 'editorMode' | 'inputMark' | 'keyAgeMs' | 'screen' | 'userKeysSince'>;

export interface PicksRestartDeps {
  /* Ends the process of the agent's launch and resumes its conversation. It
     throws only once it began to end the process. */
  readonly restart: (sessionId: string, launchSeq: number) => Promise<AgentRestart>;
  /* The agent's terminal while its process runs, or null. */
  readonly terminal: (sessionId: string) => CheckedTerminal | null;
  readonly typingTurns: Pick<TypingTurns, 'take'>;
}

export interface PicksRestartService {
  request(request: PicksRestartRequest): Promise<PicksRestartOutcome>;
}

/* What on the terminal's screen holds the restart, or null for nothing. */
async function terminalHold(terminal: CheckedTerminal): Promise<PicksRestartHold | null> {
  const mark = terminal.inputMark();
  if (terminal.keyAgeMs() < PICKS_RESTART_KEY_QUIET_MS) return 'terminal_busy';
  const editorMode = await terminal.editorMode();
  const screen = screenOf(await terminal.screen());
  const verdict = readScreenVerdict(screen, editorMode);
  if (verdict.kind === 'text') return 'unsent_text';
  if (verdict.kind !== 'clear' || readScreenTurn(screen, editorMode) === 'working' || terminal.userKeysSince(mark)) return 'terminal_busy';
  return null;
}

export function createPicksRestart(deps: PicksRestartDeps): PicksRestartService {
  /* The request that runs for each agent. Every view of the store asks for
     the same agent, so a second request takes the first one's outcome. */
  const running = new Map<string, { readonly now: boolean; readonly outcome: Promise<PicksRestartOutcome> }>();

  async function end({ sessionId, launchSeq }: PicksRestartRequest): Promise<PicksRestartOutcome> {
    let restarted: AgentRestart;
    try {
      restarted = await deps.restart(sessionId, launchSeq);
    } catch (error) {
      diagnostic(LOGGER, 'ERROR', 'factory_picks_restart_threw', { session_id: sessionId }, error);
      return { kind: 'not_restarted', reason: 'unavailable', ended: true };
    }
    const { ended, result } = restarted;
    if (result.ok) return { kind: 'restarted' };
    if (ended) diagnostic(LOGGER, 'WARNING', 'factory_picks_restart_failed', { session_id: sessionId, relaunch_reason: result.reason });
    return { kind: 'not_restarted', reason: result.reason, ended };
  }

  async function atRest(request: PicksRestartRequest, slot: TurnSlot): Promise<PicksRestartOutcome> {
    /* The typing this one waited behind pressed Enter, so a turn starts. */
    if (slot.afterEnter) return { kind: 'held', reason: 'terminal_busy' };
    const terminal = deps.terminal(request.sessionId);
    if (!terminal) return { kind: 'not_restarted', reason: 'not_found', ended: false };
    const reason = await terminalHold(terminal);
    return reason ? { kind: 'held', reason } : end(request);
  }

  return {
    request(request) {
      const { sessionId, now } = request;
      const begun = running.get(sessionId);
      /* A click goes on over a check that may hold. The launcher ends a
         launch's process once, whoever asks. */
      if (begun && (begun.now || !now)) return begun.outcome;
      const slot: TurnSlot = { afterEnter: false, entered: false };
      const outcome = now ? end(request) : deps.typingTurns.take(sessionId, slot, () => atRest(request, slot));
      const mine = { now, outcome };
      running.set(sessionId, mine);
      const done = () => { if (running.get(sessionId) === mine) running.delete(sessionId); };
      void outcome.then(done, done);
      return outcome;
    },
  };
}
