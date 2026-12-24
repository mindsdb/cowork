import type { Session } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { PageRequests } from './browser-requests';

interface SendDetails {
  id: number;
  webContentsId?: number;
  resourceType: string;
  url: string;
}

const PAGE = 1;
const MAX_AGE = 5_000;
const ALL_TIME: [number, number] = [0, Number.MAX_SAFE_INTEGER];

/* The profile's passive request events, sent by the test, and a clock it moves. */
function setup() {
  let clock = 1_000;
  const net: { send: (details: SendDetails) => void; done: (details: { id: number }) => void; fail: (details: { id: number }) => void } = {
    send: () => {},
    done: () => {},
    fail: () => {},
  };
  const session = {
    webRequest: {
      onSendHeaders: (listener: typeof net.send) => { net.send = listener; },
      onCompleted: (listener: typeof net.done) => { net.done = listener; },
      onErrorOccurred: (listener: typeof net.fail) => { net.fail = listener; },
    },
  };
  const requests = new PageRequests(session as unknown as Session, () => clock);
  const send = (id: number, url = 'https://a.test/api/items', details: Partial<SendDetails> = {}) =>
    net.send({ id, webContentsId: PAGE, resourceType: 'xhr', url, ...details });
  const tick = (ms: number) => { clock += ms; };
  const pending = (from = ALL_TIME[0], until = ALL_TIME[1]) => requests.pending(PAGE, from, until, MAX_AGE);
  const agedOut = (pageHost: string | null = 'page.test', from = ALL_TIME[0], until = ALL_TIME[1]) =>
    requests.agedOut(PAGE, from, until, MAX_AGE, pageHost);
  return { requests, net, send, tick, pending, agedOut };
}

describe('PageRequests', () => {
  it.each(['done', 'fail'] as const)('a request that ends with %s leaves the count and wakes the watchers', (end) => {
    const { requests, net, send, pending } = setup();
    const changed = vi.fn();
    requests.watch(PAGE, changed);
    send(1);
    expect(pending()).toBe(1);

    net[end]({ id: 1 });
    expect(pending()).toBe(0);
    expect(changed).toHaveBeenCalledTimes(1);

    net[end]({ id: 99 });
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('a redirect keeps the start of the original request', () => {
    const { send, tick, pending } = setup();
    send(1);
    tick(MAX_AGE - 1_000);
    send(1, 'https://a.test/api/items/moved');
    tick(1_000);
    expect(pending()).toBe(0);
  });

  it.each(['mainFrame', 'subFrame', 'xhr'])('counts %s requests', (resourceType) => {
    const { send, pending } = setup();
    send(1, undefined, { resourceType });
    expect(pending()).toBe(1);
  });

  it.each(['script', 'image', 'stylesheet', 'font', 'media', 'webSocket', 'ping', 'other'])('does not count %s requests', (resourceType) => {
    const { send, pending } = setup();
    send(1, undefined, { resourceType });
    expect(pending()).toBe(0);
  });

  it.each(['sink', 'traces', 'telemetry', 'beacon', 'collect', 'Collect/', 'TRACES?trace=1'])('never counts a request to a path ending in %s', (end) => {
    const { send, tick, pending, agedOut } = setup();
    send(1, `https://cdn.test/v1/${end}`);
    expect(pending()).toBe(0);
    tick(MAX_AGE);
    expect(agedOut()).toEqual([]);
  });

  it('stops counting learned background endpoints from then on', () => {
    const { requests, send, tick, pending, agedOut } = setup();
    send(1, 'https://metrics.test/v1/ingest?batch=1');
    send(2, 'https://cdn.test/app.json');
    tick(MAX_AGE);
    expect(agedOut()).toEqual(['metrics.test/v1/ingest', 'cdn.test/app.json']);

    requests.learnBackground(['metrics.test/v1/ingest']);
    expect(agedOut()).toEqual(['cdn.test/app.json']);
    send(3, 'https://metrics.test/v1/ingest?batch=2');
    expect(pending()).toBe(0);
  });

  it('ages out requests to other hosts only, each endpoint once', () => {
    const { send, tick, agedOut } = setup();
    send(1, 'https://page.test/search?q=shoes');
    send(2, 'https://cdn.test/widget?v=1');
    send(3, 'https://cdn.test/widget?v=2');
    send(4, 'not a url');
    tick(MAX_AGE);
    expect(agedOut('page.test')).toEqual(['cdn.test/widget']);
    expect(agedOut(null)).toEqual([]);
  });

  it('ages a request out at exactly maxAgeMs', () => {
    const { send, tick, pending, agedOut } = setup();
    send(1, 'https://cdn.test/widget');
    tick(MAX_AGE - 1);
    expect(pending()).toBe(1);
    expect(agedOut()).toEqual([]);

    tick(1);
    expect(pending()).toBe(0);
    expect(agedOut()).toEqual(['cdn.test/widget']);
  });

  it('leaves out requests of other pages', () => {
    const { send, tick, pending, agedOut } = setup();
    send(1, 'https://cdn.test/widget', { webContentsId: PAGE + 1 });
    expect(pending()).toBe(0);
    tick(MAX_AGE);
    expect(agedOut()).toEqual([]);
  });

  it('counts only requests that started inside the from..until window, both ends included', () => {
    const { send, tick, pending, agedOut } = setup();
    send(1, 'https://one.test/a');
    tick(10);
    send(2, 'https://two.test/a');
    tick(10);
    send(3, 'https://three.test/a');
    expect(pending(1_000, 1_020)).toBe(3);
    expect(pending(1_001, 1_019)).toBe(1);

    tick(MAX_AGE);
    expect(agedOut('page.test', 1_000, 1_010)).toEqual(['one.test/a', 'two.test/a']);
    expect(agedOut('page.test', 1_011, 1_020)).toEqual(['three.test/a']);
  });

  it('stops calling a watcher once its stop is called, and forgets the page after the last one', () => {
    const { requests, net, send } = setup();
    const first = vi.fn();
    const second = vi.fn();
    const other = vi.fn();
    const stopFirst = requests.watch(PAGE, first);
    const stopSecond = requests.watch(PAGE, second);
    const stopOther = requests.watch(PAGE + 1, other);

    send(1);
    net.done({ id: 1 });
    expect([first.mock.calls.length, second.mock.calls.length, other.mock.calls.length]).toEqual([1, 1, 0]);

    stopFirst();
    send(2);
    net.done({ id: 2 });
    expect([first.mock.calls.length, second.mock.calls.length]).toEqual([1, 2]);

    stopSecond();
    expect(requests['watchers'].has(PAGE)).toBe(false);
    stopOther();
    expect(requests['watchers'].size).toBe(0);
  });
});
