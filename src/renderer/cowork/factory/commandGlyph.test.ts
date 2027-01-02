import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/* A key hint names the platform's own key: ⌘ on a Mac, Ctrl elsewhere. The
   code gets it from shortcutLabel.ts, so no text it draws holds ⌘ itself. */

const COWORK = join(process.cwd(), 'src', 'renderer', 'cowork');
/* The keys sheet draws its own key caps, and the terminal's find keys pick
   between ⌘ and Ctrl+Shift themselves, since Ctrl alone belongs to the shell.
   MoreMenu.tsx, the computer settings and the two label files hold the
   choice itself, and a file review's hint names both keys. */
const OWN_GLYPHS = [
  join('factory', 'keys', 'FactoryKeysSheet.tsx'), join('terminal', 'terminalFind.ts'), join('components', 'ui', 'MoreMenu.tsx'),
  join('lib', 'shortcut.ts'), join('lib', 'shortcutLabel.ts'), join('code', 'FileReviewControls.tsx'),
  join('views', 'settings', 'ComputerSettingsSection.jsx'),
];

const sources = readdirSync(COWORK, { recursive: true, encoding: 'utf8' })
  .filter(file => /\.(js|jsx|ts|tsx)$/.test(file) && !/\.test\./.test(file) && !OWN_GLYPHS.includes(file));

/* The strings, templates and JSX text that hold ⌘, read from the syntax tree,
   so a comment can still name a key. */
function commandGlyphs(source: string): string[] {
  /* Most files name no such key, as itself or as an escape, and parsing them all is slow. */
  if (!/⌘|2318/.test(source)) return [];
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if ((ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node) || ts.isJsxText(node))
      && node.text.includes('⌘')) found.push(node.text.trim());
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile('source.tsx', source, ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX));
  return found;
}

describe('key hints in Cowork and Factory', () => {
  it('has sources to check', () => expect(sources.length).toBeGreaterThan(300));

  it('hard-code no Command glyph outside the keys sheet', () => {
    const found = sources.flatMap(file => commandGlyphs(readFileSync(join(COWORK, file), 'utf8')).map(text => file + ': ' + text));
    expect(found).toEqual([]);
  });

  it('reads the glyph in JSX, strings and templates, and not in a comment', () => {
    expect(commandGlyphs('<kbd>⌘↵</kbd>')).toEqual(['⌘↵']);
    expect(commandGlyphs("const hint = '⌘J'; const other = `${key}⌘${key}`;")).toEqual(['⌘J', '⌘']);
    expect(commandGlyphs(String.raw`const hint = '\u2318J';`)).toEqual(['⌘J']);
    expect(commandGlyphs('// ⌘↵ starts\n/* ⌘K */ const key = 1;')).toEqual([]);
  });
});
