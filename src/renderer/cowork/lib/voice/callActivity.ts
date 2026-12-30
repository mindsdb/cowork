// What Anton is doing for a voice call (ENG-5766): the call's requests show
// no bubble in the chat, so the call's card shows the work instead, and a tap
// on it has Anton say how it's going.
//
// `works` is the call's work still running (callWork.js `all()`, oldest
// first), `tasks` the tasks loaded here. The latest work counts: it is what
// the person asked for last.

const MAX_STEP_CHARS = 90;

type Turn = {
  role: string;
  steps?: { label?: string; badge?: string; status?: string }[];
  currentThought?: string;
};
type Task = { id: string; title?: string; messages?: Turn[] };
type Activity = { works: { taskId?: string; request: string }[]; tasks: Task[] };

const clip = (text: unknown, max: number) => {
  const said = String(text ?? '').replace(/\s+/g, ' ').trim();
  return said.length > max ? `${said.slice(0, max - 1)}…` : said;
};

function runningTurn(task: Task | null | undefined) {
  return (task?.messages || []).find((m) => m.role === '_streaming') || null;
}

// The step running now, else the latest one, by its label.
function currentStep(turn: Turn | null) {
  const steps = (turn?.steps || []).filter((s) => s.label || s.badge);
  const running = [...steps].reverse().find((s) => s.status === 'in_progress');
  const step = running || steps.at(-1);
  return step ? clip(step.label || step.badge, MAX_STEP_CHARS) : '';
}

/**
 * `{step, request, count}` for the card: the current step of the call's
 * latest work (or '' before it has one), what was asked, and how many pieces
 * of work are running. Null with nothing running.
 */
export function callActivity({ works, tasks }: Activity) {
  const running = (works || []).filter(Boolean);
  if (!running.length) return null;
  const work = running.at(-1)!;
  const task = work.taskId ? (tasks || []).find((t) => t.id === work.taskId) : null;
  return { step: currentStep(runningTurn(task)), request: clip(work.request, 120), count: running.length };
}

/** What a tap's spoken update is about: each running request, its task and its steps so far. '' with none. */
export function describeCallActivity({ works, tasks, maxSteps = 6 }: Activity & { maxSteps?: number }) {
  const running = (works || []).filter(Boolean);
  if (!running.length) return '';
  return running.map((work) => {
    const task = work.taskId ? (tasks || []).find((t) => t.id === work.taskId) : null;
    const turn = runningTurn(task);
    const steps = (turn?.steps || []).filter((s) => s.label || s.badge).slice(-maxSteps)
      .map((s) => `${clip(s.label || s.badge, MAX_STEP_CHARS)}${s.status === 'in_progress' ? ' (now)' : ''}`);
    const where = task?.title ? ` in "${clip(task.title, 80)}"` : '';
    const lines = [`Working on "${clip(work.request, 200)}"${where}.`];
    lines.push(steps.length ? `Steps so far: ${steps.join('; ')}.` : 'Just starting.');
    if (turn?.currentThought) lines.push(`Thinking: ${clip(turn.currentThought, 200)}`);
    return lines.join(' ');
  }).join('\n');
}
