// How a scheduled task stands, worked out once for every place that shows it
// or acts on it: the status badge, the run alert, the row and its menu, the
// detail page and keep-awake. `task.state` is the server's: active | paused |
// auto_paused | missed | done | disabled (its account can't be found, so it
// can never run).

// Outcomes after which some of the run's actions may have happened.
const MAY_HAVE_ACTED = new Set(['failed_during_execution', 'interrupted', 'uncertain']);

type Schedule = {
  state: string;
  cadence: string;
  running?: boolean;
  nextRunAt?: string | null;
  actions?: string[];
  lastError?: string | null;
  lastRun?: { outcome: string; status: string } | null;
};

// How the latest finished run ended, when that needs saying: 'limit' (it
// stopped at a step, token or continuation limit), 'approval' (its changes
// went unapproved), 'partial' (it failed after it may have acted) or
// 'failed'. The server records the first two as failed too. A task whose
// only runs gave their slot back has no `lastRun`, just the error.
function lastEnding(task: Schedule) {
  const run = task.lastRun;
  if (!run) return task.lastError ? 'failed' : null;
  if (run.outcome === 'partial_refusal') return 'partialRefusal';
  if (run.outcome === 'task_refused') return 'taskRefused';
  if (run.status !== 'failed') return null;
  if (run.outcome === 'stopped_at_limit') return 'limit';
  if (run.outcome === 'waiting_for_user') return 'waiting';
  if (run.outcome === 'writes_refused') return 'approval';
  return MAY_HAVE_ACTED.has(run.outcome) ? 'partial' : 'failed';
}

// A one-off with no time left to run at can't be resumed: the server refuses.
// It takes Run now, or Edit for a new time.
function timeLeft(task: Schedule, now: number) {
  if (task.cadence !== 'once') return true;
  const at = Date.parse(task.nextRunAt ?? '');
  return !(Number.isFinite(at) && at <= now);
}

/**
 * @param {object} task a schedule from the server
 * @returns {{ state: string, running: boolean, lastEnding: string | null, canPause: boolean, canResume: boolean, canRun: boolean }}
 */
export function scheduleStatus(task: Schedule, now = Date.now()) {
  const { state, actions } = task;
  // The server says which of pause and resume it allows; one that predates
  // `actions` allows what its state does.
  const allows = Array.isArray(actions)
    ? (action: string) => actions.includes(action)
    : (action: string) => (action === 'pause'
      ? state === 'active'
      : (state === 'paused' || state === 'auto_paused') && timeLeft(task, now));
  return {
    state,
    running: !!task.running,
    lastEnding: lastEnding(task),
    canPause: allows('pause'),
    canResume: allows('resume'),
    // A disabled task fails before it starts, so the server refuses Run now.
    canRun: state !== 'disabled',
  };
}

// Whether the user has something to do: a pause after failures, a missed or
// broken task, or a last run that didn't end well.
export function needsAttention(task: Schedule) {
  if (task.running) return false;
  const { state, lastEnding: ending } = scheduleStatus(task);
  return ['auto_paused', 'missed', 'disabled'].includes(state) || (state === 'active' && !!ending);
}
