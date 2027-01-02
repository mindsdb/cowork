/*
 * Test helpers for asks shown as rows (AskRow): find a row by its kind or its
 * line, open its Details, and open a row's or a card's ⋯ menu.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect } from 'vitest';

/** The open ask's row, named by its kind and its line. */
export function askRow(name: string | RegExp): HTMLElement {
  return screen.getByRole('group', { name });
}

/* A row's Details button, whose name carries the row's kind and line after
   "Details" (AskRow). */
const DETAILS = /^Details /;
/* The ⋯ button, whose name in a row carries the row's name too. */
const MORE = /^More actions/;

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

/** Opens the ⋯ menu in `scope`, or the page's only one, and returns queries
 * inside it. */
export async function openMore(scope: HTMLElement = document.body) {
  await userEvent.click(within(scope).getByRole('button', { name: MORE }));
  return within(await screen.findByRole('menu'));
}

/** Picks an action in the ⋯ menu of `scope`, and waits for the menu to go. */
export async function pickMore(name: string | RegExp, scope?: HTMLElement): Promise<void> {
  await userEvent.click((await openMore(scope)).getByRole('menuitem', { name }));
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
}

/* The only row on the page that opens Details, from its button or its ⋯ menu. */
async function onlyRow(): Promise<HTMLElement> {
  return waitFor(() => {
    const rows = [...document.querySelectorAll<HTMLElement>('.factory-ask-row')]
      .filter(row => within(row).queryAllByRole('button', { name: /^(?:Details|More actions) / }).length > 0);
    expect(rows).toHaveLength(1);
    return rows[0];
  });
}

/** Opens the row's Details, or the only row's with no name, and returns
 * queries inside the popup. Details is a button beside one answer, and in the
 * ⋯ menu after two. The button that leads there is named by its own word and
 * the whole of its row's name, so no two buttons on a page share it. */
export async function openDetails(name?: string | RegExp) {
  const row = name === undefined ? await onlyRow() : await screen.findByRole('group', { name });
  const button = within(row).queryByRole('button', { name: DETAILS });
  if (button) {
    expect(nameOf(button, 'button')).toBe('Details ' + nameOf(row, 'group'));
    fireEvent.click(button);
  } else {
    expect(nameOf(within(row).getByRole('button', { name: MORE }), 'button')).toBe('More actions ' + nameOf(row, 'group'));
    await pickMore('Details', row);
  }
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
