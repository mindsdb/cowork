import { fireEvent, render, screen } from '@testing-library/react';
import { useRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { COMPOSER_MAX_HEIGHT, useFitTextarea } from './useFitTextarea';

/* happy-dom does no layout, so scrollHeight is 0. Stand in for it: 20px per
   line of text, with a 40px floor for the resting rows. */
const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight');
beforeEach(() => {
  Object.defineProperty(HTMLTextAreaElement.prototype, 'scrollHeight', {
    configurable: true,
    get(this: HTMLTextAreaElement) { return Math.max(40, this.value.split('\n').length * 20); },
  });
});
afterEach(() => {
  delete (HTMLTextAreaElement.prototype as { scrollHeight?: number }).scrollHeight;
  if (original) Object.defineProperty(HTMLElement.prototype, 'scrollHeight', original);
});

function Box() {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [value, setValue] = useState('');
  useFitTextarea(ref, value);
  return <textarea aria-label="prompt" ref={ref} value={value} onChange={(e) => setValue(e.target.value)} />;
}

describe('useFitTextarea', () => {
  it('grows with the text and stops at the cap', () => {
    render(<Box />);
    const box = screen.getByLabelText('prompt') as HTMLTextAreaElement;
    expect(box.style.height).toBe('40px');
    fireEvent.change(box, { target: { value: 'a\nb\nc\nd\ne' } });
    expect(box.style.height).toBe('100px');
    fireEvent.change(box, { target: { value: Array(40).fill('line').join('\n') } });
    expect(box.style.height).toBe(`${COMPOSER_MAX_HEIGHT}px`);
  });
});
