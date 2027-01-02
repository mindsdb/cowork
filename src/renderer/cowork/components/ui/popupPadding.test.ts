import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { popupPadding } from './popupPadding';

afterEach(() => { vi.unstubAllGlobals(); });
const overlay = (visible: boolean) => vi.stubGlobal('navigator', { windowControlsOverlay: { visible, getTitlebarAreaRect: () => ({ height: 64 }) } });

describe('popupPadding', () => {
  it('leaves the padding alone where no window buttons are drawn over the page', () => {
    expect([popupPadding(), popupPadding(12), popupPadding({ top: 3 })]).toEqual([5, 12, { top: 3 }]);
    overlay(false); // full screen
    expect(popupPadding(12)).toBe(12);
  });

  it('keeps a popup below the window buttons, and its other sides where they were', () => {
    overlay(true);
    expect(popupPadding()).toEqual({ top: 69, right: 5, bottom: 5, left: 5 });
    expect(popupPadding(0)).toEqual({ top: 64, right: 0, bottom: 0, left: 0 });
    expect(popupPadding({ left: 8 })).toEqual({ top: 64, left: 8 });
  });
});

/* Every popup Base UI places, read from the syntax tree, so a new one can't
   open under the window buttons. A tooltip takes no click, and below that
   strip it would sit away from its control, so it is the one left out. */
describe('the popups in the renderer', () => {
  const RENDERER = join(process.cwd(), 'src', 'renderer');
  const popups = readdirSync(RENDERER, { recursive: true, encoding: 'utf8' })
    .filter(file => /\.(jsx|tsx)$/.test(file) && !/\.test\./.test(file) && file !== join('cowork', 'components', 'ui', 'Tooltip.tsx'))
    .flatMap(file => {
      const source = readFileSync(join(RENDERER, file), 'utf8');
      if (!source.includes('.Positioner')) return [];
      const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      const found: { at: string; padded: boolean }[] = [];
      const visit = (node: ts.Node) => {
        if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText().endsWith('.Positioner')) {
          found.push({ at: `${file}:${tree.getLineAndCharacterOfPosition(node.getStart()).line + 1}`, padded: node.attributes.getText().includes('collisionPadding={popupPadding(') });
        }
        ts.forEachChild(node, visit);
      };
      visit(tree);
      return found;
    });

  it('all keep clear of the window buttons', () => {
    expect(popups.length).toBeGreaterThan(20);
    expect(popups.filter(({ padded }) => !padded).map(({ at }) => at)).toEqual([]);
  });
});
