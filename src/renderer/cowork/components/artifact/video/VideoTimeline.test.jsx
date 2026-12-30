// The timeline's pointer: a click seeks, a drag selects a range, a press on
// the playhead scrubs.
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { VideoTimeline } from './VideoTimeline';

function track() {
  const el = screen.getByRole('slider', { name: 'Timeline' });
  el.getBoundingClientRect = () => ({ left: 0, width: 300, top: 0, height: 10, right: 300, bottom: 10 });
  return el;
}

describe('VideoTimeline', () => {
  it('seeks on a click', () => {
    const onSeek = vi.fn();
    render(<VideoTimeline time={0} duration={30} onSeek={onSeek} />);
    const el = track();
    fireEvent.pointerDown(el, { button: 0, clientX: 150 });
    fireEvent.pointerUp(el, { clientX: 150 });
    expect(onSeek).toHaveBeenCalledWith(15);
  });

  it('selects a range on a drag', () => {
    const onSelect = vi.fn();
    const onSeek = vi.fn();
    render(<VideoTimeline time={0} duration={30} onSeek={onSeek} onSelect={onSelect} />);
    const el = track();
    fireEvent.pointerDown(el, { button: 0, clientX: 200 });
    fireEvent.pointerMove(el, { clientX: 120 });
    fireEvent.pointerUp(el, { clientX: 120 });
    expect(onSelect).toHaveBeenCalledWith({ start: 12, end: 20 });
    expect(onSeek).not.toHaveBeenCalled();
  });

  it('scrubs from the playhead', () => {
    const onScrub = vi.fn();
    const onSelect = vi.fn();
    render(<VideoTimeline time={10} duration={30} onScrub={onScrub} onSelect={onSelect} onSeek={vi.fn()} />);
    const el = track();
    fireEvent.pointerDown(el, { button: 0, clientX: 102 });
    fireEvent.pointerMove(el, { clientX: 150 });
    expect(onScrub).toHaveBeenLastCalledWith(15);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('says the time and scene in its value', () => {
    render(<VideoTimeline time={12} duration={30} scenes={[{ id: 'a', start: 10, end: 20, label: 'Features' }]} />);
    const el = screen.getByRole('slider');
    expect(el).toHaveAttribute('aria-valuenow', '12');
    expect(el.getAttribute('aria-valuetext')).toMatch(/0:12.*0:30.*Features/);
  });
});
