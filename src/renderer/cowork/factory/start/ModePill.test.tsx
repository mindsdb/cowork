/*
 * The Start box's Mode pill, as the Mode board draws it in Normal Dark:
 * "Mode: Auto" in the kind pill's style, and a 340px listbox from the pill's
 * left edge, titled "Mode for this work item", whose options each carry a
 * note in 11.5px on a 1.4 line in #8A97AE, with the check by the option's
 * name. The styles come from the CSS files the app loads. happy-dom does no
 * layout, so the note's wrap is its white-space and its containment, and the
 * check's place is its option's alignment and its margin. The Start box's
 * tests hold the pill's place after the kind pill and its chevron.
 */
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ModePill } from './ModePill';

const STYLES = ['../../styles/globals.css', '../parts/parts.css', 'start-box.css'];

beforeEach(() => {
  for (const file of STYLES) {
    const style = document.createElement('style');
    style.dataset.file = file;
    style.textContent = readFileSync(join(__dirname, file), 'utf8');
    document.head.appendChild(style);
  }
  document.body.dataset.skin = 'normal';
  document.body.dataset.theme = 'dark';
});
afterEach(() => {
  document.head.querySelectorAll('style[data-file]').forEach(style => style.remove());
  delete document.body.dataset.skin;
  delete document.body.dataset.theme;
});

const MANUAL_NOTE = 'Waits on you at every ask.';
const AUTO_NOTE = 'Answers the asks it can for agents on MindsHub. What reaches other people waits on you.';
const pill = () => screen.getByRole('combobox', { name: 'Mode for this work item' });

async function openMenu(mode: 'manual' | 'auto', onChange = vi.fn()) {
  render(<div className="factory-start__context"><ModePill mode={mode} onChange={onChange} /></div>);
  await userEvent.click(pill());
  return within(await screen.findByRole('listbox'));
}

describe('the Mode pill', () => {
  it('reads "Mode: Auto" or "Mode: Manual" in the kind pill\'s style', () => {
    const view = render(<div className="factory-start__context"><ModePill mode="auto" onChange={vi.fn()} /></div>);
    expect(pill()).toHaveTextContent(/^Mode: Auto$/);
    const style = getComputedStyle(pill());
    expect(style.height).toBe('30px');
    expect(style.borderRadius).toBe('8px');
    expect(style.fontSize).toBe('12.5px');
    view.rerender(<div className="factory-start__context"><ModePill mode="manual" onChange={vi.fn()} /></div>);
    expect(pill()).toHaveTextContent(/^Mode: Manual$/);
  });

  it('opens "Mode for this work item" with each mode and its note, the shown mode checked', async () => {
    const menu = await openMenu('auto');
    expect(screen.getByText('Mode for this work item', { ignore: 'button *' })).toBeVisible();
    const manual = menu.getByRole('option', { name: new RegExp('^Manual') });
    const auto = menu.getByRole('option', { name: new RegExp('^Auto') });
    expect(within(manual).getByText(MANUAL_NOTE)).toBeVisible();
    expect(within(auto).getByText(AUTO_NOTE)).toBeVisible();
    expect(auto).toHaveAttribute('aria-selected', 'true');
    expect(manual).toHaveAttribute('aria-selected', 'false');
  });

  it('answers the picked mode', async () => {
    const onChange = vi.fn();
    const menu = await openMenu('auto', onChange);
    await userEvent.click(menu.getByRole('option', { name: new RegExp('^Manual') }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith('manual');
  });

  it('draws the 340px menu from the pill\'s left edge, with each note in 11.5px on a 1.4 line in #8A97AE, wrapped, and the check by the name', async () => {
    const menu = await openMenu('auto');
    let popup: HTMLElement | null = screen.getByRole('listbox');
    while (popup && popup.style.minWidth !== '340px') popup = popup.parentElement;
    expect(popup).not.toBeNull();
    /* Base UI centers a menu on its trigger unless told otherwise. */
    expect(screen.getByRole('listbox').closest('[data-align]')).toHaveAttribute('data-align', 'start');
    const note = getComputedStyle(menu.getByText(AUTO_NOTE));
    expect(note.fontSize).toBe('11.5px');
    expect(note.lineHeight).toBe('1.4');
    expect(note.color).toBe('#8A97AE');
    expect(note.whiteSpace).toBe('normal');
    expect(note.getPropertyValue('contain')).toBe('inline-size');
    const option = menu.getByRole('option', { name: new RegExp('^Auto') });
    expect(getComputedStyle(option).alignItems).toBe('flex-start');
    expect(getComputedStyle(option.lastElementChild!).marginTop).toBe('4px');
  });
});
