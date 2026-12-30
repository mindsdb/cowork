import { screen, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';

/* The base branch picker in an open repository row. */
export function baseBranchPicker(container: HTMLElement): HTMLElement {
  return within(container).getByRole('combobox', { name: 'Base branch' });
}

/* Types a branch into the open row's picker, and picks it whether it is listed or not. */
export async function pickBaseBranch(user: UserEvent, container: HTMLElement, branch: string) {
  await user.click(baseBranchPicker(container));
  await user.type(await screen.findByRole('combobox', { name: 'Find a branch…' }), branch);
  await user.click(screen.queryByRole('option', { name: branch }) ?? screen.getByRole('option', { name: `Use ‘${branch}’` }));
}
