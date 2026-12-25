import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BASE } from '../api';
import { openFactoryStream, type FactoryStream } from './factoryStream';

class Source extends EventTarget {
  static instances: Source[] = [];
  onopen?: () => void;
  onerror?: () => void;
  close = vi.fn();
  constructor(readonly url: string) { super(); Source.instances.push(this); }
  event(seq: number) {
    this.dispatchEvent(new MessageEvent('factory-event', { data: JSON.stringify({ kind: 'ask.opened', seq, data: {} }) }));
  }
}

let opened: FactoryStream[] = [];
function open(epoch: number, after: number): FactoryStream {
  const view = openFactoryStream(epoch, after);
  opened.push(view);
  return view;
}
function seqs(view: FactoryStream): number[] {
  const seen: number[] = [];
  view.addEventListener('factory-event', event => seen.push(JSON.parse(event.data).seq));
  return seen;
}

beforeEach(() => { Source.instances = []; opened = []; vi.stubGlobal('EventSource', Source); });
afterEach(() => { for (const view of opened) view.close(); vi.unstubAllGlobals(); });

it('shares one stream between two views on the same epoch and cursor', () => {
  const inbox = seqs(open(1, 40));
  const asks = seqs(open(1, 40));
  expect(Source.instances).toHaveLength(1);
  expect(Source.instances[0].url).toBe(BASE + '/factory/stream?after=1%3A40');
  Source.instances[0].event(41);
  expect(inbox).toEqual([41]);
  expect(asks).toEqual([41]);
});

it('gives each view only the frames after its own cursor', () => {
  open(1, 40);
  const later = seqs(open(1, 42));
  const source = Source.instances[0];
  /* The first view's events up to 42 came before the second view opened. */
  expect(Source.instances).toHaveLength(1);
  source.event(43);
  expect(later).toEqual([43]);
});

it('opens a stream of its own for a cursor the shared stream has passed, or another epoch', () => {
  open(1, 40);
  Source.instances[0].event(41);
  Source.instances[0].event(42);
  const behind = seqs(open(1, 41));
  expect(Source.instances).toHaveLength(2);
  expect(Source.instances[1].url).toBe(BASE + '/factory/stream?after=1%3A41');
  Source.instances[1].event(42);
  expect(behind).toEqual([42]);
  open(2, 0);
  expect(Source.instances).toHaveLength(3);
});

it('tells a view that joins an open stream that it is open', async () => {
  const first = open(1, 40);
  first.onopen = vi.fn();
  Source.instances[0].onopen?.();
  expect(first.onopen).toHaveBeenCalledOnce();
  const second = open(1, 40);
  second.onopen = vi.fn();
  await Promise.resolve();
  expect(second.onopen).toHaveBeenCalledOnce();
});

it('reports a failure to every view and opens a fresh stream for the next one', () => {
  const inbox = open(1, 40);
  const asks = open(1, 40);
  inbox.onerror = vi.fn();
  asks.onerror = vi.fn();
  Source.instances[0].onerror?.();
  expect(inbox.onerror).toHaveBeenCalledOnce();
  expect(asks.onerror).toHaveBeenCalledOnce();
  expect(Source.instances[0].close).toHaveBeenCalled();
  open(1, 40);
  expect(Source.instances).toHaveLength(2);
});

it('closes the stream when its last view closes', () => {
  const inbox = open(1, 40);
  const asks = open(1, 40);
  inbox.close();
  expect(Source.instances[0].close).not.toHaveBeenCalled();
  asks.close();
  expect(Source.instances[0].close).toHaveBeenCalledOnce();
  open(1, 40);
  expect(Source.instances).toHaveLength(2);
});
