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

/* An element's accessible name, as a screen reader reads it. */
function nameOf(element: HTMLElement, role: 'group' | 'button'): string {
  let name = '';
  within(element.parentElement as HTMLElement).getByRole(role, { name: (accessible, candidate) => {
    if (candidate === element) name = accessible;
    return candidate === element;
  } });
  return name;
}

/** The elements whose words name `element`, in order (aria-labelledby). */
export function namedBy(element: Element): HTMLElement[] {
  return (element.getAttribute('aria-labelledby') ?? '').split(' ').filter(Boolean).map(id => document.getElementById(id) as HTMLElement);
}

/** Opens the row's Details, or the only row's with no name, and returns
 * queries inside the popup. The button's name must be "Details" and the
 * whole of its row's name, so no two buttons on a page share it. */
export async function openDetails(name?: string | RegExp) {
  const button = name === undefined ? await screen.findByRole('button', { name: DETAILS })
    : within(await screen.findByRole('group', { name })).getByRole('button', { name: DETAILS });
  const row = button.closest<HTMLElement>('.factory-ask-row');
  expect(row).not.toBeNull();
  expect(nameOf(button, 'button')).toBe('Details ' + nameOf(row as HTMLElement, 'group'));
  fireEvent.click(button);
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
