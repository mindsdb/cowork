import { host } from '../../platform/host';

/* The height of the strip that drags a page with no title row of its own. */
const BARE_ROW = 48;

/** Tells desktop main the title row on screen now, so the window buttons that
    Linux draws over the page take its theme and sit on its center line. Call it
    after the theme, the row or the page's zoom changes. */
export function reportTitleRow(): void {
  if (!host.hasWindowButtonOverlay()) return;
  host.reportTitleRow({
    theme: document.body.dataset.theme === 'light' ? 'light' : 'dark',
    height: document.querySelector<HTMLElement>('.app-titlebar, .mshell__top')?.offsetHeight || BARE_ROW,
  });
}
