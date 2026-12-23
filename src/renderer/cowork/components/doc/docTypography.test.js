// The editor's column and block typography, as the shared page (cowork-server's
// PAGE_CSS) copies them. The pinned fixture is the contract between the two.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const RULES_BYTES = readFileSync(resolve(__dirname, '../../__fixtures__/docs-typography/rules.json'));
const shared = JSON.parse(RULES_BYTES);
// The same digest is pinned in cowork-server's tests/test_docs_page_typography.py.
const RULES_SHA256 = '621c3295182af196d7977c5c911ccc3e2fc9fc2fa51f7dfb49d5f3adb42be10d';

const read = (name) => readFileSync(resolve(__dirname, name), 'utf8');
const GLOBALS = readFileSync(resolve(__dirname, '../../styles/globals.css'), 'utf8');
const SIDES = ['top', 'right', 'bottom', 'left'];

function splitTopLevel(text, sep) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '(') depth += 1;
    else if (text[i] === ')') depth -= 1;
    else if (text[i] === sep && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts.map((p) => p.trim()).filter(Boolean);
}

const selector = (text) => text.trim().replace(/\s+/g, ' ').replace(/\s*([>+,])\s*/g, '$1');

/** Each selector's declarations in source order; a rule in @media is keyed `@media (...) sel`. */
function parse(css, prefix = '', rules = new Map()) {
  const src = css.replace(/\/\*[\s\S]*?\*\//g, '');
  let i = 0;
  for (let brace = src.indexOf('{', i); brace !== -1; brace = src.indexOf('{', i)) {
    const head = src.slice(i, brace).trim();
    let depth = 1;
    let j = brace + 1;
    for (; depth; j += 1) depth += src[j] === '{' ? 1 : src[j] === '}' ? -1 : 0;
    const body = src.slice(brace + 1, j - 1);
    if (head.startsWith('@media')) parse(body, `@media ${head.slice(6).replace(/\s+/g, '')} `, rules);
    else if (!head.startsWith('@')) {
      const decls = splitTopLevel(body, ';').map((d) => {
        const at = d.indexOf(':');
        return [d.slice(0, at).trim().toLowerCase(), d.slice(at + 1).trim()];
      });
      for (const sel of splitTopLevel(head, ',')) {
        const key = prefix + selector(sel);
        rules.set(key, [...(rules.get(key) || []), ...decls]);
      }
    }
    i = j;
  }
  return rules;
}

const EDITOR = parse(read('doc.css') + read('docPane.css'));

function side(shorthand, which) {
  const p = shorthand.split(/\s+/);
  if (p.length === 1) p.push(p[0]);
  if (p.length === 2) p.push(p[0]);
  if (p.length === 3) p.push(p[1]);
  return p[SIDES.indexOf(which)];
}

function token(name) {
  const m = new RegExp(`(?:^|[\\s;{])${name}\\s*:\\s*([^;]+);`, 'm').exec(GLOBALS);
  return m && m[1].trim();
}

/** The last value `prop` gets across `selectors` (then `.doc-root`, then the app's tokens). */
function value(selectors, prop) {
  let found = null;
  for (const sel of selectors) {
    for (const [name, v] of EDITOR.get(sel) || []) {
      const which = prop.split('-').at(-1);
      if (name === prop) found = v;
      else if ((name === 'padding' || name === 'margin') && prop.startsWith(`${name}-`) && SIDES.includes(which)) {
        found = side(v, which);
      }
    }
  }
  if (found === null && selectors[0] !== '.doc-root') found = prop.startsWith('--') ? value(['.doc-root'], prop) : null;
  if (found === null && prop.startsWith('--')) found = token(prop);
  return found && found.replace(/var\((--[\w-]+)\)/g, (m, name) => value(selectors, name) ?? m);
}

const norm = (v) => v.trim().toLowerCase().replace(/\s*,\s*/g, ',').replace(/(?<![\d.])0\.(\d)/g, '.$1');
const px = (v) => Number.parseFloat(v);

describe('doc typography shared with the page', () => {
  it('runs the pinned copy of the shared rules', () => {
    // A change to the rules stops here until its digest is pinned: the reminder to copy the
    // file to cowork-server and pin the same digest there. Neither suite reads the other's copy.
    expect(createHash('sha256').update(RULES_BYTES).digest('hex')).toBe(RULES_SHA256);
  });

  it.each(shared.rules.map((r) => [r.editor.join(' + '), r]))('%s', (_, rule) => {
    for (const [prop, want] of Object.entries(rule.css)) {
      expect([prop, norm(value(rule.editor, prop) ?? '')]).toEqual([prop, norm(want)]);
    }
  });

  it('narrows the gutter below the same pane width', () => {
    expect(/const NARROW = (\d+);/.exec(read('DocPane.jsx'))[1]).toBe(String(shared.narrow_below_px));
  });

  it('starts list text where the page does', () => {
    const { indent_step: indent, mark_min_width: mark, mark_gap: gap, task_box: box } = shared.list;
    expect(value(['.doc-li__mark'], 'min-width')).toBe(mark);
    expect(value(['.doc-li'], 'gap')).toBe(gap);
    expect(value(['.doc-check'], 'width')).toBe(box);
    expect(/paddingLeft: \(b\.indent \|\| 0\) \* (\d+)/.exec(read('TextBlock.jsx'))[1]).toBe(String(px(indent)));
  });
});

const CODE = JSON.parse(readFileSync(resolve(__dirname, '../../__fixtures__/docs-code-highlight/contract.json')));
// Only the hljs theme: the rest of globals.css holds at-rules and strings this parser doesn't read.
const THEME = parse(GLOBALS.slice(
  GLOBALS.indexOf('/* Scoped highlight.js theme'),
  GLOBALS.indexOf('/* ─── iOS auto-zoom suppression'),
));
const flat = (v) => v.replace(/\s+/g, '');

describe('code colours', () => {
  const SCOPE = ':is(.anton-code-block,.doc-code) .hljs-';
  const LIGHT = 'body[data-theme="light"] ';

  it.each(['dark', 'light'])('give a doc\'s code the %s palette the page uses', (theme) => {
    for (const [cls, value] of Object.entries(CODE.colors[theme])) {
      const prop = cls.endsWith('-bg') ? 'background' : 'color';
      const sel = SCOPE + cls.replace(/-bg$/, '');
      // The light theme overrides only some classes; the rest keep the dark rule.
      const decls = (theme === 'light' && THEME.get(LIGHT + sel)?.some(([p]) => p === prop))
        ? THEME.get(LIGHT + sel) : THEME.get(sel);
      expect(decls, sel).toBeDefined();
      expect(decls.filter(([p]) => p === prop).map(([, v]) => flat(v)).pop(), sel).toBe(flat(value));
    }
  });

  // From least to most specific: the base rule, the light app's, the doc scheme's.
  const DOC = (scheme) => `body .doc-themed[data-scheme="${scheme}"] .doc-code .hljs-`;
  it.each([['light', 'light'], ['light', 'dark'], ['dark', 'light'], ['dark', 'dark']])(
    'give a %s app\'s doc in the %s scheme that scheme\'s code colours', (app, scheme) => {
      for (const [cls, want] of Object.entries(CODE.colors[scheme])) {
        const prop = cls.endsWith('-bg') ? 'background' : 'color';
        const name = cls.replace(/-bg$/, '');
        const layers = [SCOPE + name, ...(app === 'light' ? [LIGHT + SCOPE + name] : []), DOC(scheme) + name];
        const got = layers.flatMap((sel) => (THEME.get(sel) || []).filter(([p]) => p === prop)).map(([, v]) => flat(v)).pop();
        expect(got, `${app} app, ${scheme} doc, ${cls}`).toBe(flat(want));
      }
    },
  );

  it('lay the highlight layer out as the code box, character for character', () => {
    const box = Object.fromEntries(EDITOR.get('.doc-code__text'));
    const layer = Object.fromEntries(EDITOR.get('.doc-code__hl'));
    for (const prop of ['padding', 'font-family', 'font-size', 'line-height', 'white-space', 'tab-size']) {
      expect(layer[prop], prop).toBe(box[prop]);
    }
  });
});

describe('a themed doc\'s scheme palette (globals.css)', () => {
  const TOKENS = parse(GLOBALS.slice(
    GLOBALS.indexOf('/* ─── Light mode (default)'),
    GLOBALS.indexOf('/* Emphasis in dark mode'),
  ));
  const names = (sel) => (TOKENS.get(sel) || []).map(([p]) => p);
  const NOT_COLOUR = /^--(?:r(?:-\w+)?|sh-\w+|ring|glow|shadow-sm|surface-glass-blur)$/;

  it.each([['light'], ['dark']])('gives a %s doc every token of the app\'s block of that scheme', (scheme) => {
    expect(names(`.doc-themed[data-scheme="${scheme}"]`)).toEqual(names(`body[data-theme="${scheme}"]`));
  });

  it('keeps the app\'s radii and shadows on a themed doc', () => {
    const kept = new Map(TOKENS.get('.doc-themed[data-scheme]'));
    const appOnly = [...new Set([...names('body[data-theme="light"]'), ...names('body[data-theme="dark"]')])]
      .filter((p) => NOT_COLOUR.test(p));
    expect([...kept.keys()].sort()).toEqual(appOnly.sort());
    for (const p of appOnly) expect([p, kept.get(p)]).toEqual([p, 'inherit']);
  });
});

describe('a themed doc\'s own colour roles (doc.css)', () => {
  const roles = (sel) => (EDITOR.get(sel) || []).filter(([p]) => p.startsWith('--')).map(([p]) => p);
  const LAYOUT = ['--doc-page-max', '--doc-gutter', '--doc-body', '--doc-small', '--doc-inset', '--doc-line'];

  it('are declared again on the themed page', () => {
    expect(roles('.doc-themed')).toEqual(roles('.doc-root').filter((p) => !LAYOUT.includes(p)));
  });

  it.each([['.doc-themed[data-scheme="dark"]'], ['body[data-theme="dark"] .doc-themed:not([data-scheme="light"])']])(
    'are stepped again for %s', (sel) => {
      expect(roles(sel)).toEqual(roles('body[data-theme="dark"] .doc-root'));
    },
  );
});

describe('tabs on top (doc.css)', () => {
  it('start at the text\'s left edge: the strip has the page\'s width, centring and gutter', () => {
    const strip = ['.doc-body[data-tabs-side="top"] .doc-tabstrip'];
    expect(value(strip, 'max-width')).toBe(value(['.doc-page'], 'max-width'));
    expect(value(strip, 'margin')).toBe(value(['.doc-page'], 'margin'));
    expect(value(strip, 'padding-inline')).toBe(value(['.doc-page'], 'padding-left'));
    expect(value(['.doc-root--narrow .doc-tabstrip'], '--doc-gutter')).toBe(value(['.doc-root--narrow .doc-page'], '--doc-gutter'));
  });
});

describe('the strip\'s tab options (doc.css)', () => {
  it('keep their room in the tab, and show once it is hovered or focused or their menu is open', () => {
    expect(value(['.doc-tab__more'], 'opacity')).toBe('0');
    expect(value(['.doc-tabstrip__item .doc-tab__more'], 'position')).toBe('absolute');
    expect(value(['.doc-tabstrip__item .doc-tab__more'], 'pointer-events')).toBe('none');
    expect(value(['.doc-tabstrip__item:is(:hover,:focus-within,[data-menu-open]) .doc-tab__more'], 'opacity')).toBe('1');
  });
});
