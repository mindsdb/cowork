import { describe, expect, it } from 'vitest';
import {
  anchorForRequest, formatTimeRange, formatVideoTime, leadingTimeAnchor, makeTimeAnchor, parseTimeAnchor,
  sceneAt, scenesForAnchor, spokenTimeRange, timeAnchorSelector, timeScopeLine,
} from './videoTime';

const scenes = [
  { id: 'a', start: 0, end: 10, label: 'Intro' },
  { id: 'b', start: 10, end: 20, label: 'Features' },
  { id: 'c', start: 20, end: 30, label: 'Pricing' },
];

describe('formatVideoTime', () => {
  it('reads as a clock', () => {
    expect(formatVideoTime(0)).toBe('0:00');
    expect(formatVideoTime(12.9)).toBe('0:12');
    expect(formatVideoTime(65)).toBe('1:05');
    expect(formatVideoTime(3723)).toBe('1:02:03');
  });
  it('reads unknown or negative as 0:00', () => {
    expect(formatVideoTime(NaN)).toBe('0:00');
    expect(formatVideoTime(-3)).toBe('0:00');
    expect(formatVideoTime(undefined)).toBe('0:00');
  });
});

describe('formatTimeRange / spokenTimeRange', () => {
  it('formats a moment and a range', () => {
    expect(formatTimeRange({ start: 12 })).toBe('0:12');
    expect(formatTimeRange({ start: 12, end: 15 })).toBe('0:12–0:15');
    expect(formatTimeRange(null)).toBe('');
  });
  it('says it for a screen reader', () => {
    expect(spokenTimeRange({ start: 12 })).toBe('at 0:12');
    expect(spokenTimeRange({ start: 12, end: 15 })).toBe('from 0:12 to 0:15');
  });
});

describe('makeTimeAnchor', () => {
  it('rounds, orders and clamps', () => {
    expect(makeTimeAnchor(12.44)).toEqual({ kind: 'time', start: 12.4 });
    expect(makeTimeAnchor(15, 12.46)).toEqual({ kind: 'time', start: 12.5, end: 15 });
    expect(makeTimeAnchor(-2, 3)).toEqual({ kind: 'time', start: 0, end: 3 });
  });
  it('turns a tiny range into a moment', () => {
    expect(makeTimeAnchor(5, 5.1)).toEqual({ kind: 'time', start: 5 });
  });
  it('names a variant', () => {
    expect(makeTimeAnchor(1, 2, 'vertical')).toEqual({ kind: 'time', start: 1, end: 2, variant: 'vertical' });
  });
  it('is null without a start', () => {
    expect(makeTimeAnchor(NaN)).toBeNull();
  });
});

describe('parseTimeAnchor', () => {
  it('reads the JSON selector and the object', () => {
    const anchor = makeTimeAnchor(12.4, 15);
    expect(parseTimeAnchor(timeAnchorSelector(anchor))).toEqual(anchor);
    expect(parseTimeAnchor({ kind: 'time', start: '3' })).toEqual({ kind: 'time', start: 3 });
  });
  it('is null for other selectors', () => {
    expect(parseTimeAnchor('#main > p')).toBeNull();
    expect(parseTimeAnchor('{"kind":"text","quote":"x"}')).toBeNull();
    expect(parseTimeAnchor('{bad json')).toBeNull();
    expect(parseTimeAnchor({ kind: 'time', start: -1 })).toBeNull();
    expect(parseTimeAnchor(null)).toBeNull();
  });
});

describe('anchorForRequest', () => {
  it('keeps only what the server takes', () => {
    expect(anchorForRequest({ kind: 'time', start: 1, end: 2, variant: 'es', extra: 1 }))
      .toEqual({ kind: 'time', start: 1, end: 2, variant: 'es' });
    expect(anchorForRequest({ kind: 'time', start: 1 })).toEqual({ kind: 'time', start: 1 });
    expect(anchorForRequest(null)).toBeNull();
  });
});

describe('scenes', () => {
  it('finds the scenes a range or moment falls in', () => {
    expect(scenesForAnchor({ start: 12, end: 22 }, scenes).map((s) => s.id)).toEqual(['b', 'c']);
    expect(scenesForAnchor({ start: 10 }, scenes).map((s) => s.id)).toEqual(['b']);
    expect(sceneAt(29.9, scenes).id).toBe('c');
    expect(sceneAt(31, scenes)).toBeNull();
  });
});

describe('timeScopeLine', () => {
  it('names the time and the scenes', () => {
    expect(timeScopeLine({ start: 12, end: 15 }, scenes)).toBe('At 0:12–0:15 (scene: Features)');
    expect(timeScopeLine({ start: 8, end: 12 }, scenes)).toBe('At 0:08–0:12 (scenes: Intro, Features)');
    expect(timeScopeLine({ start: 40 }, scenes)).toBe('At 0:40');
    expect(timeScopeLine(null)).toBe('');
  });
  it("stays one line of at most 400 characters, as the server's", () => {
    const long = [{ id: 'x', start: 0, end: 10, label: `Long\n${'word '.repeat(200)}` }];
    const line = timeScopeLine({ start: 1, end: 2 }, long);
    expect(line).toHaveLength(400);
    expect(line.endsWith('…')).toBe(true);
    expect(line).not.toMatch(/\n/);
  });
});

describe('leadingTimeAnchor', () => {
  it('reads a time at the head of a spoken request', () => {
    expect(leadingTimeAnchor('At 0:12–0:15: slow the caption down')).toEqual({ kind: 'time', start: 12, end: 15 });
    expect(leadingTimeAnchor('at 1:02 to 1:10, brighter')).toEqual({ kind: 'time', start: 62, end: 70 });
    expect(leadingTimeAnchor('0:05 make it red')).toEqual({ kind: 'time', start: 5 });
  });
  it('is null when no time comes first', () => {
    expect(leadingTimeAnchor('make the logo bigger at 0:12')).toBeNull();
    expect(leadingTimeAnchor('')).toBeNull();
  });
});
