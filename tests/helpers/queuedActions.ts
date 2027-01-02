// A queued item's actions, which its view shows on one row: Send now or Send
// anyway as a button, and the rest in the row's ⋯ menu (QueuedActions). One
// place to adapt when an action moves between the two. The menu's popup sits
// outside the row and hides the rest of the page from roles while it is
// open, so each call closes it again.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const MORE = 'More for this message';

/** The row's ⋯ button. */
export function queuedMore(row: HTMLElement): HTMLElement {
  return within(row).getByRole('button', { name: MORE });
}

/** Opens the row's ⋯ menu. */
export async function openQueuedMenu(row: HTMLElement): Promise<HTMLElement> {
  await userEvent.click(queuedMore(row));
  return screen.findByRole('menu', { name: MORE });
}

/** Closes the ⋯ menu that is open. */
export async function closeQueuedMenu(): Promise<void> {
  await userEvent.keyboard('{Escape}');
  await waitFor(() => { if (screen.queryByRole('menu', { name: MORE })) throw new Error('The ⋯ menu is still open.'); });
}

/** Every action the row offers, in order: its buttons, then its menu's items. */
export async function queuedActions(row: HTMLElement): Promise<(string | null)[]> {
  const buttons = within(row).getAllByRole('button').filter(button => button !== queuedMore(row)).map(button => button.textContent);
  const items = within(await openQueuedMenu(row)).getAllByRole('menuitem').map(item => item.textContent);
  await closeQueuedMenu();
  return [...buttons, ...items];
}

/** Picks `action` from the row's ⋯ menu. */
export async function pickQueuedAction(row: HTMLElement, action: 'Copy as Markdown' | 'Edit' | 'Remove'): Promise<void> {
  await userEvent.click(within(await openQueuedMenu(row)).getByRole('menuitem', { name: action }));
}
