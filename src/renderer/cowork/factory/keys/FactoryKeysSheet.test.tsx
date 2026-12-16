import { useState } from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { FactoryKeysSheet } from './FactoryKeysSheet';

function Window() {
  const [open, setOpen] = useState(false);
  return <>
    <button onClick={() => setOpen(true)}>Show shortcuts</button>
    <FactoryKeysSheet open={open} onClose={() => setOpen(false)} />
  </>;
}

describe('Factory Keys', () => {
  it('organizes all shortcuts by context, including keys other views own', async () => {
    render(<Window />);
    await userEvent.click(screen.getByRole('button', { name: 'Show shortcuts' }));
    const sheet = within(await screen.findByRole('dialog', { name: 'Keys' }));
    expect(sheet.getByRole('heading', { level: 2, name: 'Keys' })).toBeVisible();
    expect(sheet.getAllByRole('heading', { level: 3 }).map(heading => heading.textContent)).toEqual([
      'Anywhere in Factory', 'On a Library page', 'In a list', 'On a work item', 'On an ask', 'History, panes and the Terminal',
    ]);

    const groups = [
      ['Anywhere in Factory', '⌘123 ⌘K ⌘N C ⇧C A ⌘B ?'],
      ['On a Library page', 'h n ] ⌘↵'],
      ['In a list', 'JK ↵ ⇧J ⌘A / E X Z esc'],
      ['On a work item', 'F2 S P D E X Z'],
      ['On an ask', '⌘↵ Tab esc'],
      ['History, panes and the Terminal', '⌘[ ⌘] ⌘W ⌘\\ ⌘click ⌘J ⌘T ⌘esc'],
    ];
    for (const [name, expected] of groups) {
      const group = within(sheet.getByRole('region', { name }));
      expect(group.getAllByRole('definition').map(row => row.textContent)).toEqual(expected.split(' '));
    }
    /* ⌘N opens the Start box, so its row names the action, not the Plan agent. */
    const anywhere = within(sheet.getByRole('region', { name: 'Anywhere in Factory' }));
    expect(anywhere.getByText('Start work').nextElementSibling).toHaveTextContent('⌘N');
    expect(anywhere.queryByText('Plan')).toBeNull();
    const reader = within(sheet.getByRole('region', { name: 'On a Library page' }));
    expect(reader.getByText('Show or hide Details').nextElementSibling).toHaveTextContent(']');
    expect(reader.getByText('Send the tray’s notes').nextElementSibling).toHaveTextContent('⌘↵');
    const item = within(sheet.getByRole('region', { name: 'On a work item' }));
    expect(item.getByText('Start work on a to-do').nextElementSibling).toHaveTextContent('S');
    const terminal = within(sheet.getByRole('region', { name: 'History, panes and the Terminal' }));
    expect(terminal.getByText('Open a link in the other pane').nextElementSibling).toHaveTextContent('⌘click');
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
