/*
 * One session's chat events as the sidecar sends them: the items of
 * SESSION_EVENTS_PATH's pages and the stream's frames, which one function on
 * the sidecar builds, so one parser reads both. The parser keeps the
 * envelope's session_id and partial_fields, which the ask cards' own frame
 * parser (asks/useFactoryAsks.ts) drops.
 */
import {
  PROMPT_SPAN_ORIGINS,
  SESSION_EVENT_KINDS,
  SESSION_EVENTS_PATH,
  TURN_OPENERS,
  type PromptSpan,
  type SessionEvent,
  type SessionEventCutField,
  type SessionEventKind,
  type SessionEventsPage,
} from '../../../../shared/factory-contract';
import { sessionRoute } from '../agents/agentsRequests';
import { MalformedBody, oneOf, record, text } from '../health/parseHelpers';

/* The fields `partial_fields` may name, in the order the sidecar writes them. */
const CUT_FIELDS = ['prompt', 'reply', 'input', 'output'] as const satisfies readonly SessionEventCutField[];

/** The page of `sessionId`'s events after `after`, as a route under BASE. */
export function sessionEventsRoute(sessionId: string, after: number): string {
  return `${sessionRoute(SESSION_EVENTS_PATH, sessionId)}?after=${after}`;
}

export function isSessionEventKind(value: unknown): value is SessionEventKind {
  return (SESSION_EVENT_KINDS as readonly unknown[]).includes(value);
}

function count(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new MalformedBody();
  return value;
}

function countOrNull(value: unknown): number | null {
  return value === undefined || value === null ? null : count(value);
}

function textOrNull(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new MalformedBody();
  return value;
}

/* A flag the sidecar leaves out while it is false. */
function flag(value: unknown): boolean {
  if (value === undefined) return false;
  if (typeof value !== 'boolean') throw new MalformedBody();
  return value;
}

function cutFields(value: unknown): SessionEventCutField[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new MalformedBody();
  return value.map(field => oneOf(CUT_FIELDS, field));
}

function span(value: unknown): PromptSpan {
  const { start, end, origin } = record(value);
  return { start: count(start), end: count(end), origin: oneOf(PROMPT_SPAN_ORIGINS, origin) };
}

/**
 * One chat event of the route or the stream. Throws MalformedBody for a
 * value that doesn't match the contract, a kind outside SESSION_EVENT_KINDS
 * included.
 */
export function parseSessionEvent(value: unknown): SessionEvent {
  const body = record(value);
  const data = record(body.data);
  const envelope = {
    seq: count(body.seq),
    at: text(body.at),
    session_id: text(body.session_id),
    harness: textOrNull(body.harness),
    source: text(body.source),
    prompt_id: textOrNull(body.prompt_id),
    partial_fields: cutFields(body.partial_fields),
  };
  const kind = oneOf(SESSION_EVENT_KINDS, body.kind);
  switch (kind) {
    case 'turn.started': {
      if (data.spans !== undefined && !Array.isArray(data.spans)) throw new MalformedBody();
      const command = textOrNull(data.command);
      if (command !== null && command !== 'compact') throw new MalformedBody();
      return { ...envelope, kind, data: {
        turn_index: count(data.turn_index),
        opened_by: oneOf(TURN_OPENERS, data.opened_by),
        prompt: textOrNull(data.prompt),
        spans: (data.spans ?? []).map(span),
        command,
      } };
    }
    case 'tool.used': {
      if (typeof data.success !== 'boolean') throw new MalformedBody();
      const measurement = textOrNull(data.measurement_source);
      if (measurement !== null && measurement !== 'hook' && measurement !== 'otel') throw new MalformedBody();
      return { ...envelope, kind, data: {
        tool_name: text(data.tool_name),
        tool_use_id: textOrNull(data.tool_use_id),
        turn_index: countOrNull(data.turn_index),
        success: data.success,
        input: data.input ?? null,
        output: textOrNull(data.output),
        from_agent: flag(data.from_agent),
        measurement_source: measurement,
      } };
    }
    case 'turn.ended':
      return { ...envelope, kind, data: {
        turn_index: count(data.turn_index),
        reason: text(data.reason),
        reply: textOrNull(data.reply),
        historical: flag(data.historical),
        phantom: flag(data.phantom),
        restored: flag(data.restored),
      } };
    case 'compacted':
      return { ...envelope, kind, data: { trigger: text(data.trigger) } };
    case 'conversation.started':
      return { ...envelope, kind, data: { opened_by: text(data.opened_by) } };
  }
}

/** A page of SESSION_EVENTS_PATH. Throws MalformedBody for a body that doesn't match. */
export function parseSessionEventsPage(value: unknown): SessionEventsPage {
  const body = record(value);
  if (!Array.isArray(body.items) || typeof body.more !== 'boolean') throw new MalformedBody();
  const items = body.items.map(parseSessionEvent);
  /* More rows with no item to continue from would ask for the same page forever. */
  if (body.more && items.length === 0) throw new MalformedBody();
  return { items, as_of_seq: count(body.as_of_seq), epoch: count(body.epoch), more: body.more };
}

/** Whether a turn that started after `seq` took a plan's held go away, as
 * the user's own prompt and Cowork's typed go do. Only a turn that another
 * session's message opened (`peer_message`) leaves the go held, which is
 * also how cowork-server's plan_picks.py reads it. */
export function tookHeldGo(events: readonly SessionEvent[], seq: number): boolean {
  return events.some(event => event.kind === 'turn.started' && event.seq > seq && event.data.opened_by !== 'peer_message');
}

/* What one `factory-event` frame means to one session's Chat: an event of
   its own to keep, a frame of anything else whose seq it has passed, with
   whether it names the session, as its own events of other kinds do, or a
   frame it can't read. A frame of another owner's event carries only its seq
   and the kind `stream.cursor`, so it reads as `other`. */
export type SessionFrame =
  | { kind: 'event'; event: SessionEvent }
  | { kind: 'other'; seq: number | null; own: boolean }
  | { kind: 'malformed' };

/** What `message`, a `factory-event` frame's data, means to `sessionId`'s Chat. */
export function readSessionFrame(message: string, sessionId: string): SessionFrame {
  let value: unknown;
  try {
    value = JSON.parse(message);
  } catch {
    return { kind: 'malformed' };
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { kind: 'malformed' };
  const frame = value as Record<string, unknown>;
  if (frame.session_id !== sessionId || !isSessionEventKind(frame.kind)) {
    const seq = typeof frame.seq === 'number' && Number.isSafeInteger(frame.seq) ? frame.seq : null;
    return { kind: 'other', seq, own: frame.session_id === sessionId };
  }
  try {
    return { kind: 'event', event: parseSessionEvent(frame) };
  } catch (error) {
    if (error instanceof MalformedBody) return { kind: 'malformed' };
    throw error;
  }
}
