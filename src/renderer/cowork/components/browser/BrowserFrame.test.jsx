import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserFrame, paneMayTakeFocus } from './BrowserFrame';
import { BrowserNote } from './BrowserNote';

describe('BrowserFrame docked on a phone', () => {
  it('minimizes instead of closing, keeps the page mounted, and expands from its header', async () => {
    const onClose = vi.fn();
    const onToggle = vi.fn();
    const { rerender, container } = render(
      <BrowserFrame hint="kayak.com" onClose={onClose} dock={{ collapsed: false, onToggle }}><iframe title="page" /></BrowserFrame>,
    );
    expect(screen.queryByRole('button', { name: 'Close browser' })).not.toBeInTheDocument();
    expect(container.querySelector('.browser-panel-scrim')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Minimize browser' }));
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();

    rerender(<BrowserFrame hint="kayak.com" onClose={onClose} dock={{ collapsed: true, onToggle }}><iframe title="page" /></BrowserFrame>);
    expect(container.querySelector('.browser-panel')).toHaveClass('is-docked', 'is-collapsed');
    expect(container.querySelector('iframe')).toBeInTheDocument();
    await userEvent.click(screen.getByText('kayak.com'));
    expect(onToggle).toHaveBeenCalledTimes(2);
  });

  it('closes with its X everywhere else', async () => {
    const onClose = vi.fn();
    render(<BrowserFrame hint="" onClose={onClose} />);
    await userEvent.click(screen.getAllByRole('button', { name: 'Close browser' }).at(-1));
    expect(onClose).toHaveBeenCalled();
  });
});

describe('BrowserFrame expanded on a phone', () => {
  it('has no header of its own, only a floating Minimize', async () => {
    const onToggle = vi.fn();
    const { container } = render(<BrowserFrame hint="kayak.com" onClose={vi.fn()} dock={{ collapsed: false, onToggle }}><iframe title="page" /></BrowserFrame>);
    expect(container.querySelector('.browser-panel__header')).toBeNull();
    expect(screen.queryByText('Browser')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Minimize browser' }));
    expect(onToggle).toHaveBeenCalled();
  });
});

describe("the pane's privacy note on a phone", () => {
  const css = readFileSync(resolve(__dirname, 'browser-panel.css'), 'utf8');
  it('stays on the open pane, and folds away only with the bar', () => {
    expect(css).not.toMatch(/\.browser-panel\.is-docked \.browser-panel__note\s*\{\s*display:\s*none/);
    expect(css).toMatch(/\.browser-panel\.is-docked\.is-collapsed \.browser-panel__note\s*\{\s*display:\s*none/);
  });
});

describe('paneMayTakeFocus', () => {
  it('lets the pane take focus from the page body or nothing only when the person wants it there, and never from elsewhere', () => {
    render(
      <>
        <button type="button">Elsewhere</button>
        <BrowserFrame hint="" onClose={vi.fn()}>
          <iframe title="page" />
        </BrowserFrame>
      </>,
    );
    const frame = screen.getByTitle('page');
    const elsewhere = screen.getByRole('button', { name: 'Elsewhere' });
    const both = (askedFrom = null) => [
      paneMayTakeFocus(frame, { fromBody: false, askedFrom }),
      paneMayTakeFocus(frame, { fromBody: true, askedFrom }),
    ];
    // The body holds the keyboard after a mouse click anywhere in the app: a key there is the app's.
    expect(document.activeElement).toBe(document.body);
    expect(both()).toEqual([false, true]);

    elsewhere.focus();
    expect(both()).toEqual([false, false]);
    expect(both(elsewhere)).toEqual([false, false]);

    Object.defineProperty(document, 'activeElement', { configurable: true, get: () => null });
    try {
      expect(both()).toEqual([false, true]);
    } finally {
      delete document.activeElement;
    }
  });

  it('takes focus inside the pane only where the keyboard would be lost, never from a control the person put it on', () => {
    render(
      <BrowserFrame
        hint=""
        onClose={vi.fn()}
        actions={<button type="button">Reload</button>}
        below={<BrowserNote>Where the page goes.</BrowserNote>}
      >
        <iframe title="page" />
        <input type="text" aria-label="Start field" />
      </BrowserFrame>,
    );
    const frame = screen.getByTitle('page');
    const reload = screen.getByRole('button', { name: 'Reload' });
    const summary = document.querySelector('.browser-panel__note > summary');
    const both = (askedFrom = null) => [
      paneMayTakeFocus(frame, { fromBody: false, askedFrom }),
      paneMayTakeFocus(frame, { fromBody: true, askedFrom }),
    ];

    // The viewer that has the keyboard keeps it.
    frame.focus();
    expect(both()).toEqual([true, true]);

    // The person put the keyboard on the note's summary to read it: it stays there.
    summary.focus();
    expect(document.activeElement).toBe(summary);
    expect(both()).toEqual([false, false]);
    expect(both(reload)).toEqual([false, false]);

    // Reload keeps the keyboard after a press from the keyboard: the viewer the person asked for with it takes it.
    reload.focus();
    expect(both()).toEqual([false, false]);
    expect(both(reload)).toEqual([true, true]);

    // A field keeps the keyboard while the person can type in it, even the one they sent from.
    const field = screen.getByRole('textbox', { name: 'Start field' });
    field.focus();
    expect(both(field)).toEqual([false, false]);
    // Once it turns off, as the start page's does when it sends, the keyboard would be lost there.
    field.disabled = true;
    expect(both()).toEqual([true, true]);
  });
});
