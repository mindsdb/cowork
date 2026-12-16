import { describe, expect, it } from 'vitest';
import { passageDiff, type PassageSide } from './passageDiff';

const whole = (side: PassageSide) => [...side.start, ...side.changed, ...side.end].join('\n');

describe('passageDiff', () => {
  it('marks one changed line between the lines both texts share', () => {
    expect(passageDiff('Intro.\nThe job must not delete rows.\nDone.', 'Intro.\nThe job must delete rows.\nDone.')).toEqual({
      before: { start: ['Intro.'], changed: ['The job must not delete rows.'], end: ['Done.'] },
      after: { start: ['Intro.'], changed: ['The job must delete rows.'], end: ['Done.'] },
    });
  });

  it('marks only the text that gained lines, and only the one that lost them', () => {
    const added = passageDiff('One\nThree', 'One\nTwo\nThree');
    expect(added.before).toEqual({ start: ['One'], changed: [], end: ['Three'] });
    expect(added.after.changed).toEqual(['Two']);
    const removed = passageDiff('One\nTwo\nThree', 'One\nThree');
    expect(removed.before.changed).toEqual(['Two']);
    expect(removed.after.changed).toEqual([]);
  });

  it('counts a repeated line once, so neither text loses or doubles it', () => {
    const { before, after } = passageDiff('Same\nSame', 'Same\nSame\nSame');
    expect(before).toEqual({ start: ['Same', 'Same'], changed: [], end: [] });
    expect(after).toEqual({ start: ['Same', 'Same'], changed: ['Same'], end: [] });
  });

  it('marks a line whose spaces alone changed, and a blank line that went', () => {
    expect(passageDiff('- one', '  - one').after.changed).toEqual(['  - one']);
    expect(passageDiff('One\n\nTwo', 'One\nTwo').before.changed).toEqual(['']);
  });

  it('gives an empty text no lines, and marks the whole of the other', () => {
    expect(passageDiff('One\nTwo', '')).toEqual({
      before: { start: [], changed: ['One', 'Two'], end: [] }, after: { start: [], changed: [], end: [] },
    });
  });

  it.each([
    ['One\nTwo\nThree', 'Zero\nTwo\nFour'], ['One', 'One\n'], ['One\r\nTwo', 'One\nTwo'], ['', 'One'], ['One\nTwo', 'One\nTwo'],
  ])('keeps every line of %j and %j', (before, after) => {
    const diff = passageDiff(before, after);
    expect([whole(diff.before), whole(diff.after)]).toEqual([before, after]);
  });
});
