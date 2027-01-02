// Anchored mode: the call site owns the trigger and the open state, so Base UI
// never wires dismissal and Menu supplies its own outside-press layer.
import { describe, it, expect, vi, onTestFinished } from 'vitest';
import { createRef } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { Menu, MenuPlainItem, MenuRadioGroup, MenuRadioItem, submenuFocusOutIgnored } from './Menu';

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

describe('Menu in trigger mode', () => {
  const items = [{ label: 'Rename' }];
  const trigger = <button type="button">More</button>;
  const openMenu = async (name) => {
    await userEvent.click(screen.getByRole('button', { name: 'More' }));
    return screen.findByRole('menu', name && { name });
  };
  /* A page 500px tall, and an anchor whose lower edge sits at `bottom`. */
  const anchorAt = (bottom) => {
    const root = document.documentElement;
    for (const side of ['clientHeight', 'clientWidth']) {
      Object.defineProperty(root, side, { configurable: true, value: 500 });
      onTestFinished(() => { delete root[side]; });
    }
    return { getBoundingClientRect: () => ({ ...anchor, y: bottom - 20, top: bottom - 20, bottom }) };
  };

  it('reports each open and close to onOpenChange while it keeps its own state', async () => {
    const onOpenChange = vi.fn();
    render(<Menu trigger={trigger} items={items} onOpenChange={onOpenChange} />);
    await openMenu();
    expect(onOpenChange.mock.calls.map(([open]) => open)).toEqual([true]);

    await userEvent.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(onOpenChange.mock.calls.map(([open]) => open)).toEqual([true, false]);
    expect(onOpenChange.mock.lastCall[1].reason).toBe('escape-key');
  });

  it('closes and reports it when focus moves into an iframe', async () => {
    const onOpenChange = vi.fn();
    render(<><Menu trigger={trigger} items={items} onOpenChange={onOpenChange} /><iframe title="Preview" /></>);
    await openMenu();
    const frame = vi.spyOn(document, 'activeElement', 'get').mockReturnValue(document.querySelector('iframe'));
    fireEvent.blur(window);
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    frame.mockRestore();

    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(onOpenChange).toHaveBeenLastCalledWith(false, { reason: 'frame-focus' });
  });

  it("draws the caller's rows in place of items, with the menu's roles, arrow keys and picks", async () => {
    const onPick = vi.fn();
    const onAct = vi.fn();
    render(<Menu trigger={trigger} items={items}>
      <MenuRadioGroup value="a" onValueChange={(value) => onPick(value)}>
        <MenuRadioItem value="a" closeOnClick>First</MenuRadioItem>
        <MenuRadioItem value="b" closeOnClick>Second</MenuRadioItem>
      </MenuRadioGroup>
      <MenuPlainItem closeOnClick={false} onClick={onAct}>Sign in</MenuPlainItem>
    </Menu>);
    const menu = await openMenu();
    expect(within(menu).queryByText('Rename')).toBeNull();
    expect(within(menu).getByRole('menuitemradio', { name: 'First' })).toHaveAttribute('aria-checked', 'true');

    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Sign in' }));
    expect(onAct).toHaveBeenCalledOnce();
    expect(menu).toBeInTheDocument();

    act(() => within(menu).getByRole('menuitemradio', { name: 'First' }).focus());
    await userEvent.keyboard('{ArrowDown}{Enter}');
    expect(onPick).toHaveBeenCalledExactlyOnceWith('b');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  });

  it("is named by aria-labelledby, and by its trigger without one", async () => {
    const { unmount } = render(<Menu trigger={trigger} aria-labelledby="who"><div id="who">Who runs it</div></Menu>);
    await openMenu('Who runs it');
    unmount();

    render(<Menu trigger={trigger} items={items} />);
    await openMenu('More');
  });

  it('fills the open trigger unless openTriggerFill is false', async () => {
    const { rerender } = render(<Menu trigger={trigger} items={items} />);
    expect(screen.getByRole('button', { name: 'More' }).className).toContain('data-[popup-open]:!bg-surface-2');

    rerender(<Menu trigger={trigger} items={items} openTriggerFill={false} />);
    expect(screen.getByRole('button', { name: 'More' }).className).not.toContain('popup-open');
  });

  it('anchors to what a function finds, or to a ref, when it opens', async () => {
    const width = (value) => ({ ...anchor, right: anchor.left + value, width: value });
    const frame = document.createElement('div');
    frame.getBoundingClientRect = () => width(640);
    const find = vi.fn(() => frame);
    const { unmount } = render(<Menu trigger={trigger} items={items} anchor={find} width="anchor" />);
    expect(find).not.toHaveBeenCalled();
    const anchorWidth = (menu) => menu.parentElement.style.getPropertyValue('--anchor-width');
    const menu = await openMenu();
    await waitFor(() => expect(anchorWidth(menu)).toBe('640px'));
    expect(menu.style.getPropertyValue('--cw-menu-w')).toBe('var(--anchor-width)');
    expect(menu.style.maxWidth).toBe('var(--anchor-width)');
    unmount();

    const ref = createRef();
    render(<><div ref={ref} /><Menu trigger={trigger} items={items} anchor={ref} width="anchor" /></>);
    ref.current.getBoundingClientRect = () => width(480);
    const second = await openMenu();
    await waitFor(() => expect(anchorWidth(second)).toBe('480px'));
  });

  it.each([
    { name: 'flips 5px from the edge by default', bottom: 490, props: {}, side: 'top' },
    { name: 'uses the space to the edge with collisionPadding 0', bottom: 490, props: { collisionPadding: 0 }, side: 'bottom' },
    { name: 'stays on its side when collisionAvoidance says so', bottom: 498, props: { collisionAvoidance: { side: 'none' } }, side: 'bottom' },
  ])('$name', async ({ bottom, props, side }) => {
    render(<Menu trigger={trigger} items={items} anchor={anchorAt(bottom)} {...props} />);
    const menu = await openMenu();
    await waitFor(() => expect(menu).toHaveAttribute('data-side', side));
  });
});
