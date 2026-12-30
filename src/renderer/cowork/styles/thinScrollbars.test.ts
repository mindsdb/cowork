/* Off a Mac every scroll area draws the thin bar of .scroll-clean, through one
   mark main.tsx puts on the page. The computed style shows which rule wins.
   happy-dom draws no scrollbar, so the ::-webkit-scrollbar rules and the mark
   are read from the source. */
// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const read = (path: string) => readFileSync(resolve(process.cwd(), 'src/renderer', path), 'utf8');
const globals = read('cowork/styles/globals.css');
const terminal = read('cowork/terminal/user-terminal.css');

const scrollbarWidth = (selector: string) =>
  getComputedStyle(document.querySelector(selector)!).getPropertyValue('scrollbar-width');

describe('the thin scrollbar off a Mac', () => {
  beforeEach(() => {
    /* The desktop app's order: globals.css, then styles.css. */
    for (const css of [globals, terminal, read('styles.css')]) {
      const style = document.createElement('style');
      style.textContent = css.replace(/^@(import|source|plugin)[^;]*;/gm, '');
      document.head.append(style);
    }
    document.body.innerHTML = '<div id="area"></div><div id="clean" class="scroll-clean"></div><div class="user-terminal__tabs"></div>';
  });
  afterEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    delete document.documentElement.dataset.thinScrollbars;
  });

  it('hands every area to the ::-webkit-scrollbar rules, and only on a marked page', () => {
    expect([scrollbarWidth('#area'), scrollbarWidth('#clean')]).toEqual(['thin', 'thin']);
    document.documentElement.dataset.thinScrollbars = '';
    expect([scrollbarWidth('#area'), scrollbarWidth('#clean')]).toEqual(['auto', 'auto']);
  });

  it('keeps the bar hidden where an area hides it', () => {
    document.documentElement.dataset.thinScrollbars = '';
    expect(scrollbarWidth('.user-terminal__tabs')).toBe('none');
  });

  it.each(['', '-thumb', '-thumb:hover', '-track', '-corner'])('shares the ::-webkit-scrollbar%s rule of .scroll-clean', (part) => {
    expect(globals).toContain(`.scroll-clean::-webkit-scrollbar${part},\n:where(html[data-thin-scrollbars]) body *::-webkit-scrollbar${part} {`);
  });

  it('marks the page off a Mac before React mounts', () => {
    const main = read('main.tsx');
    const mark = main.indexOf("if (!isMac()) document.documentElement.dataset.thinScrollbars = '';");
    expect(mark).toBeGreaterThan(0);
    expect(mark).toBeLessThan(main.indexOf('createRoot('));
  });
});
