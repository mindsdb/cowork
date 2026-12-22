import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { snapshot } from './inboxFixtures';
import { InboxLoadLine } from './InboxLoadState';
import type { InboxLoad } from './useFactoryInbox';

const loaded: InboxLoad = { snapshot: snapshot(), loading: false, failed: false, stale: false, live: true, syncedAt: null, retry: vi.fn() };

describe("the side bar's empty line", () => {
  it('sets "No work items yet." at 13 px weight 500 in the ink, and how to start one under it at 12 px in the muted ink', () => {
    render(<InboxLoadLine load={loaded} hasEntries={false} startShortcut="⌘N" />);
    const first = screen.getByText('No work items yet.');
    const second = screen.getByText('Start one with ⌘N.');
    expect(first.tagName).toBe('SPAN');
    expect(first).toHaveClass('block', 'text-[13px]', 'font-medium', 'text-ink');
    expect(second.tagName).toBe('SPAN');
    expect(second).toHaveClass('block', 'text-[12px]', 'text-ink-3');
    /* One paragraph holds both lines, and sets neither line's size, weight or ink. */
    const line = first.parentElement!;
    expect(line.tagName).toBe('P');
    expect(second.parentElement).toBe(line);
    expect(line.className).not.toMatch(/(^|\s)(text-\[|text-ink|font-)/);    /* ST-Lists stacks the two lines 7 px apart. */
    expect(line).toHaveClass('flex', 'flex-col', 'gap-[7px]');
  });

  it('shows the first line alone when Start work is off the build', () => {
    render(<InboxLoadLine load={loaded} hasEntries={false} />);
    const line = screen.getByText('No work items yet.').parentElement!;
    expect(line).toHaveTextContent(/^No work items yet\.$/);
  });
});
