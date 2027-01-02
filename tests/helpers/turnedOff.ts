import { expect } from 'vitest';

/* Whether a button is turned off: by its disabled attribute, or by
   aria-disabled when it stays focusable so its tooltip can say why (Base UI's
   focusableWhenDisabled, as on the Start box's Start). jest-dom's
   toBeDisabled and toBeEnabled read the attribute alone, so a focusable
   turned-off button reads as enabled to them. */
export function isTurnedOff(button: HTMLElement): boolean {
  return button.hasAttribute('disabled') || button.getAttribute('aria-disabled') === 'true';
}

export function expectTurnedOn(button: HTMLElement): void {
  expect(isTurnedOff(button), `"${button.textContent}" is turned off`).toBe(false);
}

export function expectTurnedOff(button: HTMLElement): void {
  expect(isTurnedOff(button), `"${button.textContent}" is turned on`).toBe(true);
}
