/*
 * The Start box's Mode pill, as the Mode board draws it in Normal Dark:
 * "Mode: Auto" in the kind pill's style, and a 420px listbox from the pill's
 * left edge on #131D31 with the #2A3957 line, 12px corners and the board's
 * shadow, titled "Mode for this work item" in 11.5px, whose options each
 * carry the mode's name in 13.5px and a note in 12px on a 1.45 line in
 * #8A97AE, with the 14px check by the option's name, and whose foot line
 * under an inset rule says the pick stays for the project. The open pill
 * takes the board's open state. The styles come from the CSS files the app
 * loads, in the app's order: Tailwind's utilities, built here from the
 * Select's own classes with the app's Tailwind config, load last
 * (main.tsx), so a rule that ties with a utility loses here as it does in
 * the app. happy-dom does no layout, so the note's wrap is its white-space
 * and its containment, and the check's place is its option's alignment and
 * its margin. happy-dom computes no color-mix(), so the fills made with it
 * are read from the stylesheet. The Start box's tests hold the pill's place
 * after the kind pill and its chevron.
 */
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import postcss from 'postcss';
import tailwindcss from 'tailwindcss';
import loadConfig from 'tailwindcss/loadConfig';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ModePill } from './ModePill';

const STYLES = ['../../styles/globals.css', '../parts/parts.css', 'start-box.css'];
const startBoxCss = readFileSync(join(__dirname, 'start-box.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/* The utilities the app's Tailwind build makes for the Select's classes. */
let utilities = '';
beforeAll(async () => {
  const select = readFileSync(join(__dirname, '../../components/ui/Select.tsx'), 'utf8');
  const tailwindConfig = loadConfig(join(__dirname, '../../../../../tailwind.config.js'));
  const built = await postcss([tailwindcss({ ...tailwindConfig, content: [{ raw: select, extension: 'jsx' }] })])
    .process('@tailwind utilities;', { from: undefined });
  utilities = built.css;
});

/* The declarations of the rule that starts a line with exactly `<selector> {`, by property. */
function declarations(selector: string): Map<string, string> {
  const rule = startBoxCss.match(new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`));
  expect(rule, `${selector} not found`).not.toBeNull();
  return new Map(rule![1].split(';').map(part => part.split(':').map(piece => piece.trim()))
    .filter(pair => pair.length === 2 && pair[0]).map(([property, value]) => [property, value] as [string, string]));
}

beforeEach(() => {
  for (const [file, text] of [...STYLES.map(file => [file, readFileSync(join(__dirname, file), 'utf8')]), ['tailwind', utilities]]) {
    const style = document.createElement('style');
    style.dataset.file = file;
    style.textContent = text;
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

const MANUAL_NOTE = 'Needs you at every ask.';
const AUTO_NOTE = 'Claude Code’s auto mode decides the asks it can. Writes to Linear and GitHub, and pushes, still need you.';
const FOOT = 'Your pick stays for this project, unless Settings starts new work items in Auto.';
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
    expect(style.height).toBe('28px');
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

  it('draws the 420px menu from the pill\'s left edge, with each note in 12px on a 1.45 line in #8A97AE, wrapped, and the check over the row by the name', async () => {
    const menu = await openMenu('auto');
    let popup: HTMLElement | null = screen.getByRole('listbox');
    while (popup && popup.style.minWidth !== '420px') popup = popup.parentElement;
    expect(popup).not.toBeNull();
    /* Base UI centers a menu on its trigger unless told otherwise. */
    expect(screen.getByRole('listbox').closest('[data-align]')).toHaveAttribute('data-align', 'start');
    const note = getComputedStyle(menu.getByText(AUTO_NOTE));
    expect(note.fontSize).toBe('12px');
    expect(note.lineHeight).toBe('1.45');
    expect(note.color).toBe('#8A97AE');
    expect(note.whiteSpace).toBe('normal');
    expect(note.getPropertyValue('contain')).toBe('inline-size');
    const option = menu.getByRole('option', { name: new RegExp('^Auto') });
    expect(getComputedStyle(option).alignItems).toBe('flex-start');
    /* The check sits over the row, 10px from its top and right edges as the board's sits by the name, so the note
       below it runs the option's full width and wraps where the board's does. */
    const check = getComputedStyle(option.lastElementChild!);
    expect(getComputedStyle(option).position).toBe('relative');
    expect([check.position, check.top, check.right]).toEqual(['absolute', '10px', '10px']);
    expect(getComputedStyle(option).fontSize).toBe('13.5px');
    expect(getComputedStyle(option).borderRadius).toBe('8px');
    /* The board's menu stacks its parts 2px apart: Auto stands 2px under Manual, which takes no margin. */
    expect(getComputedStyle(option).marginTop).toBe('2px');
    expect(getComputedStyle(menu.getByRole('option', { name: new RegExp('^Manual') })).marginTop).not.toBe('2px');
    expect(getComputedStyle(screen.getByText('Mode for this work item', { ignore: 'button *' })).fontSize).toBe('11.5px');
    /* The box over the popup's own Tailwind surface, line, corners and shadow, which load after start-box.css. */
    const box = getComputedStyle(popup!);
    expect(box.borderRadius).toBe('12px');
    expect(box.backgroundColor).toBe('#131D31');
    expect(box.borderColor).toBe('#2A3957');
    expect(box.boxShadow).toBe('0 12px 32px rgba(0, 0, 0, 0.5)');
  });

  it('shows the row under the keyboard on the raised box, and the picked row under it in a brighter fill', async () => {
    const menu = await openMenu('auto');
    const manual = menu.getByRole('option', { name: new RegExp('^Manual') });
    await userEvent.keyboard('{ArrowUp}');
    expect(manual).toHaveAttribute('data-highlighted');
    /* The next surface up, which reads on the box's #131D31, where the plain Select's highlight paints the box's own surface. */
    expect(getComputedStyle(manual).backgroundColor).toBe('#1A2640');
    /* The picked row keeps the board's faint fill, and takes it over the next surface up while it is highlighted. */
    expect(declarations('[role="option"][data-selected]:has(.factory-start__mode-note)').get('background'))
      .toBe('color-mix(in srgb, var(--ink) 7%, transparent)');
    expect(declarations('[role="option"][data-selected][data-highlighted]:has(.factory-start__mode-note)').get('background'))
      .toBe('color-mix(in srgb, var(--ink) 7%, var(--surface-3))');
  });

  it("takes the board's open state while its menu is open: the --line-2 border, the faint ink fill, and its text and chevron in ink", async () => {
    render(<div className="factory-start__context"><ModePill mode="auto" onChange={vi.fn()} /></div>);
    const chevron = () => getComputedStyle(pill().querySelector('svg')!);
    expect(getComputedStyle(pill()).color).toBe('#C7D2E5');
    expect(chevron().color).toBe('#8A97AE');
    await userEvent.click(pill());
    await screen.findByRole('listbox');
    expect(pill()).toHaveAttribute('data-popup-open');
    const style = getComputedStyle(pill());
    expect(style.color).toBe('#F2F6FF');
    expect(style.borderColor).toBe('#2A3957');
    expect(chevron().color).toBe('#F2F6FF');
    /* The fill is --ghost-hover, a color-mix() happy-dom can't compute. The open rule outranks the pill's own transparent fill. */
    const open = declarations(':is(.factory-start__context, .factory-start__foot) [role="combobox"][data-popup-open]');
    expect(open.get('background')).toBe('var(--ghost-hover)');
    expect(declarations(':is(.factory-start__picks, .factory-ask-details__actions, .factory-ask__plan-picks, .factory-ask__next-picks-popup) [role="combobox"]').get('background'))
      .toBe('transparent');
  });

  it('ends with the foot line under a rule 4px below the options, in 11.5px #8A97AE, outside them', async () => {
    await openMenu('manual');
    const foot = screen.getByText(FOOT);
    expect(foot).toBeVisible();
    expect(screen.getByRole('listbox')).not.toContainElement(foot);
    expect(screen.getByRole('listbox', { name: 'Mode for this work item' })).toHaveAccessibleDescription(FOOT);
    const style = getComputedStyle(foot);
    expect(style.fontSize).toBe('11.5px');
    expect(style.color).toBe('#8A97AE');
    expect(style.borderTop).toBe('1px solid #1E2A44');
    expect(style.padding).toBe('7px 10px 6px');
    expect(style.lineHeight).toBe('1.5');
    // The board's menu stacks its parts 2px apart and gives the foot 2px more.
    expect(style.margin).toBe('4px 6px 0px');
  });
});
