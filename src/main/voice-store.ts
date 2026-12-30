/*
 * The call's context store (ENG-5836 P3): what was said, planned, done and seen, in order, as the
 * catalog's `store_event`s. One writer per kind (`by`): the conversation writes utterances and speech,
 * the planner plans and queue ops, the executor actions and results, the canvas widgets. App memory
 * only: a ring of the last events. Dev builds also append each event to a JSONL file (the call log's
 * folder), as the call log does; a packaged build keeps nothing on disk.
 */

export type StoreKind = 'utterance' | 'speech' | 'goal' | 'plan' | 'queue_op' | 'action' | 'result' | 'world' | 'anchor' | 'demonstration' | 'progress' | 'widget' | 'lesson' | 'group' | 'anton';
export type StoreBy = 'executor' | 'planner' | 'conversation' | 'canvas' | 'person';
export interface StoreEvent { id: string; at_ms: number; kind: StoreKind; by: StoreBy; goal_id?: string; text?: string; [field: string]: unknown }

/** Who may write each kind (the single-writer rule). */
export const STORE_WRITERS: Record<StoreKind, StoreBy[]> = {
  utterance: ['conversation', 'person'], speech: ['conversation'], goal: ['planner', 'conversation'], plan: ['planner'], queue_op: ['planner', 'person'],
  action: ['executor'], result: ['executor'], world: ['executor'], anchor: ['executor', 'planner'], demonstration: ['executor'], progress: ['executor'],
  widget: ['canvas'], lesson: ['planner'], group: ['planner'],
  // Anton's desktop tool (voice-anton.ts): its requests, and what it told or showed the person.
  anton: ['conversation'],
};
export const STORE_MOST = 500;
const TEXT_MOST = 2_000;

export function createVoiceStore({ now, append = null, most = STORE_MOST }: { now: () => number; append?: ((line: string) => Promise<void>) | null; most?: number }) {
  let events: StoreEvent[] = [];
  let seq = 0;
  return {
    /** Adds an event; refused (null) when `by` isn't one of the kind's writers. */
    write(e: { kind: StoreKind; by: StoreBy; goal_id?: string; text?: string; [field: string]: unknown }): StoreEvent | null {
      if (!STORE_WRITERS[e.kind]?.includes(e.by)) return null;
      const event: StoreEvent = { ...e, kind: e.kind, by: e.by, ...(typeof e.text === 'string' ? { text: e.text.slice(0, TEXT_MOST) } : {}), id: `s${++seq}`, at_ms: now() };
      events = [...events, event].slice(-most);
      void append?.(`${JSON.stringify(event)}\n`).catch(() => {});
      return event;
    },
    /** The newest events (of some kinds), oldest first. */
    recent(n = 50, kinds?: StoreKind[]): StoreEvent[] { return (kinds ? events.filter((e) => kinds.includes(e.kind)) : events).slice(-n); },
    clear() { events = []; },
  };
}

export type VoiceStore = ReturnType<typeof createVoiceStore>;
