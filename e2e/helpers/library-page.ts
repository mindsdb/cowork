import type { Locator, Page } from '@playwright/test';

/* What the browser tests of the Library page's editor share. */

export const editorBox = (page: Page) => page.getByRole('textbox', { name: 'Markdown', exact: true });
export const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

export async function box(locator: Locator) {
  const found = await locator.boundingBox();
  if (!found) throw new Error('The element has no layout box');
  return found;
}

/* Waits until the page has rendered a frame, with all that the frame's own
   callbacks changed. */
export const nextFrames = (page: Page) =>
  page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
