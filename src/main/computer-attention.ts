/*
 * Where the person's attention is while they speak (owner live test: "have
 * instructions that can span the user showing/controlling where things are
 * before letting go of control"). Passive: speech starting takes a snapshot
 * (the helper's `attention`, contract v1.9: front window, focused element and
 * its selection, the element under the pointer, the clipboard's change count,
 * never its contents), then a short timeline of what changed while they
 * spoke. The instruction that follows takes it; nothing takes it within
 * ATTENTION_KEEP_MS (small talk) and it is dropped. Only read here: the task
 * acts on it.
 */

/** One look: what the helper said, flattened. */
export type AttentionEntry = {
  t: number;
  app: string;
  pid: number | null;
  window: string;
  window_id: number | null;
  /** ENG-5836 (teach): the page or file the window shows, where the app says. */
  url?: string;
  space: number | null;
  focused: { role: string; name: string; selection?: string } | null;
  under: { role: string; name: string; app: string; window_id: number | null; bounds?: { x: number; y: number; width: number; height: number } } | null;
  pointer: { x: number; y: number } | null;
  clipboard_count: number | null;
  ms: number | null;
};

/** What an instruction takes: the snapshot at speech start, what changed while they spoke, and the targets shown in order. */
export type AttentionTake = {
  at: AttentionEntry;
  last: AttentionEntry;
  timeline: AttentionEntry[];
  pointed: { kind: 'pointed' | 'selected'; role: string; name: string; app: string; words: string; t: number }[];
  deictic: boolean;
  thin: boolean;
  line: string;
  frame?: { image: string; width?: number; height?: number };
};

export const ATTENTION_POLL_MS = 250;
export const ATTENTION_MAX_MS = 20_000;
export const ATTENTION_AFTER_MS = 1000;
export const ATTENTION_KEEP_MS = 30_000;
export const ATTENTION_MAX_ENTRIES = 40;
// Speech that starts again this soon after the last look goes on the same timeline: "this is the
// name… (pause) …and this is the email… now fill them" is one instruction shown in parts.
export const ATTENTION_CONTINUE_MS = 8000;
const NAME_MAX = 80;

// "this", "here", "that", "these", "it", "where I'm pointing": words that need where they look.
export const DEICTIC = /\b(?:this|that|these|those|here|there|it|where\s+i(?:'m|\s+am)\s+(?:pointing|looking)|what\s+i\s+(?:selected|highlighted|copied))\b/i;

const str = (v: unknown, most = NAME_MAX) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, most) : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null);

const boundsOf = (v: unknown) => {
  const b = obj(v);
  const [x, y, width, height] = [num(b?.x), num(b?.y), num(b?.width), num(b?.height)];
  return x !== null && y !== null && width !== null && height !== null && width > 0 && height > 0 ? { x, y, width, height } : null;
};

/** The helper's `attention` answer (or, from a helper without it, its `windows` answer) as one entry. */
export function attentionEntry(raw: unknown, t: number): AttentionEntry {
  const r = obj(raw) ?? {};
  const front = obj(r.front) ?? obj(r.frontmost);
  const own = front?.own === true;
  const win = obj(r.window);
  const focused = obj(r.focused);
  const under = obj(r.under_pointer);
  const pointer = obj(r.pointer);
  return {
    t,
    app: own ? '' : str(front?.app),
    pid: own ? null : num(front?.pid),
    window: str(win?.title),
    window_id: num(win?.id),
    ...(str(win?.url, 500) ? { url: str(win?.url, 500) } : {}),
    space: num(r.space),
    focused: focused && focused.secure !== true ? { role: str(focused.role, 30), name: str(focused.name), ...(str(focused.selection, 500) ? { selection: str(focused.selection, 500) } : {}) } : null,
    under: under ? { role: str(under.role, 30), name: str(under.name), app: str(under.app), window_id: num(under.window_id), ...(boundsOf(under.bounds) ? { bounds: boundsOf(under.bounds)! } : {}) } : null,
    pointer: pointer && num(pointer.x) !== null && num(pointer.y) !== null ? { x: Number(pointer.x), y: Number(pointer.y) } : null,
    clipboard_count: num(r.clipboard_count),
    ms: num(r.ms),
  };
}

const key = (e: AttentionEntry) => JSON.stringify([e.app, e.window_id ?? e.window, e.space, e.focused, e.under?.role, e.under?.name, e.clipboard_count]);

/** Whether `b` says something `a` didn't: focus, selection, window, desktop, what is under the pointer, the clipboard count. */
export const attentionChanged = (a: AttentionEntry | undefined, b: AttentionEntry): boolean => !a || key(a) !== key(b);

/** What a read said nothing useful about: no focused element, no selection, nothing named under the pointer. */
export const thinRead = (e: AttentionEntry): boolean => !e.focused?.name && !e.focused?.selection && !e.under?.name;

/**
 * The targets the person showed, in order: each new element under the
 * pointer that has a name, and each new selection, with the words they said
 * around it (`words`: the transcript as it grew, with times).
 */
export function pointedTargets(timeline: AttentionEntry[], words: { t: number; text: string }[] = []): AttentionTake['pointed'] {
  const out: AttentionTake['pointed'] = [];
  let lastUnder = '';
  let lastSel = '';
  const said = [...words].sort((a, b) => a.t - b.t);
  const around = (t: number, next: number) => {
    // What was added to the transcript from just before this target until the next one.
    const before = said.filter((w) => w.t <= t - 300).at(-1)?.text ?? '';
    const until = said.filter((w) => w.t < next).at(-1)?.text ?? said.at(-1)?.text ?? '';
    return str(until.startsWith(before) ? until.slice(before.length) : until, 120);
  };
  const marks: { e: AttentionEntry; kind: 'pointed' | 'selected' }[] = [];
  for (const e of timeline) {
    const u = e.under?.name ? `${e.under.app}|${e.under.role}|${e.under.name}` : '';
    if (u && u !== lastUnder) marks.push({ e, kind: 'pointed' });
    if (u) lastUnder = u;
    const s = e.focused?.selection ?? '';
    if (s && s !== lastSel) marks.push({ e, kind: 'selected' });
    lastSel = s;
  }
  marks.forEach(({ e, kind }, i) => {
    const next = marks[i + 1]?.e.t ?? Infinity;
    const target = kind === 'pointed' ? e.under! : { role: e.focused!.role, name: e.focused!.name, app: e.app };
    out.push({ kind, role: target.role, name: target.name, app: target.app || e.app, words: around(e.t, next), t: e.t });
  });
  return out.slice(-8);
}

/** The line a task leads its steps with: "While saying it the person was looking at X, selected Y, pointer over Z." */
export function attentionLine(take: Omit<AttentionTake, 'line'>): string {
  const e = take.at;
  const parts: string[] = [];
  if (e.app) parts.push(`looking at ${e.app}${e.window ? ` ("${e.window}")` : ''}`);
  if (e.focused?.name) parts.push(`the ${e.focused.role || 'control'} "${e.focused.name}" focused`);
  const selection = take.last.focused?.selection || e.focused?.selection;
  if (selection) parts.push(`text selected (${selection.length} characters, the input "selection")`);
  if (e.under?.name) parts.push(`the pointer over the ${e.under.role || 'control'} "${e.under.name}"${e.under.app && e.under.app !== e.app ? ` in ${e.under.app}` : ''}`);
  const shown = take.pointed.length > 1
    ? ` Shown in order: ${take.pointed.map((p, i) => `${i + 1}. the ${p.role || 'control'} "${p.name}"${p.words ? ` (saying "${p.words}")` : ''}`).join('; ')}.`
    : '';
  return parts.length || shown ? `While saying it the person was ${parts.join(', ') || 'pointing'}.${shown}` : '';
}

type Deps = {
  read: () => Promise<unknown>;
  now: () => number;
  frame?: (app: string) => Promise<{ image?: string; width?: number; height?: number } | null>;
  trace?: (event: string, fields: Record<string, unknown>) => void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
};

export function createAttention(deps: Deps) {
  const setTimer = deps.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>));
  let session = 0;
  let timeline: AttentionEntry[] = [];
  let startedAt = 0;
  let stopAt = Infinity;
  let timer: unknown = null;
  let frame: { image: string; width?: number; height?: number; t: number } | null = null;
  const costs: number[] = [];

  const look = async (mine: number) => {
    const began = deps.now();
    const raw = await deps.read().catch(() => null);
    if (mine !== session || !raw) return;
    costs.push(deps.now() - began);
    const entry = attentionEntry(raw, deps.now());
    if (attentionChanged(timeline.at(-1), entry) && timeline.length < ATTENTION_MAX_ENTRIES) timeline.push(entry);
  };
  const poll = (mine: number) => {
    timer = setTimer(() => {
      if (mine !== session) return;
      if (deps.now() >= Math.min(stopAt, startedAt + ATTENTION_MAX_MS)) return;
      void look(mine).finally(() => { if (mine === session) poll(mine); });
    }, ATTENTION_POLL_MS);
  };
  const drop = () => {
    session += 1;
    if (timer !== null) clearTimer(timer);
    timer = null;
    timeline = [];
    frame = null;
    costs.length = 0;
  };

  return {
    /** Speech started: a new snapshot (the old one, untaken, dropped), a frame beside it, then the timeline. */
    async start(): Promise<{ ok: true }> {
      const lastSeen = Math.max(timeline.at(-1)?.t ?? 0, stopAt === Infinity ? 0 : stopAt);
      if (timeline.length && deps.now() - lastSeen <= ATTENTION_CONTINUE_MS && deps.now() - startedAt <= ATTENTION_KEEP_MS) {
        // The same instruction, after a pause: the timeline goes on.
        if (timer !== null) clearTimer(timer);
        session += 1;
        const mine = session;
        stopAt = Infinity;
        poll(mine);
        return { ok: true };
      }
      drop();
      const mine = session;
      startedAt = deps.now();
      stopAt = Infinity;
      await look(mine);
      if (mine !== session) return { ok: true };
      poll(mine);
      const app = timeline[0]?.app;
      if (deps.frame && app) {
        void deps.frame(app).then((shot) => { if (mine === session && shot?.image) frame = { image: shot.image, width: shot.width, height: shot.height, t: deps.now() }; }).catch(() => {});
      }
      return { ok: true };
    },
    /** Speech stopped: the timeline runs a moment more (a click right after the last word), then stops. */
    stop(): { ok: true } {
      stopAt = deps.now() + ATTENTION_AFTER_MS;
      return { ok: true };
    },
    /**
     * The instruction landed: the snapshot, the timeline and the targets shown, once. The frame only
     * when the words point ("this", "here") and the read said too little to know what. Null when
     * there is none, or it is older than ATTENTION_KEEP_MS.
     */
    take(words: string, said: { t: number; text: string }[] = []): AttentionTake | null {
      const list = timeline;
      const shot = frame;
      const cost = costs.slice();
      const fresh = list.length && deps.now() - startedAt <= ATTENTION_KEEP_MS;
      drop();
      if (!fresh) return null;
      const at = list[0];
      const last = list[list.length - 1];
      const deictic = DEICTIC.test(words);
      const thin = thinRead(at) && thinRead(last);
      const pointed = pointedTargets(list, said);
      const base = { at, last, timeline: list, pointed, deictic, thin };
      const take: AttentionTake = { ...base, line: attentionLine(base), ...(deictic && thin && shot ? { frame: { image: shot.image, width: shot.width, height: shot.height } } : {}) };
      deps.trace?.('attention_take', {
        entries: list.length, pointed: pointed.length, deictic, thin, frame_sent: Boolean(take.frame),
        capture_ms: cost.length ? Math.round(cost.reduce((a, b) => a + b, 0) / cost.length) : null, captures: cost.length,
      });
      return take;
    },
    /** Dropped with nothing taken (the call ended). */
    discard(): void { drop(); },
  };
}
