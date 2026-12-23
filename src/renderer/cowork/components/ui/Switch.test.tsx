import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { Switch } from './Switch';

// happy-dom has no layout, so read the geometry from the classes: on, the
// thumb's left must leave the same 2px inset on the right as `left-0.5` does
// on the left.
const px = (cls: string, prop: string) => {
  const m = cls.match(new RegExp(`(?:^|\\s)${prop}-(?:\\[(\\d+)px\\]|3\\.5)(?:\\s|$)`));
  return m ? (m[1] ? Number(m[1]) : 14) : NaN;
};

describe('Switch', () => {
  it.each(['sm', 'md'] as const)('%s: the thumb, on, is inset 2px from the right edge', (size) => {
    const { getByRole } = render(<Switch checked onCheckedChange={() => {}} size={size} aria-label="x" />);
    const track = getByRole('switch');
    const thumb = track.querySelector('span') as HTMLElement;
    const trackW = px(track.className, 'w');
    const thumbW = px(thumb.className, 'w');
    const left = thumb.className.match(/data-\[checked\]:left-\[calc\(100%-(\d+)px-(\d+)px\)\]/);
    expect(left).not.toBeNull();
    expect(Number(left![1])).toBe(thumbW);
    expect(Number(left![2])).toBe(2);
    expect(trackW - thumbW - Number(left![2])).toBeGreaterThan(0);
  });
});
