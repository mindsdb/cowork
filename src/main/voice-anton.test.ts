// Anton's desktop tool on the desktop's side, checked against the contract's fixtures (copied byte for
// byte from cowork-server: __fixtures__/desktop-bridge). Each fixture is a request, what the desktop
// answers, and the reply the server reads.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createVoiceAnton, historyItems, parseAntonRequest } from './voice-anton';
import { createVoiceStore } from './voice-store';
import { cardsFromStore } from './voice-canvas';

type Fixture = { name: string; request: Record<string, unknown> | null; input: Record<string, unknown>; desktop_reply?: { ok: boolean; result?: Record<string, unknown>; error?: { code: string; message: string } }; reply: Record<string, unknown>; server_error?: string };
const FIXTURES: Fixture[] = JSON.parse(readFileSync(join(__dirname, '__fixtures__/desktop-bridge/desktop_bridge.json'), 'utf8'));

function setup(f: Fixture) {
  const store = createVoiceStore({ now: () => 1_734_450_000_000 });
  const result = f.desktop_reply?.result ?? {};
  const renderer = vi.fn(async () => f.desktop_reply ?? null);
  const anton = createVoiceAnton({
    store: () => store,
    computerOn: () => true,
    world: async () => (result.world as never) ?? null,
    screenshot: async () => (result.screenshot as never) ?? null,
    renderer,
    now: () => 1_734_450_000_000,
  });
  return { anton, store, renderer };
}

describe("Anton's desktop tool: the contract's fixtures", () => {
  it.each(FIXTURES.filter((f) => f.request && !f.server_error && ['look', 'do', 'tell'].includes(String(f.request.op)) || f.name.startsWith('error_') && f.desktop_reply))('%s', async (f) => {
    const { anton } = setup(f);
    expect(await anton.handle(f.request)).toEqual(f.reply);
  });

  it('show: a feed card, shown, for its time', async () => {
    const f = FIXTURES.find((x) => x.name === 'show')!;
    const { anton, store } = setup(f);
    expect(await anton.handle(f.request)).toEqual(f.reply);
    expect(cardsFromStore(store.recent(50))).toEqual([expect.objectContaining({ kind: 'tell', text: 'Q3 revenue: Up 4% on Q2.' })]);
  });

  it('history: the store, matched to the words asked', async () => {
    const f = FIXTURES.find((x) => x.name === 'history')!;
    const { anton, store } = setup(f);
    store.write({ kind: 'result', by: 'executor', text: 'Read the Pro plan price on the pricing page: $49/month' });
    store.write({ kind: 'utterance', by: 'conversation', text: 'open Slack' });
    const reply = (await anton.handle(f.request)) as unknown as { ok: true; result: { items: { text: string; kind: string }[] } };
    expect(reply).toMatchObject({ ok: true, id: 'd-history', op: 'history' });
    expect(reply.result.items[0]).toMatchObject({ kind: 'event', text: expect.stringContaining('$49/month') });
    expect(reply.result.items.some((i) => i.text === 'open Slack')).toBe(false);
  });

  it('refuses a bad request the way the contract says, and keeps every request with source "anton"', async () => {
    const f = FIXTURES.find((x) => x.name === 'error_bad_request')!;
    const { anton, store } = setup(f);
    expect(await anton.handle({ id: 'd-x', op: 'show', source: 'anton', widget: { form: 'toast', title: 'Hi' } })).toMatchObject({ ok: false, error: f.reply.error });
    expect(await anton.handle({ id: 'nope', op: 'look', source: 'anton' })).toMatchObject({ ok: false, error: { code: 'bad_request' } });
    expect(await anton.handle({ id: 'd-x', op: 'look', source: 'someone' })).toMatchObject({ ok: false, error: { code: 'bad_request' } });
    await anton.handle(FIXTURES.find((x) => x.name === 'look')!.request);
    expect(store.recent(5, ['anton'])).toEqual([expect.objectContaining({ source: 'anton', op: 'look', request_id: 'd-look' })]);
  });

  it('tell with no call up is a feed card; look and do need computer control on', async () => {
    const store = createVoiceStore({ now: () => 1 });
    const anton = createVoiceAnton({ store: () => store, computerOn: () => false, world: async () => null, screenshot: async () => null, renderer: async () => ({ ok: true, result: { said: false } }) });
    expect(await anton.handle({ id: 'd-t', op: 'tell', source: 'anton', text: 'The chart is ready.' })).toEqual({ ok: true, id: 'd-t', op: 'tell', result: { said: false } });
    expect(cardsFromStore(store.recent(50)).map((c) => [c.kind, c.text])).toEqual([['tell', 'The chart is ready.']]);
    expect(await anton.handle({ id: 'd-l', op: 'look', source: 'anton' })).toMatchObject({ ok: false, error: { code: 'computer_off' } });
    expect(await anton.handle({ id: 'd-d', op: 'do', source: 'anton', request: 'open Slack' })).toMatchObject({ ok: false, error: { code: 'computer_off' } });
  });

  it('a do with no voice window to run it is no_desktop; a cancel goes to the call', async () => {
    const renderer = vi.fn(async (r: { op: string }) => (r.op === 'cancel' ? { ok: true, result: { cancelled: 1 } } : null));
    const anton = createVoiceAnton({ store: () => null, computerOn: () => true, world: async () => null, screenshot: async () => null, renderer });
    expect(await anton.handle({ id: 'd-d', op: 'do', source: 'anton', request: 'open Slack' })).toMatchObject({ ok: false, error: { code: 'no_desktop' } });
    expect(await anton.handle({ id: 'd-c', op: 'cancel', source: 'anton', ids: ['d-d'], reason: 'stop' })).toEqual({ ok: true, id: 'd-c', op: 'cancel', result: { cancelled: 1 } });
    expect(parseAntonRequest({ id: 'd-c', op: 'cancel', source: 'anton' })).toMatchObject({ bad: expect.any(String) });
    expect(historyItems([], 'x', 5)).toEqual([]);
  });
});
