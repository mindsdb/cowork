/*
 * The widget's typed requests, run by main (ENG-5748). The widget is a display
 * and control surface: it never holds the server's token or the window proof,
 * which the turn route requires. Main posts POST /api/v1/responses with
 * `computer: true` and its own headers (authHeader: the bearer and the
 * proof), reads the server-sent events and hands the widget only what it
 * shows: text, progress, the end or a failure. No model is named, so the
 * account's settings decide.
 */

import type { WidgetTurnEvent } from '../shared/computer-contract';

export const RESPONSES_PATH = '/api/v1/responses';
export const CANCEL_PATH = '/api/v1/responses/cancel';

export interface TurnDeps {
  serverPort(): number | null;
  authHeader(): Record<string, string>;
  fetch: typeof fetch;
}

export interface RunningTurn {
  /** Resolves with the conversation's id (or null) when the turn ends, however it ends. */
  done: Promise<string | null>;
  /** Stops reading and asks the server to cancel the turn. */
  cancel(): void;
}

/** One SSE frame's JSON payload, or null for a keepalive, `[DONE]` or a line that isn't JSON. */
export function parseSseFrame(block: string): Record<string, unknown> | null {
  const line = block.split('\n').find((l) => l.startsWith('data:'));
  if (!line) return null;
  const raw = line.slice(5).trim();
  if (!raw || raw === '[DONE]') return null;
  try {
    const value: unknown = JSON.parse(raw);
    return value && typeof value === 'object' ? value as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

/** What the widget sees of one server event, or null for one it doesn't show. */
export function widgetEventOf(msg: Record<string, unknown>): WidgetTurnEvent | 'end' | null {
  switch (msg.type) {
    case 'response.output_text.delta':
      return { type: 'chunk', text: typeof msg.delta === 'string' ? msg.delta : '' };
    case 'response.in_progress': {
      const text = typeof msg.message === 'string' ? msg.message : '';
      return text ? { type: 'progress', text: text.slice(0, 200) } : null;
    }
    case 'response.completed':
    case 'response.cancelled':
      return 'end';
    case 'response.failed':
      return {
        type: 'failed',
        message: String(msg.error || msg.message || 'The agent failed'),
        ...(typeof msg.code === 'string' ? { code: msg.code } : {}),
      };
    default:
      return null;
  }
}

/**
 * Runs one turn. `emit` gets every event for the widget, ending with `done` or
 * `failed`. `onActivity` fires on each frame, for the turn's idle clock.
 */
export function runComputerTurn(
  deps: TurnDeps,
  text: string,
  conversationId: string | null,
  emit: (event: WidgetTurnEvent) => void,
  onActivity: () => void = () => {},
): RunningTurn {
  const ctrl = new AbortController();
  let cid = conversationId;
  let cancelled = false;
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  const port = deps.serverPort();
  const done = (async (): Promise<string | null> => {
    if (!port) {
      emit({ type: 'failed', message: 'The Cowork server is not running.', code: 'server_unavailable' });
      return cid;
    }
    try {
      const res = await deps.fetch(`http://127.0.0.1:${port}${RESPONSES_PATH}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...deps.authHeader() },
        body: JSON.stringify({
          input: text,
          harness: 'anton',
          stream: true,
          conversation: conversationId,
          project: null,
          attachment_ids: [],
          computer: true,
        }),
        signal: ctrl.signal,
      });
      if (!res.ok || !res.body) {
        let message = `The request was refused (${res.status}).`;
        try {
          const body = await res.json() as { detail?: unknown; message?: unknown };
          const detail = typeof body.detail === 'string' ? body.detail : typeof body.message === 'string' ? body.message : '';
          if (detail) message = detail;
        } catch { /* not JSON */ }
        emit({ type: 'failed', message, code: `http_${res.status}` });
        return cid;
      }
      reader = res.body.getReader();
      const dec = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { done: finished, value } = await reader.read();
        if (cancelled) break;
        if (finished) break;
        buffer += dec.decode(value, { stream: true });
        const blocks = buffer.split('\n\n');
        buffer = blocks.pop() ?? '';
        for (const block of blocks) {
          const msg = parseSseFrame(block);
          if (!msg) continue;
          onActivity();
          if (msg.type === 'response.created') {
            const id = (msg.conversation_id ?? (msg.response as { id?: unknown } | undefined)?.id) as unknown;
            if (typeof id === 'string' && id) {
              cid = id;
              emit({ type: 'started', conversationId: id });
            }
            continue;
          }
          const event = widgetEventOf(msg);
          if (event === 'end') {
            emit({ type: 'done' });
            return cid;
          }
          if (event) emit(event);
          if (event?.type === 'failed') return cid;
        }
      }
      emit(cancelled ? { type: 'done' } : { type: 'failed', message: 'The response was interrupted before it finished.', code: 'interrupted' });
      return cid;
    } catch (error) {
      if (cancelled) emit({ type: 'done' });
      else emit({ type: 'failed', message: error instanceof Error ? error.message : String(error), code: 'stream_error' });
      return cid;
    }
  })();
  return {
    done,
    cancel: () => {
      if (cancelled) return;
      cancelled = true;
      ctrl.abort();
      void reader?.cancel().catch(() => undefined);
      const id = cid;
      if (!port || !id) return;
      void deps.fetch(`http://127.0.0.1:${port}${CANCEL_PATH}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...deps.authHeader() },
        body: JSON.stringify({ conversation_id: id, reason: 'stopped from the widget' }),
        signal: AbortSignal.timeout(10_000),
      }).catch(() => undefined);
    },
  };
}
