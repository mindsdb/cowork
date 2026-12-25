import { createRef } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PageOutline, type PageOutlineEntry } from './PageOutline';

/* An entry as Edit lists one, with the line a jump reveals. */
interface LineEntry extends PageOutlineEntry {
  line: number;
}

/* A page whose sections start at h2, with an h3 and an untitled h2. */
const ENTRIES: LineEntry[] = [
  { key: '3', level: 2, label: 'What I found', line: 3 },
  { key: '7', level: 3, label: 'Detail', line: 7 },
  { key: '11', level: 2, label: '', line: 11 },
];

const outline = () => screen.getByRole('navigation', { name: 'On this page' });
const entryButtons = () => within(outline()).getAllByRole('button');

describe('PageOutline', () => {
  it('lists each entry under its title, indented from the shallowest level, and names an untitled one', () => {
    render(<PageOutline entries={ENTRIES} current={null} onJump={vi.fn()} />);
    expect(within(outline()).getByText('On this page').tagName).toBe('P');
    expect(entryButtons().map(button => button.textContent)).toEqual(['What I found', 'Detail', 'Untitled heading']);
    expect(entryButtons().map(button => button.getAttribute('type'))).toEqual(['button', 'button', 'button']);
    expect(Array.from(outline().querySelectorAll('li'), item => item.getAttribute('data-level'))).toEqual(['1', '2', '1']);
  });

  it('marks the current entry, and only it, as the location', () => {
    const { rerender } = render(<PageOutline entries={ENTRIES} current="7" onJump={vi.fn()} />);
    expect(entryButtons().map(button => button.getAttribute('aria-current'))).toEqual([null, 'location', null]);
    rerender(<PageOutline entries={ENTRIES} current={null} onJump={vi.fn()} />);
    expect(entryButtons().map(button => button.getAttribute('aria-current'))).toEqual([null, null, null]);
  });

  it('calls onJump with the entry whose button is pressed', () => {
    const onJump = vi.fn();
    render(<PageOutline entries={ENTRIES} current={null} onJump={onJump} />);
    fireEvent.click(screen.getByRole('button', { name: 'Detail' }));
    expect(onJump).toHaveBeenCalledTimes(1);
    expect(onJump).toHaveBeenCalledWith(ENTRIES[1]);
  });

  it('draws nothing for a page with no heading', () => {
    const { container } = render(<PageOutline entries={[]} current={null} onJump={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('hands its nav to navRef, for Read to keep the current entry in view', () => {
    const navRef = createRef<HTMLElement>();
    render(<PageOutline entries={ENTRIES} current={null} onJump={vi.fn()} navRef={navRef} />);
    expect(navRef.current).toBe(outline());
  });

  it('keeps the same nav and buttons when onJump is a new function, and a press calls the newest', () => {
    const first = vi.fn();
    const { rerender } = render(<PageOutline entries={ENTRIES} current={null} onJump={first} />);
    const nav = outline();
    const button = screen.getByRole('button', { name: 'What I found' });
    const newest = vi.fn();
    rerender(<PageOutline entries={ENTRIES} current={null} onJump={newest} />);
    expect(outline()).toBe(nav);
    expect(screen.getByRole('button', { name: 'What I found' })).toBe(button);
    fireEvent.click(button);
    expect(newest).toHaveBeenCalledWith(ENTRIES[0]);
    expect(first).not.toHaveBeenCalled();
  });
});
