// Anton's desktop tool, the desktop's side (ENG-5836; contract: __fixtures__/desktop-bridge, from
// cowork-server). cowork-server POSTs each request to the computer bridge's /voice/anton with its key
// and holds it open; this answers. look and history are main's own (the world model, the store); show
// is a feed card; tell and do go to the voice call in the main window (its speech, its request groups),
// and tell with no call up becomes a feed card. Every request is kept in the store with source "anton".
// Replies: {ok: true, id, op, result} or {ok: false, id, op, error: {code, message}}.
import type { VoiceStore } from './voice-store';

export type AntonOp = 'look' | 'do' | 'tell' | 'show' | 'history' | 'cancel';
export type AntonCode = 'no_desktop' | 'computer_off' | 'busy_typing' | 'timeout' | 'stopped' | 'bad_request';
export interface AntonRequest { id: string; op: AntonOp; source: 'anton'; task_id?: string; [field: string]: unknown }
export type AntonReply =
  | { ok: true; id: string; op: AntonOp; result: Record<string, unknown> }
  | { ok: false; id: string; op: AntonOp | ''; error: { code: AntonCode; message: string } };

/** How long each op may take (the server's own limits; it gives up at these). */
export const ANTON_TIMEOUT_MS: Record<AntonOp, number> = { look: 10_000, do: 180_000, tell: 5_000, show: 5_000, history: 5_000, cancel: 5_000 };
const OPS = new Set<AntonOp>(['look', 'do', 'tell', 'show', 'history', 'cancel']);
const ID = /^d-[A-Za-z0-9_-]{1,64}$/;
const HISTORY_MOST = 20;

export interface VoiceAntonDeps {
  store(): VoiceStore | null;
  /** Computer control is on (and the helper runs). */
  computerOn(): boolean;
  /** What's on screen, from the world model (computer-nav planGiven's stage and windows); null: can't read. */
  world(app: string): Promise<{ app: string; window?: string; focused?: string; windows?: { app: string; title?: string }[] } | null>;
  /** A picture of the screen (or the app's window), on request; null: none. */
  screenshot(app: string): Promise<{ media_type: 'image/jpeg' | 'image/png'; data: string } | null>;
  /** tell, do and cancel, answered by the voice call in the main window; null: no window to ask. */
  renderer(request: AntonRequest, timeoutMs: number): Promise<{ ok: boolean; result?: Record<string, unknown>; error?: { code?: string; message?: string } } | null>;
  now?(): number;
}

const fail = (id: string, op: AntonOp | '', code: AntonCode, message: string): AntonReply => ({ ok: false, id, op, error: { code, message } });
const str = (v: unknown, most: number) => (typeof v === 'string' ? v.slice(0, most) : '');
const CODES = new Set<AntonCode>(['no_desktop', 'computer_off', 'busy_typing', 'timeout', 'stopped', 'bad_request']);

/** The request, checked; or what's wrong with it. */
export function parseAntonRequest(body: unknown): AntonRequest | { bad: string; id: string; op: AntonOp | '' } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const id = typeof b.id === 'string' && ID.test(b.id) ? b.id : '';
  const op = typeof b.op === 'string' && OPS.has(b.op as AntonOp) ? (b.op as AntonOp) : '';
  if (!id) return { bad: '`id` must be a d- id.', id: '', op };
  if (!op) return { bad: '`op` must be one of look, do, tell, show, history, cancel.', id, op };
  if (b.source !== 'anton') return { bad: '`source` must be "anton".', id, op };
  if (op === 'do' && !str(b.request, 1000).trim()) return { bad: '`request` is required.', id, op };
  if (op === 'tell' && !str(b.text, 2000).trim()) return { bad: '`text` is required.', id, op };
  if (op === 'show') {
    const w = b.widget as { form?: unknown; title?: unknown } | undefined;
    if (!w || (w.form !== 'feed_card' && w.form !== 'widget')) return { bad: '`widget.form` must be one of feed_card, widget.', id, op };
    if (!str(w.title, 200).trim()) return { bad: '`widget.title` is required.', id, op };
  }
  if (op === 'cancel' && !Array.isArray(b.ids)) return { bad: '`ids` is required.', id, op };
  return { ...b, id, op, source: 'anton' } as AntonRequest;
}

/** The store's events that match the words asked, newest first, as history items. */
export function historyItems(events: { id: string; at_ms: number; kind: string; text?: string; anchor?: unknown }[], query: string, limit: number) {
  const words = query.toLowerCase().split(/\W+/).filter((w) => w.length > 2);
  const scored = events
    .filter((e) => typeof e.text === 'string' && e.text.trim() && e.kind !== 'speech')
    .map((e) => ({ e, score: words.length ? words.filter((w) => String(e.text).toLowerCase().includes(w)).length : 1 }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || b.e.at_ms - a.e.at_ms)
    .slice(0, Math.max(1, Math.min(HISTORY_MOST, limit)));
  return scored.map(({ e }) => ({ id: e.id, kind: e.kind === 'anchor' ? 'anchor' as const : e.kind === 'anton' ? 'request' as const : 'event' as const, text: String(e.text).slice(0, 400), at: e.at_ms / 1000 }));
}

export function createVoiceAnton(deps: VoiceAntonDeps) {
  const now = () => (deps.now ? deps.now() : Date.now());
  /** A feed card: what Anton told or showed the person, kept in the store (the feed reads it). */
  const card = (r: AntonRequest, text: string, ttlS: number) => {
    deps.store()?.write({ kind: 'anton', by: 'conversation', source: 'anton', feed: true, op: r.op, request_id: r.id, text, expires_at_ms: now() + ttlS * 1000 });
    return now() / 1000 + ttlS;
  };
  const ttl = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.min(3600, v) : d);

  async function answer(r: AntonRequest): Promise<AntonReply> {
    const { id, op } = r;
    if (op === 'history') {
      const items = historyItems(deps.store()?.recent(200) ?? [], str(r.query, 500), typeof r.limit === 'number' ? r.limit : 5);
      return { ok: true, id, op, result: { items } };
    }
    if (op === 'show') {
      const w = r.widget as { title: string; body?: string };
      const expires = card(r, [str(w.title, 200), str(w.body, 1000)].filter(Boolean).join(': '), ttl(r.ttl_s, 60));
      return { ok: true, id, op, result: { shown: true, expires_at: expires } };
    }
    if ((op === 'look' || op === 'do') && !deps.computerOn()) return fail(id, op, 'computer_off', 'Computer control is off on this desktop.');
    if (op === 'look') {
      const app = str(r.app, 120);
      const world = await deps.world(app);
      if (!world) return fail(id, op, 'no_desktop', "The desktop couldn't read the screen.");
      const shot = r.screenshot === true ? await deps.screenshot(app) : null;
      return { ok: true, id, op, result: { world, ...(shot ? { screenshot: shot } : {}) } };
    }
    // tell, do, cancel: the voice call's.
    const asked = await deps.renderer(r, ANTON_TIMEOUT_MS[op]);
    if (op === 'tell') {
      if (asked?.ok && asked.result?.said === true) return { ok: true, id, op, result: { said: true, ...(typeof asked.result.expires_at === 'number' ? { expires_at: asked.result.expires_at } : {}) } };
      // No call up (or it couldn't say it in time): the feed shows it instead.
      card(r, str(r.text, 2000), ttl(r.ttl_s, 30));
      return { ok: true, id, op, result: { said: false } };
    }
    if (!asked) return fail(id, op, op === 'do' ? 'no_desktop' : 'timeout', op === 'do' ? "The desktop's voice isn't running." : 'Nobody answered.');
    if (!asked.ok) {
      const code = CODES.has(asked.error?.code as AntonCode) ? asked.error!.code as AntonCode : 'bad_request';
      return fail(id, op, code, str(asked.error?.message, 300) || 'It did not go through.');
    }
    if (op === 'cancel') return { ok: true, id, op, result: { cancelled: typeof asked.result?.cancelled === 'number' ? asked.result.cancelled : 0 } };
    const res = asked.result ?? {};
    return {
      ok: true, id, op,
      result: {
        result: str(res.result, 1000) || 'Done.',
        changed: Array.isArray(res.changed) ? res.changed.filter((c): c is string => typeof c === 'string').slice(0, 20).map((c) => c.slice(0, 300)) : [],
        ...(res.lane === 'background' || res.lane === 'foreground' ? { lane: res.lane } : {}),
      },
    };
  }

  return {
    async handle(body: unknown): Promise<AntonReply> {
      const parsed = parseAntonRequest(body) as AntonRequest | { bad: string; id: string; op: AntonOp | '' };
      if (typeof parsed.bad === 'string') return fail(parsed.id, parsed.op as AntonOp | '', 'bad_request', parsed.bad);
      const r = parsed as AntonRequest;
      // Every request is kept, from Anton (never the text it asks to type: only what it asked).
      if (r.op !== 'cancel') deps.store()?.write({ kind: 'anton', by: 'conversation', source: 'anton', op: r.op, request_id: r.id, text: `Anton asked: ${r.op}${r.op === 'do' ? ` ${str(r.request, 300)}` : ''}` });
      try {
        return await answer(r);
      } catch {
        return fail(r.id, r.op, 'no_desktop', 'The desktop failed to answer.');
      }
    },
  };
}
export type VoiceAnton = ReturnType<typeof createVoiceAnton>;
