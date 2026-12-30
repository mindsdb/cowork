import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../platform/host', () => ({ host: { userTerminal: null } }));

import { terminalPanel } from './panelState';
import { resetTerminalPanel } from './panelStateForTests';
import { installShowSignInTab } from './showSignInTabForTests';
import { useHeldForSignInTab, useWaitForSignInTab } from './signInTab';

let terminal: ReturnType<typeof installShowSignInTab>;
beforeEach(() => {
  resetTerminalPanel({ shown: true });
  terminal = installShowSignInTab();
});
afterEach(() => terminal.restore());

/* A sign-in tab shows, which closes Settings. */
function waiting() {
  const view = renderHook(({ settingsOpen }) => useWaitForSignInTab(settingsOpen), { initialProps: { settingsOpen: true } });
  expect(view.result.current).toBe(false);
  terminal.show();
  view.rerender({ settingsOpen: false });
  terminal.change({ kind: 'running' });
  expect(view.result.current).toBe(true);
  return view;
}

it.each<[string, () => void]>([
  ['the login signs in', () => terminal.change({ kind: 'exited', exitCode: 0 })],
  ['its tab closes', () => terminal.change(null)],
  ['the Terminal panel hides', () => act(() => terminalPanel.hide())],
])('waits for the sign-in tab until %s', (_name, end) => {
  const { result } = waiting();
  end();
  expect(result.current).toBe(false);
});

it.each([
  { kind: 'exited', exitCode: 1 }, { kind: 'exited', exitCode: 0, signal: 2 }, { kind: 'failed', exitCode: 127 },
] as const)('keeps waiting over a login that ends as %j, so its output can be read, until Settings opens', (state) => {
  const { result, rerender } = waiting();
  terminal.change(state);
  expect(result.current).toBe(true);
  rerender({ settingsOpen: true });
  expect(result.current).toBe(false);
  rerender({ settingsOpen: false });
  expect(result.current).toBe(false);
});

it('waits when Settings closed before the tab showed', () => {
  const { result } = renderHook(() => useWaitForSignInTab(false));
  terminal.show();
  expect(result.current).toBe(true);
});

it('does not wait under a dialog that stays open and keeps the focus', () => {
  render(<div role="dialog" aria-modal="true"><button>Add a source</button></div>);
  act(() => screen.getByRole('button', { name: 'Add a source' }).focus());
  const { result } = renderHook(() => useWaitForSignInTab(false));
  terminal.show();
  expect(result.current).toBe(false);
});

/* The window's page, its Terminal panel and a menu over it, with a dialog that waits when `held`. */
function Window({ held, onPage }: { held: boolean; onPage: () => void }) {
  useHeldForSignInTab(held);
  const waits = useWaitForSignInTab(false);
  return <>
    <output>{waits ? 'waits' : 'back'}</output>
    <button onClick={onPage} onPointerDown={onPage}>Page</button>
    <div className="factory-workspace__terminal-divider"><button>Handle</button></div>
    <section className="user-terminal"><button>Shell</button></section>
    <div data-base-ui-portal=""><button>Menu item</button></div>
  </>;
}

/* The events of one mouse click, with the state after each. */
function clickThrough(name: string) {
  const target = screen.getByRole('button', { name });
  return [fireEvent.pointerDown, fireEvent.mouseDown, fireEvent.click].map((fire) => {
    fire(target);
    return screen.getByRole('status').textContent;
  });
}

describe('leaving the Terminal', () => {
  it('brings back a dialog that waits, with a click that reaches nothing else', () => {
    const onPage = vi.fn();
    render(<Window held onPage={onPage} />);
    terminal.show();
    expect(clickThrough('Shell')).toEqual(['waits', 'waits', 'waits']);
    expect(clickThrough('Menu item')).toEqual(['waits', 'waits', 'waits']);
    expect(clickThrough('Handle')).toEqual(['waits', 'waits', 'waits']);
    /* The dialog returns as the press ends, so no part of it lands there. */
    expect(clickThrough('Page')).toEqual(['waits', 'waits', 'back']);
    expect(onPage).not.toHaveBeenCalled();
    clickThrough('Page');
    expect(onPage).toHaveBeenCalledTimes(2);
  });

  it('brings it back on a right click too, which opens no menu', () => {
    const onPage = vi.fn();
    render(<Window held onPage={onPage} />);
    terminal.show();
    const page = screen.getByRole('button', { name: 'Page' });
    fireEvent.pointerDown(page, { button: 2 });
    expect(fireEvent.contextMenu(page)).toBe(false);
    /* Chromium on Linux pastes on a middle button's release. */
    expect(fireEvent.pointerUp(page, { button: 2 })).toBe(false);
    expect(fireEvent.mouseUp(page, { button: 2 })).toBe(false);
    expect(screen.getByRole('status')).toHaveTextContent('waits');
    fireEvent(page, new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 2 }));
    expect(screen.getByRole('status')).toHaveTextContent('back');
    expect(onPage).not.toHaveBeenCalled();
  });

  it('counts a drag from the panel to the page as a press in the panel', () => {
    render(<Window held onPage={() => {}} />);
    terminal.show();
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Shell' }));
    fireEvent.click(document.body);
    expect(screen.getByRole('status')).toHaveTextContent('waits');
    /* A key's click has no press before it. */
    fireEvent.click(screen.getByRole('button', { name: 'Page' }));
    expect(screen.getByRole('status')).toHaveTextContent('back');
  });

  it('forgets a touch that ends as a scroll', () => {
    render(<Window held onPage={() => {}} />);
    terminal.show();
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Page' }));
    fireEvent.pointerCancel(screen.getByRole('button', { name: 'Page' }));
    fireEvent.click(screen.getByRole('button', { name: 'Shell' }));
    expect(screen.getByRole('status')).toHaveTextContent('waits');
  });

  it('brings it back on the key that leaves the terminal, though the focus goes nowhere', async () => {
    render(<Window held onPage={() => {}} />);
    terminal.show();
    const shell = screen.getByRole('button', { name: 'Shell' });
    act(() => shell.focus());
    shell.addEventListener('keydown', () => shell.blur());
    fireEvent.keyDown(shell, { key: 'Escape' });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve)); });
    expect(screen.getByRole('status')).toHaveTextContent('waits');
    fireEvent.keyDown(shell, { key: 'Escape', ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('back'));
  });

  it('lets a click through when no dialog waits', () => {
    const onPage = vi.fn();
    const { rerender } = render(<Window held onPage={onPage} />);
    rerender(<Window held={false} onPage={onPage} />);
    terminal.show();
    expect(clickThrough('Page')).toEqual(['back', 'back', 'back']);
    expect(onPage).toHaveBeenCalledTimes(2);
  });

  it('counts a focus elsewhere only once the terminal had it', () => {
    render(<Window held onPage={() => {}} />);
    terminal.show();
    const focus = (name: string) => act(() => screen.getByRole('button', { name }).focus());
    focus('Page');
    expect(screen.getByRole('status')).toHaveTextContent('waits');
    focus('Shell');
    focus('Menu item');
    expect(screen.getByRole('status')).toHaveTextContent('waits');
    focus('Page');
    expect(screen.getByRole('status')).toHaveTextContent('back');
  });
});
