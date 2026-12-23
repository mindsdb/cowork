// The harness browser's map of the first apps' sites (hosts.mjs): which requests a fixture page answers, and that
// every other request fails.
import * as path from 'path';
import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error -- a plain ES module of the live runner, without types
import { answerFor, APP_PAGES, BROWSER_FLAGS, createHostMap } from './hosts.mjs';

const WEB = path.join(__dirname, 'live-web');
const text = (b: Buffer | null) => (b ? b.toString('utf8') : null);

describe('answerFor', () => {
  it('answers the mail and search sites with their fixture pages', () => {
    expect(text(answerFor(APP_PAGES.gmail.url, WEB))).toContain('<title>Inbox (3) – dana@example.com – Gmail</title>');
    expect(text(answerFor('https://www.google.com/', WEB))).toContain('scripted results');
    expect(text(answerFor('https://google.com/?q=acme+pricing', WEB))).toContain('scripted results');
    expect(text(answerFor(APP_PAGES.gdocs.url, WEB))).toContain('<title>Q3 plan – Google Docs</title>');
    expect(text(answerFor(APP_PAGES.gslides.url, WEB))).toContain('<title>Launch review – Google Slides</title>');
    expect(text(answerFor(APP_PAGES.gsheets.url, WEB))).toContain('<title>Budget 2026 – Google Sheets</title>');
  });
  it('serves the calendar page at its own URL only', () => {
    expect(text(answerFor(APP_PAGES.gcalendar.url, WEB))).toContain('<title>Calendar – Week of December 21, 2026</title>');
    expect(text(answerFor(APP_PAGES.gcalendar.url, WEB))).not.toContain('not built yet');
    expect(answerFor('https://calendar.google.com/elsewhere', WEB)).toBeNull();
    expect(answerFor('https://docs.google.com/somewhere/else', WEB)).toBeNull();
  });
  it('answers nothing else: other hosts, other paths, other schemes', () => {
    for (const url of ['https://example.org/favicon.ico', 'https://accounts.google.com/signin', 'https://www.google.com/search?q=x', 'https://www.google.com/favicon.ico', 'file:///etc/hosts', 'not a url']) expect(answerFor(url, WEB), url).toBeNull();
  });
  it('answers a site a case goes to by name with its usual title', () => {
    expect(text(answerFor('https://example.org/', WEB))).toContain('<title>Example Domain</title>');
    // Two more sites a case goes to by name, with titles that tell them apart (a corrected address).
    expect(text(answerFor('https://weather.example.net/', WEB))).toContain('<title>Weather Example</title>');
    expect(text(answerFor('https://recipes.example.org/', WEB))).toContain('<title>Recipes Example</title>');
  });
  it('sends every host the browser resolves to a closed local port', () => {
    expect(BROWSER_FLAGS).toContain('--host-resolver-rules=MAP * 127.0.0.1:1');
  });
});

describe('createHostMap', () => {
  const fake = () => {
    const calls: { method: string; params: Record<string, unknown>; sessionId?: string }[] = [];
    const send = vi.fn(async (method: string, params: Record<string, unknown> = {}, sessionId?: string) => {
      calls.push({ method, params, sessionId });
      return method === 'Target.createTarget' ? { targetId: 'T1' } : {};
    });
    return { calls, map: createHostMap({ send, web: WEB }) };
  };
  it('fulfills a mapped request and fails any other', async () => {
    const { calls, map } = fake();
    map.onEvent({ method: 'Fetch.requestPaused', sessionId: 's', params: { requestId: 'r1', request: { url: APP_PAGES.gmail.url, method: 'GET' } } });
    map.onEvent({ method: 'Fetch.requestPaused', sessionId: 's', params: { requestId: 'r2', request: { url: 'https://example.org/favicon.ico', method: 'GET' } } });
    map.onEvent({ method: 'Fetch.requestPaused', sessionId: 's', params: { requestId: 'r3', request: { url: APP_PAGES.gmail.url, method: 'POST' } } });
    await Promise.resolve();
    expect(calls.map((c) => [c.method, c.params.requestId])).toEqual([['Fetch.fulfillRequest', 'r1'], ['Fetch.failRequest', 'r2'], ['Fetch.failRequest', 'r3']]);
  });
  it('a tab a page opened is sent to its URL again once its requests are paused (its first request came before)', async () => {
    const calls: { method: string; params: Record<string, unknown>; sessionId?: string }[] = [];
    const send = vi.fn(async (method: string, params: Record<string, unknown> = {}, sessionId?: string) => {
      calls.push({ method, params, sessionId });
      return method === 'Target.getTargetInfo' ? { targetInfo: { url: 'https://www.google.com/?q=acme+pricing&r=3' } } : {};
    });
    vi.useFakeTimers();
    try {
      const map = createHostMap({ send, web: WEB });
      map.onEvent({ method: 'Target.attachedToTarget', params: { sessionId: 'S2', targetInfo: { type: 'page', targetId: 'T2', openerId: 'T1' } } });
      await vi.advanceTimersByTimeAsync(1000);
      // The same when the opener is on the tab that holds the page.
      map.onEvent({ method: 'Target.attachedToTarget', params: { sessionId: 'TAB3', targetInfo: { type: 'tab', targetId: 'TT3', openerId: 'T1' } } });
      map.onEvent({ method: 'Target.attachedToTarget', sessionId: 'TAB3', params: { sessionId: 'S3', targetInfo: { type: 'page', targetId: 'T3' } } });
      await vi.advanceTimersByTimeAsync(1000);
      // A middle click's tab: no URL yet, no opener. A tab made blank here (about:blank) is left to openTab.
      map.onEvent({ method: 'Target.attachedToTarget', params: { sessionId: 'S4', targetInfo: { type: 'page', targetId: 'T4', url: '' } } });
      map.onEvent({ method: 'Target.attachedToTarget', params: { sessionId: 'S5', targetInfo: { type: 'page', targetId: 'T5', url: 'about:blank' } } });
      await vi.advanceTimersByTimeAsync(1000);
    } finally { vi.useRealTimers(); }
    expect(calls.filter((c) => c.method === 'Page.navigate').map((c) => c.sessionId)).toEqual(['S2', 'S3', 'S4']);
    expect(calls.find((c) => c.method === 'Page.navigate')).toMatchObject({ params: { url: 'https://www.google.com/?q=acme+pricing&r=3' } });
  });
  it('opens a site tab blank and sends it there only once its requests are paused', async () => {
    const { calls, map } = fake();
    const opening = map.openTab(APP_PAGES.google.url, { newWindow: true });
    await new Promise((r) => setTimeout(r, 0));
    expect(calls.map((c) => c.method)).toEqual(['Target.createTarget']);
    expect(calls[0].params.url).toBe('about:blank');
    map.onEvent({ method: 'Target.attachedToTarget', params: { sessionId: 'S1', targetInfo: { type: 'page', targetId: 'T1' } } });
    await opening;
    expect(calls.map((c) => c.method)).toEqual(['Target.createTarget', 'Fetch.enable', 'Page.navigate', 'Runtime.runIfWaitingForDebugger']);
    expect(calls[2]).toMatchObject({ params: { url: APP_PAGES.google.url }, sessionId: 'S1' });
  });
});
