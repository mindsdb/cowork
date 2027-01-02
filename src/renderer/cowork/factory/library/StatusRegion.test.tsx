import { useCallback, useState } from 'react';
import { act, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { StatusRegion, type ShownLines, type StatusLine, type TextPlace } from './StatusRegion';

const RESTORED: StatusLine = { key: 'restored', line: <p>Unsaved draft restored.</p> };
const NEWER: StatusLine = { key: 'newer:6', line: <p>Build saved version 6 while you were editing.</p> };

afterEach(() => {
  vi.restoreAllMocks();
});

/* Holds every animation frame callback until the test runs the next frame. */
function heldFrames() {
  let queued: FrameRequestCallback[] = [];
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => {
    queued.push(callback);
    return queued.length;
  });
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
  return () => act(() => {
    const running = queued;
    queued = [];
    for (const callback of running) callback(performance.now());
  });
}

it('mounts empty and adds its lines as a change of the live region, so a screen reader reads them', async () => {
  const added: Node[] = [];
  const observer = new MutationObserver(records => {
    for (const record of records) added.push(...[...record.addedNodes].map(() => record.target));
  });
  observer.observe(document.body, { childList: true, subtree: true });
  render(<StatusRegion className="lines" lines={[RESTORED]} />);
  const region = screen.getByRole('status');
  expect(await screen.findByText('Unsaved draft restored.')).toBeTruthy();
  await Promise.resolve();
  observer.disconnect();
  expect(added).toContain(region);
  expect(region.className).toBe('lines');
});

it('holds a new line back for two animation frames, so the empty region shows in a painted frame first', () => {
  const nextFrame = heldFrames();
  const view = render(<StatusRegion lines={[]} />);
  view.rerender(<StatusRegion lines={[RESTORED]} />);
  const region = screen.getByRole('status');
  expect(region).toBeEmptyDOMElement();
  nextFrame();
  expect(region).toBeEmptyDOMElement();
  nextFrame();
  expect(region).toHaveTextContent('Unsaved draft restored.');

  /* A line added beside it waits on its own, and the first stays. */
  view.rerender(<StatusRegion lines={[RESTORED, NEWER]} />);
  expect(region).toHaveTextContent('Unsaved draft restored.');
  expect(region).not.toHaveTextContent('Build saved version 6');
  nextFrame();
  nextFrame();
  expect(region).toHaveTextContent('Unsaved draft restored.Build saved version 6 while you were editing.');
});

it('reads a new line alone, not with the lines already in the region', () => {
  render(<StatusRegion lines={[RESTORED]} />);
  expect(screen.getByRole('status')).toHaveAttribute('aria-atomic', 'false');
});

it('mounts again with a line an earlier mount showed in place, and records each line it shows', () => {
  const nextFrame = heldFrames();
  const onShown = vi.fn();
  render(<StatusRegion lines={[RESTORED, NEWER]} memory={{ shown: new Set(['restored']), onShown }} />);
  const region = screen.getByRole('status');
  expect(region).toHaveTextContent('Unsaved draft restored.');
  expect(region).not.toHaveTextContent('Build saved version 6');
  nextFrame();
  nextFrame();
  expect(onShown).toHaveBeenCalledWith(['newer:6']);
});

/* A host that keeps the region's memory, as Read keeps it across the mounts
   its header's moves cause. */
function Remembered({ lines }: { lines: StatusLine[] }) {
  const [shown, setShown] = useState<ShownLines>(() => new Set());
  const onShown = useCallback((keys: readonly string[]) => setShown(before => new Set([...before, ...keys])), []);
  return <StatusRegion lines={lines} memory={{ shown, onShown }} />;
}

it('shows a new line from the memory it is given, once it records the line there', () => {
  const nextFrame = heldFrames();
  const view = render(<Remembered lines={[]} />);
  const region = screen.getByRole('status');
  view.rerender(<Remembered lines={[RESTORED]} />);
  expect(region).toBeEmptyDOMElement();
  nextFrame();
  nextFrame();
  expect(region).toHaveTextContent('Unsaved draft restored.');
});

it('leaves its class off while it holds no lines', () => {
  render(<StatusRegion className="lines" lines={[]} />);
  expect(screen.getByRole('status').className).toBe('');
});

it('lays its lines out in a box of their own when asked, inside the region', async () => {
  render(<StatusRegion className="lines" linesClassName="grid gap-2" lines={[RESTORED, NEWER]} />);
  const restored = await screen.findByText('Unsaved draft restored.');
  const box = restored.parentElement!;
  expect(box.className).toBe('grid gap-2');
  expect(box.parentElement).toBe(screen.getByRole('status'));
  expect(box).toHaveTextContent('Unsaved draft restored.Build saved version 6 while you were editing.');
});

/* What the region said to the places it was given, and how many lines the
   page showed then. */
function heldPlaces() {
  const calls: string[] = [];
  const lines = () => document.querySelectorAll('p').length;
  const place = (name: string): TextPlace => ({
    note: () => { calls.push(`${name} noted under ${lines()}`); },
    putBack: () => { calls.push(`${name} back under ${lines()}`); },
  });
  return { calls, place };
}

it('notes the place of the text under it before a line comes or goes, and puts the text back right after', () => {
  const nextFrame = heldFrames();
  const { calls, place } = heldPlaces();
  const first = place('first');
  const view = render(<StatusRegion lines={[]} place={first} />);
  view.rerender(<StatusRegion lines={[RESTORED]} place={first} />);
  expect(calls).toEqual([]);
  nextFrame();
  nextFrame();
  expect(calls).toEqual(['first noted under 0', 'first back under 1']);

  /* A render that changes no line leaves the text alone. */
  view.rerender(<StatusRegion lines={[{ ...RESTORED }]} place={first} />);
  expect(calls).toHaveLength(2);

  /* The place that stood before the change is the one to note. */
  view.rerender(<StatusRegion lines={[]} place={place('second')} />);
  expect(calls.slice(2)).toEqual(['first noted under 1', 'second back under 0']);
});
