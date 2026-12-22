// What is on the person's screen, for the voice operator (ENG-5770): with
// Computer control on, every /voice/operate request carries `screen`, the
// frontmost app that isn't this one, read as elements only by main
// (computer-nav.ts screen: its app, window title, focused control, the first
// labelled controls; never a field's value), and `work`, what Anton is doing
// in this app now.
//
// The read is cached and refreshed when the person starts speaking, so it is
// usually ready when their request is handed over. A request never waits for
// it longer than SCREEN_WAIT_MS: without it, it goes without.

export const SCREEN_WAIT_MS = 200;
// A refresh closer than this to the last one reuses it.
export const SCREEN_FRESH_MS = 1_500;
// The installed apps' names (main reads them every 10 minutes), sent as `installed_apps`.
export const APPS_FRESH_MS = 10 * 60_000;

/**
 * `read()` resolves main's answer ({screen} or {error}); `enabled()` says
 * whether Computer control is on. Returns `refresh()`, for the start of an
 * utterance, and `get()`, for a request: the screen, or null. `pick` and
 * `freshMs` make it hold another of main's answers the same way (the
 * installed apps: `pick: (a) => a?.apps`, read again after APPS_FRESH_MS).
 */
export function createScreenContext({
  read, enabled, now = Date.now, wait = (ms) => new Promise((r) => { setTimeout(r, ms); }),
  pick = (answer) => answer?.screen || null, freshMs = SCREEN_FRESH_MS,
}) {
  let cached = null;
  let at = -Infinity;
  let pending = null;
  // Why the last read gave nothing: main's own words, or how it failed.
  let lastWhy = 'not read yet';

  function refresh() {
    if (!enabled()) return null;
    if (pending) return pending;
    if (now() - at < freshMs) return Promise.resolve(cached);
    pending = Promise.resolve()
      .then(read)
      .then((answer) => {
        cached = pick(answer) || null;
        lastWhy = cached ? '' : String(answer?.error || 'nothing read');
        at = now();
        return cached;
      })
      .catch(() => { lastWhy = 'the read failed'; return null; })
      .finally(() => { pending = null; });
    return pending;
  }

  return {
    refresh,
    /** The screen for a request: a fresh read if one comes within SCREEN_WAIT_MS, else the last one, else null. */
    async get() {
      if (!enabled()) return null;
      const reading = refresh();
      if (!reading) return null;
      const fresh = await Promise.race([reading, wait(SCREEN_WAIT_MS).then(() => undefined)]);
      if (fresh === undefined && !cached) lastWhy = `no read within ${SCREEN_WAIT_MS} ms`;
      return fresh === undefined ? cached : fresh;
    },
    /** Why the last get() had nothing ('' when it had a screen). */
    why: () => (cached ? '' : lastWhy),
  };
}

const clip = (text, max) => {
  const said = String(text ?? '').replace(/\s+/g, ' ').trim();
  return said.length > max ? `${said.slice(0, max - 1)}…` : said;
};

/**
 * `work`: what Anton is doing in this app now: the running task (else the
 * one on screen), its status, and its current step or its last answer. Null
 * with neither.
 */
export function describeWork({ tasks = [], currentTask = null }) {
  const running = (tasks || []).find((t) => (t.messages || []).some((m) => m.role === '_streaming'));
  const task = running || currentTask;
  if (!task) return null;
  const messages = task.messages || [];
  const live = messages.find((m) => m.role === '_streaming');
  const steps = (live?.steps || []).filter((s) => s.label || s.badge);
  const step = [...steps].reverse().find((s) => s.status === 'in_progress') || steps.at(-1);
  const answer = [...messages].reverse().find((m) => m.role === 'assistant' && typeof m.content === 'string' && m.content.trim());
  return {
    task: clip(task.title || 'Untitled', 120),
    status: live ? 'running' : 'idle',
    ...(live && step ? { step: clip(step.label || step.badge, 120) } : {}),
    ...(!live && answer ? { result: clip(answer.content, 300) } : {}),
  };
}

// Longer than this, an answer is spoken in short and shown whole.
export const SPOKEN_ANSWER_CHARS = 280;

/**
 * The operator's answer as said and as shown: a short one is said whole; a
 * long one is said as its first sentences (up to SPOKEN_ANSWER_CHARS) with
 * a pointer to the screen, and shown whole (`detail`).
 */
export function splitAnswer(said) {
  const text = String(said ?? '').trim();
  if (text.length <= SPOKEN_ANSWER_CHARS) return { spoken: text, detail: '' };
  const sentences = text.match(/[^.!?]+[.!?]+(\s|$)/g) || [];
  let spoken = '';
  for (const sentence of sentences) {
    if ((spoken + sentence).length > SPOKEN_ANSWER_CHARS) break;
    spoken += sentence;
  }
  spoken = spoken.trim() || `${text.slice(0, SPOKEN_ANSWER_CHARS - 1).trim()}…`;
  return { spoken: `${spoken} The rest is on the screen.`, detail: text.slice(0, 2000) };
}

/**
 * Cowork itself, when it is the window in front (`screen.own`): what the
 * person sees in it, from the app's own state: the view, the task or
 * project open, and what is open beside it. Never a message's text.
 */
export function coworkInFront({ route, currentTask = null, selectedProject = null, browserPage = '', artifacts = [], settingsOpen = false }) {
  // Settings over everything: named, nothing read from it.
  if (settingsOpen) return { view: 'settings' };
  const view = route === 'task' && currentTask ? 'task' : route === 'projects' && selectedProject ? 'project' : String(route || 'home');
  const pane = [
    ...(browserPage ? [`browser on ${browserPage}`] : []),
    ...(artifacts || []).slice(0, 3).map((a) => `artifact "${clip(a?.title || 'Untitled', 80)}"`),
  ];
  return {
    view,
    ...(view === 'task' ? { task: clip(currentTask.title || 'Untitled', 200) } : {}),
    ...(view === 'project' ? { project: clip(selectedProject.name, 200) } : {}),
    ...(pane.length ? { pane: pane.join('; ') } : {}),
  };
}

/**
 * Whether Cowork's own window may show a secret, so look_at_screen must not
 * capture it: Settings is open (its keys can be revealed), or a password
 * field is in the page.
 */
// A field that hides what is typed, and the autocomplete hints a sign-in or sign-up field carries.
const HIDDEN_INPUT_TYPE = ['pass', 'word'].join('');
const SECRET_AUTOCOMPLETE = new Set(['current', 'new'].map((kind) => `${kind}-${HIDDEN_INPUT_TYPE}`));

/** Whether one input may hold a secret: a hidden-text field, or one hinted as a sign-in's. */
export function isSecretInput(input) {
  const type = String(input?.type || '').toLowerCase();
  const hint = String(input?.getAttribute?.('autocomplete') || '').toLowerCase().trim();
  return type === HIDDEN_INPUT_TYPE || SECRET_AUTOCOMPLETE.has(hint);
}

export function ownWindowSensitive(settingsOpen, doc = null) {
  if (settingsOpen) return true;
  try {
    return Array.from(doc?.querySelectorAll?.('input') || []).some(isSecretInput);
  } catch {
    return true;
  }
}

/** The screen for a request: Cowork in front describes itself from its state. */
export function withCowork(screen, state) {
  if (!screen?.own) return screen;
  return { ...screen, cowork: coworkInFront(state) };
}

/** look_at_screen's words beside the picture: which window, and which screen when there are several. */
export function lookedAt(shot) {
  const app = String(shot?.app || '').trim();
  const window = app ? `The frontmost ${app} window` : 'The frontmost window';
  if (!(shot?.displays > 1)) return `${window}.`;
  const which = shot.active_display ? 'the display the person is working on' : 'another display';
  return `${window}, on ${which} (${shot.displays} displays).`;
}

/**
 * A turn's screen, for a dev log line: whether it was sent and, if not, why
 * (Computer control off, not the desktop app on a Mac or a PC, main's reason), with the capabilities
 * sent and the app in front. Never a window's title or what anyone said.
 */
export function turnScreenDebug({ capabilities = [], ready, screen, why, status = null }) {
  const caps = Array.isArray(capabilities) ? capabilities : [];
  const reason = !caps.includes('open_app') ? 'not the desktop app on a Mac or a PC'
    : !ready ? 'Computer control is off, or its steps are not ready'
      : screen ? '' : String(why || 'nothing read');
  return {
    screen_sent: !!screen,
    why: reason || null,
    own: !!screen?.own,
    front_app: screen?.app ? String(screen.app).slice(0, 60) : null,
    capabilities: caps,
    // Main's view of Computer control: the server's switch and bridge, the helper, the permissions.
    registered: status ? status.registered === true : null,
    server_reason: status?.reason ? String(status.reason).slice(0, 40) : null,
    helper: status ? String(status.helper || '').slice(0, 20) : null,
    accessibility: status ? status.permissions?.accessibility === true : null,
    screen_recording: status ? status.permissions?.screen === true : null,
  };
}
