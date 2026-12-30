import { useState } from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { host } from '../../../platform/host';
import { FactoryKeysSheet } from './FactoryKeysSheet';

function Window() {
  const [open, setOpen] = useState(false);
  return <>
    <button onClick={() => setOpen(true)}>Show shortcuts</button>
    <FactoryKeysSheet open={open} onClose={() => setOpen(false)} />
  </>;
}

/* Each group's rows, as the text of their key caps, one space between rows. */
function expectGroups(sheet: ReturnType<typeof within>, groups: readonly (readonly [name: string, keys: string])[]) {
  for (const [name, expected] of groups) {
    const group = within(sheet.getByRole('region', { name }));
    expect(group.getAllByRole('definition').map(row => Array.from(row.children, cap => cap.textContent).join('+'))).toEqual(expected.split(' '));
  }
}

describe('Factory Keys', () => {
  beforeEach(() => { vi.spyOn(host, 'isMac').mockReturnValue(true); });
  afterEach(() => { vi.restoreAllMocks(); });

  it('organizes all shortcuts by context, including keys other views own', async () => {
    render(<Window />);
    await userEvent.click(screen.getByRole('button', { name: 'Show shortcuts' }));
    const sheet = within(await screen.findByRole('dialog', { name: 'Keys' }));
    expect(sheet.getByRole('heading', { level: 2, name: 'Keys' })).toBeVisible();
    expect(sheet.getAllByRole('heading', { level: 3 }).map(heading => heading.textContent)).toEqual([
      'Anywhere in Factory', 'On a Library page', 'In a list', 'Tabs', 'On a work item', 'On an ask', 'History and the Terminal',
    ]);

    expectGroups(sheet, [
      ['Anywhere in Factory', '⌘+1+2+3 ⌘+K ⌘+N C ⇧+C A ⌘+B ?'],
      ['On a Library page', '⌘+⇧+H ⌘+⇧+N ⌘+⇧+C ] ⌘+↵'],
      ['In a list', 'J+K ↵ ⇧+J ⌘+A / E X Z esc'],
      ['Tabs', '⌘+W ⌘+⇧+T ⌃+Tab ⌃+⇧+Tab'],
      ['On a work item', 'F2 P D E X Z'],
      ['On an ask', '⌘+↵ Tab esc'],
      ['History and the Terminal', '⌘+[ ⌘+] ⌘+J ⌘+T ⌘+esc'],
    ]);
    /* ⌘N opens New work item, so its row names the page, not the Plan agent. */
    const anywhere = within(sheet.getByRole('region', { name: 'Anywhere in Factory' }));
    expect(anywhere.getByText('New work item').nextElementSibling).toHaveTextContent('⌘N');
    expect(anywhere.queryByText('Plan')).toBeNull();
    const reader = within(sheet.getByRole('region', { name: 'On a Library page' }));
    expect(reader.getByText('Show or hide Details').nextElementSibling).toHaveTextContent(']');
    expect(reader.getByText('Send the tray’s notes').nextElementSibling).toHaveTextContent('⌘↵');
    const item = within(sheet.getByRole('region', { name: 'On a work item' }));
    expect(item.queryByText('S')).toBeNull();
    const terminal = within(sheet.getByRole('region', { name: 'History and the Terminal' }));
    expect(terminal.getByText('New terminal tab').nextElementSibling).toHaveTextContent('⌘T');
    expect(terminal.queryByText('Copy from the terminal')).toBeNull();
  });

  it('names the Ctrl and Shift keys off a Mac, each on a cap of its own, and the keys the Terminal has there', async () => {
    vi.mocked(host.isMac).mockReturnValue(false);
    render(<Window />);
    await userEvent.click(screen.getByRole('button', { name: 'Show shortcuts' }));
    const sheet = within(await screen.findByRole('dialog', { name: 'Keys' }));
    expectGroups(sheet, [
      ['Anywhere in Factory', 'Ctrl+1+2+3 Ctrl+K Ctrl+N C Shift+C A Ctrl+B ?'],
      ['On a Library page', 'Ctrl+Shift+H Ctrl+Shift+N Ctrl+Shift+C ] Ctrl+↵'],
      ['In a list', 'J+K ↵ Shift+J Ctrl+A / E X Z esc'],
      ['Tabs', 'Ctrl+W Ctrl+Shift+T Ctrl+Tab Ctrl+Shift+Tab'],
      ['On a work item', 'F2 P D E X Z'],
      ['On an ask', 'Ctrl+↵ Tab esc'],
      ['History and the Terminal', 'Ctrl+[ Ctrl+] Ctrl+` Ctrl+Shift+` Ctrl+Shift+C Ctrl+Shift+esc'],
    ]);
    const terminal = within(sheet.getByRole('region', { name: 'History and the Terminal' }));
    expect(terminal.getAllByRole('term').map(row => row.textContent)).toEqual([
      'Back', 'Forward', 'Show or hide the Terminal', 'New terminal tab', 'Copy from the terminal', 'Leave the terminal',
    ]);
  });

  it('dismisses with Escape or the close button', async () => {
    render(<Window />);
    const opener = screen.getByRole('button', { name: 'Show shortcuts' });
    await userEvent.click(opener);
    await screen.findByRole('dialog', { name: 'Keys' });
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();

    await userEvent.click(opener);
    const sheet = within(await screen.findByRole('dialog', { name: 'Keys' }));
    await userEvent.click(sheet.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
