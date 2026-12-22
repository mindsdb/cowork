import { describe, expect, it, vi } from 'vitest';
import { CANCEL_PATH, parseSseFrame, RESPONSES_PATH, runComputerTurn, widgetEventOf } from './computer-turn';
import type { WidgetTurnEvent } from '../shared/computer-contract';

function sse(...events: unknown[]): ReadableStream<Uint8Array> {
  const text = events.map((e) => `event: x\ndata: ${JSON.stringify(e)}\n\n`).join('') + ': keepalive\n\n';
  return new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(text)); c.close(); } });
}

const HEADERS = { Authorization: 'Bearer sidecar-token', 'X-Cowork-Window-Proof': 'window-proof' };

function deps(response: () => Response) {
  const fetch = vi.fn(async (...args: [string, RequestInit?]) => { void args; return response(); });
  return { fetch, d: { serverPort: () => 26866, authHeader: () => HEADERS, fetch: fetch as unknown as typeof globalThis.fetch } };
}

describe('the widget\'s typed request, run by main', () => {
  it('posts with computer: true and main\'s own headers, and streams what the widget shows', async () => {
    const { fetch, d } = deps(() => new Response(sse(
      { type: 'response.created', conversation_id: 'conv-1' },
      { type: 'response.in_progress', message: 'Opening Mail' },
      { type: 'response.output_text.delta', delta: 'Done' },
      { type: 'response.completed' },
    ), { status: 200 }));
    const events: WidgetTurnEvent[] = [];
    const activity = vi.fn();
    const turn = runComputerTurn(d, 'open Mail', null, (e) => events.push(e), activity);
    expect(await turn.done).toBe('conv-1');
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe(`http://127.0.0.1:26866${RESPONSES_PATH}`);
    expect(init!.headers).toMatchObject(HEADERS);
    expect(JSON.parse(String(init!.body))).toMatchObject({ input: 'open Mail', computer: true, stream: true, conversation: null });
    expect(JSON.parse(String(init!.body))).not.toHaveProperty('model');
    expect(events).toEqual([
      { type: 'started', conversationId: 'conv-1' },
      { type: 'progress', text: 'Opening Mail' },
      { type: 'chunk', text: 'Done' },
      { type: 'done' },
    ]);
    expect(activity).toHaveBeenCalledTimes(4);
  });

  it('reports a refusal, without the headers it sent', async () => {
    const { d } = deps(() => new Response(JSON.stringify({ detail: 'Forbidden' }), { status: 403 }));
    const events: WidgetTurnEvent[] = [];
    await runComputerTurn(d, 'hi', 'conv-1', (e) => events.push(e)).done;
    expect(events).toEqual([{ type: 'failed', message: 'Forbidden', code: 'http_403' }]);
    expect(JSON.stringify(events)).not.toContain('sidecar-token');
  });

  it('cancels: stops reading and asks the server to cancel the conversation\'s turn', async () => {
    let pull: ((c: ReadableStreamDefaultController<Uint8Array>) => void) | null = null;
    const stream = new ReadableStream<Uint8Array>({ start(c) {
      c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type: 'response.created', conversation_id: 'conv-9' })}\n\n`));
      pull = () => undefined;
    } });
    const { fetch, d } = deps(() => new Response(stream, { status: 200 }));
    const events: WidgetTurnEvent[] = [];
    const turn = runComputerTurn(d, 'hi', null, (e) => events.push(e));
    await vi.waitFor(() => expect(events).toContainEqual({ type: 'started', conversationId: 'conv-9' }));
    turn.cancel();
    await turn.done;
    expect(pull).not.toBeNull();
    const cancel = fetch.mock.calls.find(([url]) => url.endsWith(CANCEL_PATH))!;
    expect(JSON.parse(String(cancel[1]!.body))).toMatchObject({ conversation_id: 'conv-9' });
    expect(events.at(-1)).toEqual({ type: 'done' });
  });

  it('reads frames and maps events', () => {
    expect(parseSseFrame(': keepalive')).toBeNull();
    expect(parseSseFrame('data: [DONE]')).toBeNull();
    expect(parseSseFrame('event: a\ndata: {"type":"x"}')).toEqual({ type: 'x' });
    expect(widgetEventOf({ type: 'response.failed', error: 'nope', code: 'zdr_restricted' })).toEqual({ type: 'failed', message: 'nope', code: 'zdr_restricted' });
    expect(widgetEventOf({ type: 'response.cancelled' })).toBe('end');
    expect(widgetEventOf({ type: 'response.output_item.added' })).toBeNull();
  });

  it('fails at once without a server', async () => {
    const events: WidgetTurnEvent[] = [];
    await runComputerTurn({ serverPort: () => null, authHeader: () => HEADERS, fetch: vi.fn() as never }, 'hi', null, (e) => events.push(e)).done;
    expect(events[0]).toMatchObject({ type: 'failed', code: 'server_unavailable' });
  });
});
