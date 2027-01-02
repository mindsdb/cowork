import { afterEach, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { blurButtonsAfterMouseClick, KEEPS_CLICK_FOCUS } from './clickFocus';

const frame = () => new Promise(resolve => { requestAnimationFrame(resolve); });

let stop: (() => void) | null = null;

afterEach(() => {
  stop?.();
  stop = null;
  document.body.replaceChildren();
});

function place(holder?: HTMLElement): HTMLButtonElement {
  const button = document.createElement('button');
  button.textContent = 'Show diff';
  (holder ?? document.body).append(button);
  if (holder) document.body.append(holder);
  return button;
}

it('drops focus from a button a mouse clicks, a frame after the click', async () => {
  stop = blurButtonsAfterMouseClick();
  const button = place();
  const focused = vi.fn();
  button.addEventListener('focus', focused);
  await userEvent.setup().click(button);
  await frame();
  expect(focused).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(document.body);
});

it('keeps focus on a button a mouse clicks inside an element that carries KEEPS_CLICK_FOCUS', async () => {
  stop = blurButtonsAfterMouseClick();
  const page = document.createElement('div');
  page.setAttribute(KEEPS_CLICK_FOCUS, '');
  const button = place(page);
  await userEvent.setup().click(button);
  await frame();
  expect(button).toHaveFocus();
});

it('keeps focus on a button pressed from the keyboard', async () => {
  stop = blurButtonsAfterMouseClick();
  const button = place();
  const user = userEvent.setup();
  await user.tab();
  await user.keyboard('{Enter}');
  await frame();
  expect(button).toHaveFocus();
});

it('drops nothing once the call it answers stops it', async () => {
  blurButtonsAfterMouseClick()();
  const button = place();
  await userEvent.setup().click(button);
  await frame();
  expect(button).toHaveFocus();
});
