// Answers the confirm dialog that is open, by the name of the button to
// press. One place to adapt when a confirm's role or labels change.
import { fireEvent, screen, within } from '@testing-library/react';

export async function confirmDialog(button = 'Delete'): Promise<void> {
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: button }));
}
