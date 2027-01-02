import { useState } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { CHORD_PLATFORMS, runOn } from '../../../../../tests/helpers/chordPlatforms';
import { placeAtSelection, SelectionToolbar } from './SelectionToolbar';

describe('placeAtSelection', () => {
  const size = { width: 300, height: 38 };
  const view = { top: 100, height: 400, width: 600 };
  it.each([
    ['under the selection', { top: 200, bottom: 220, left: 40 }, { top: 226, left: 40 }],
    ['over it at the foot of the view', { top: 460, bottom: 480, left: 40 }, { top: 416, left: 40 }],
    ['inside the view beside a selection longer than it', { top: 50, bottom: 900, left: 40 }, { top: 456, left: 40 }],
    ['at the top of the view when the selection ends above it', { top: 20, bottom: 60, left: 40 }, { top: 100, left: 40 }],
    ['inside the right edge', { top: 200, bottom: 220, left: 500 }, { top: 226, left: 294 }],
  ])('goes %s', (_, at, place) => {
    expect(placeAtSelection(at, size, view)).toEqual(place);
  });

  it('keeps the gap it is given on either side of the selection', () => {
    expect(placeAtSelection({ top: 200, bottom: 220, left: 40 }, size, view, 8).top).toBe(228);
    expect(placeAtSelection({ top: 460, bottom: 480, left: 40 }, size, view, 8).top).toBe(414);
  });
});

function shown(more: Partial<Parameters<typeof SelectionToolbar>[0]> = {}) {
  const calls = {
    onHighlight: vi.fn(), onNote: vi.fn(), onComment: vi.fn(), onTodo: vi.fn(), onLeave: vi.fn(), onAttach: vi.fn(async () => {}), onCancel: vi.fn(),
  };
  const formats = { pressed: new Set(['bold'] as const), style: 'text' as const, onFormat: vi.fn(), onStyle: vi.fn() };
  function Host() {
    const [at] = useState({ top: 0, bottom: 20, left: 0 });
    return <SelectionToolbar at={at} container={null} formats={formats} picking={false} {...calls} {...more} />;
  }
  render(<Host />);
  return { ...calls, formats };
}

it('is one Tab stop, which the arrow keys, Home and End move along, and Esc leaves', async () => {
  const user = userEvent.setup();
  const { onLeave } = shown();
  await user.tab();
  expect(screen.getByRole('button', { name: 'Text style: Text' })).toHaveFocus();
  await user.keyboard('{ArrowRight}');
  expect(screen.getByRole('button', { name: 'Bold' })).toHaveFocus();
  await user.keyboard('{End}');
  expect(screen.getByRole('button', { name: 'More actions' })).toHaveFocus();
  await user.keyboard('{ArrowRight}{ArrowLeft}{Home}');
  expect(screen.getByRole('button', { name: 'Text style: Text' })).toHaveFocus();
  expect(screen.getAllByRole('button').filter(button => button.tabIndex === 0)).toHaveLength(1);
  await user.keyboard('{Escape}');
  expect(onLeave).toHaveBeenCalledTimes(1);
});

it('offers Text, Heading, Numbered list, Checklist and Quote, and marks the lines’ own style', async () => {
  const user = userEvent.setup();
  const { formats } = shown();
  await user.click(screen.getByRole('button', { name: 'Text style: Text' }));
  const items = await screen.findAllByRole('menuitemradio');
  expect(items.map(item => item.textContent)).toEqual(['Text', 'Heading', 'Numbered list', 'Checklist', 'Quote']);
  expect(items.map(item => item.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false', 'false', 'false']);
  await user.click(items[3]);
  await waitFor(() => expect(formats.onStyle).toHaveBeenCalledExactlyOnceWith('taskList'));
});

it('marks a format the selection holds as pressed, and link as none', () => {
  shown();
  expect(screen.getByRole('button', { name: 'Bold' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('button', { name: 'Italic' })).toHaveAttribute('aria-pressed', 'false');
  expect(screen.getByRole('button', { name: 'Link' })).not.toHaveAttribute('aria-pressed');
});

it('has no formats where the page can’t be edited', () => {
  shown({ formats: undefined });
  expect(screen.queryByRole('button', { name: 'Bold' })).toBeNull();
  expect(screen.getByRole('button', { name: /^Highlight/ })).toBeInTheDocument();
});

it('holds only Attach here and Cancel while the user picks new words', () => {
  shown({ picking: true });
  expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual(['Attach here', 'Cancel']);
});

it.each(CHORD_PLATFORMS)('leaves out its key hints only off a Mac where they wrap it to another line, on $name', platform => {
  runOn(platform);
  /* One line high with a Mac's hints, and two with wider ones. */
  const height = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.querySelector('kbd')?.textContent === 'Ctrl+Shift+H' ? 66 : 36;
  });
  onTestFinished(() => { height.mockRestore(); });
  shown();
  expect(screen.getByRole('toolbar').hasAttribute('data-keys-out')).toBe(platform.name === 'Linux');
  expect(screen.getByRole('button', { name: 'Highlight' })).toHaveAttribute('aria-keyshortcuts', platform.aria.replace('Enter', 'Shift+H'));
});
