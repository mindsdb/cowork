// Anchored mode: the call site owns the trigger and the open state, so Base UI
// never wires dismissal and Menu supplies its own outside-press layer.
import { describe, it, expect, vi, onTestFinished } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { Menu, submenuFocusOutIgnored } from './Menu';

const anchor = { top: 10, left: 10, right: 40, bottom: 30, width: 30, height: 20, x: 10, y: 10 };

describe('Menu in anchored mode', () => {
  it('closes on a press anywhere outside the popup', () => {
    const onClose = vi.fn();
    render(<Menu open anchor={anchor} onClose={onClose} items={[{ label: 'Rename' }]} />);
    const layer = [...document.body.children].find((el) => el.style.position === 'fixed');

    fireEvent.mouseDown(layer);

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('paints the layer just under the popup, over the drag region', () => {
    // Chromium reads WebkitAppRegion as an alias of app-region; happy-dom only
    // knows the unprefixed name and drops the write otherwise.
    const proto = Object.getPrototypeOf(document.body.style);
    Object.defineProperty(proto, 'WebkitAppRegion', {
      configurable: true,
      get() { return this.getPropertyValue('app-region'); },
      set(value) { this.setProperty('app-region', value); },
    });
    onTestFinished(() => { delete proto.WebkitAppRegion; });
    render(<Menu open anchor={anchor} zIndex={120} onClose={vi.fn()} items={[{ label: 'Rename' }]} />);
    const layer = [...document.body.children].find((el) => el.style.position === 'fixed');

    expect(layer.style.zIndex).toBe('119');
    expect(layer.style.getPropertyValue('-webkit-app-region')
      || layer.style.WebkitAppRegion).toBe('no-drag');
  });

  it('renders no layer while closed', () => {
    render(<Menu open={false} anchor={anchor} onClose={vi.fn()} items={[{ label: 'Rename' }]} />);

    expect([...document.body.children].some((el) => el.style.position === 'fixed')).toBe(false);
  });

  it('leaves trigger mode to Base UI', () => {
    render(<Menu trigger={<button type="button">More</button>} items={[{ label: 'Rename' }]} />);

    fireEvent.click(screen.getByText('More'));

    expect([...document.body.children].some((el) => el.style.position === 'fixed')).toBe(false);
  });

  // ENG-5055: the account menu's Language list closed as the pointer left the
  // Language row for it. The parent popup takes focus back as the pointer
  // leaves the row, and with no Base UI trigger in anchored mode the fly-out
  // read that as focus leaving the menu.
  it('keeps a fly-out open when the parent popup takes focus back', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const items = [
      { label: 'Settings' },
      { label: 'Language', submenu: [{ label: 'English' }, { label: 'Deutsch' }] },
    ];
    render(<Menu open anchor={anchor} onClose={vi.fn()} items={items} ariaLabel="Account" />);
    await user.hover(screen.getByRole('menuitem', { name: 'Language' }));
    expect(await screen.findByRole('menuitem', { name: 'Deutsch' })).toBeInTheDocument();

    act(() => screen.getByRole('menu', { name: 'Account' }).focus());
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(screen.getByRole('menuitem', { name: 'Deutsch' })).toBeInTheDocument();
  });

  it('ignores only focus-out among the fly-out close reasons', () => {
    expect(submenuFocusOutIgnored('focus-out')).toBe(true);
    for (const reason of ['escape-key', 'outside-press', 'trigger-hover', 'item-press', 'list-navigation', undefined]) {
      expect(submenuFocusOutIgnored(reason)).toBe(false);
    }
  });
});
