/*
 * Test helpers for asks shown as rows (AskRow): find a row by its kind or its
 * line, and open its Details.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { expect } from 'vitest';

/** The open ask's row, named by its kind and its line. */
export function askRow(name: string | RegExp): HTMLElement {
  return screen.getByRole('group', { name });
}

/* A row's Details button, whose name carries the row's kind and line after
   "Details" (AskRow). */
const DETAILS = /^Details /;

/** Opens the row's Details, or the only row's with no name, and returns
 * queries inside the popup. */
export async function openDetails(name?: string | RegExp) {
  fireEvent.click(name === undefined ? await screen.findByRole('button', { name: DETAILS })
    : within(await screen.findByRole('group', { name })).getByRole('button', { name: DETAILS }));
  return within(await screen.findByRole('dialog'));
}

/** Opens the Before … starts tab in the open Details. */
export function checksTab(): void {
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('tab', { name: /^Before / }));
}

/** Closes the open Details with its ×, and waits for the popup to go. */
export async function closeDetails(): Promise<void> {
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
}
