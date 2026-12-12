import { useRef } from 'react';
import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { useMobilePreview } from './useMobilePreview';

function Harness({ mode }) {
  const ref = useRef(null);
  const style = useMobilePreview(ref, mode, true);
  return <div><iframe ref={ref} title="Dashboard" sandbox="allow-scripts" style={style || {}} /></div>;
}

it('resizes the same sandbox and returns to responsive layout', () => {
  const { rerender } = render(<Harness mode="phone" />);
  const frame = screen.getByTitle('Dashboard');
  Object.defineProperty(frame.parentElement, 'clientWidth', { value: 320 });
  rerender(<Harness mode="fit" />);
  expect(frame.style.width).toBe('1280px');
  expect(frame.style.transform).toBe('scale(0.25)');
  expect(frame.style.height).toBe('400%');
  rerender(<Harness mode="desktop" />);
  expect(frame.style.transform).toBe('');
  expect(frame.style.width).toBe('1280px');
  rerender(<Harness mode="phone" />);
  expect(screen.getByTitle('Dashboard')).toBe(frame);
  expect(frame.style.width).toBe('');
  expect(frame).toHaveAttribute('sandbox', 'allow-scripts');
});
