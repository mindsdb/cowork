import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { ESLint } from 'eslint';
import { SHARED_PART_EXCEPTIONS } from '../eslint.config.mjs';
import { checkCopies, checkFilesExist, EXCEPTIONS, findCopies } from './check-shared-parts.mjs';

const ROOT = resolve(import.meta.dirname, '..');
const COWORK = 'src/renderer/cowork';
const eslint = new ESLint({ cwd: ROOT });

/* The shared-parts messages ESLint gives for sample text at a renderer path. */
async function lint(file, code) {
  const [result] = await eslint.lintText(code, { filePath: join(ROOT, COWORK, file) });
  assert.deepEqual(result.messages.filter((message) => message.fatal), []);
  return result.messages.filter((message) => message.ruleId === 'shared-parts/one-copy').map((message) => message.message);
}

const failing = [
  ['a tabs import', 'factory/New.tsx', "import { Tabs } from '@base-ui/react/tabs';", /@base-ui\/react\/tabs .*Use Tabs from components\/ui/],
  ['a button import', 'factory/New.tsx', "import { Button } from '@base-ui/react/button';", /@base-ui\/react\/button .*Use Button from components\/ui/],
  ['a menu import', 'factory/New.tsx', "import { Menu } from '@base-ui/react/menu';", /@base-ui\/react\/menu .*Use Menu from components\/ui/],
  ['the whole library', 'views/New.jsx', "import { Tabs } from '@base-ui/react';", /@base-ui\/react draws/],
  ['a re-export', 'factory/new.ts', "export { Tabs } from '@base-ui/react/tabs';", /@base-ui\/react\/tabs/],
  ['a dynamic import', 'factory/new.ts', "export const load = () => import('@base-ui/react/tabs');", /@base-ui\/react\/tabs/],
  ['a tablist', 'views/New.jsx', 'export const a = <div role="tablist" />;', /role="tablist" .*Use Tabs/],
  ['a menu role', 'factory/New.tsx', "export const a = <div role={'menu'} />;", /role="menu" .*Use Menu/],
  ['a static xterm import', 'factory/new.ts', "import { Terminal } from '@xterm/xterm';\nexport const a = new Terminal();", /@xterm\/xterm .*TerminalView/],
  ['a dynamic xterm import', 'factory/new.ts', "export const load = () => import('@xterm/xterm');", /@xterm\/xterm .*SHARED_PART_EXCEPTIONS/],
  ["a file of xterm's", 'factory/new.ts', "import { Terminal } from '@xterm/xterm/lib/xterm.js';\nexport const a = new Terminal();", /@xterm\/xterm\/lib\/xterm\.js .*TerminalView/],
  ['xterm inside components/ui', 'components/ui/New.tsx', "export const load = () => import('@xterm/xterm');", /@xterm\/xterm/],
  ['a menu role inside terminal', 'terminal/New.tsx', 'export const a = <div role="menu" />;', /role="menu"/],
];
for (const [name, file, code, message] of failing) {
  test(`ESLint refuses ${name}`, async () => {
    const messages = await lint(file, code);
    assert.equal(messages.length, 1);
    assert.match(messages[0], message);
  });
}

const passing = [
  ['a type-only xterm import', 'factory/new.ts', "import type { Terminal } from '@xterm/xterm';\nexport type A = Terminal;"],
  ['an inline type-only xterm import', 'factory/new.ts', "import { type Terminal } from '@xterm/xterm';\nexport type A = Terminal;"],
  ['an xterm type in an annotation', 'factory/new.ts', "export let a: import('@xterm/xterm').Terminal | null = null;"],
  ["xterm's stylesheet", 'factory/new.ts', "import '@xterm/xterm/css/xterm.css';"],
  ['a role in a comment or a selector', 'factory/New.tsx', "// role=\"menu\" and role=\"tablist\"\nexport const a = document.querySelector('[role=\"menu\"], [role=\"tablist\"]');"],
  ['another role', 'factory/New.tsx', 'export const a = <div role="group" />;'],
  ['Base UI inside components/ui', 'components/ui/New.tsx', "import { Tabs } from '@base-ui/react/tabs';\nexport const a = <Tabs.Root role=\"tablist\" />;"],
  ['xterm inside terminal', 'terminal/new.ts', "export const load = () => import('@xterm/xterm');"],
  ['a test file', 'factory/New.test.tsx', "import { Tabs } from '@base-ui/react/tabs';\nexport const a = <Tabs.Root />;"],
];
for (const [name, file, code] of passing) {
  test(`ESLint passes ${name}`, async () => assert.deepEqual(await lint(file, code), []));
}

test('an exception covers only the copy it names', async () => {
  const file = 'components/NoticeBell.jsx';
  const popover = "import { Popover } from '@base-ui/react/popover';\n";
  assert.deepEqual(await lint(file, popover), []);
  for (const other of ["import { Tabs } from '@base-ui/react/tabs';", "import { Menu } from '@base-ui/react/menu';", 'export const a = <div role="menu" />;']) {
    assert.equal((await lint(file, popover + other)).length, 1, other);
  }
});

test('ESLint refuses an exception whose file no longer has the copy', async () => {
  const messages = await lint('components/NoticeBell.jsx', 'export const a = 1;');
  assert.equal(messages.length, 1);
  assert.match(messages[0], /no longer has @base-ui\/react\/popover.*SHARED_PART_EXCEPTIONS/);
});

test('an exception for a deleted file fails', () => {
  const [{ copy, files }] = SHARED_PART_EXCEPTIONS;
  assert.deepEqual(checkFilesExist([{ copy, files }], () => true), []);
  const problems = checkFilesExist([{ copy, files }], (file) => file !== files[0]);
  assert.equal(problems.length, 1);
  assert.ok(problems[0].startsWith(`${files[0]}: no longer exists`));
});

test('tabs have no import exception', () => {
  assert.equal(SHARED_PART_EXCEPTIONS.some(({ copy }) => copy === '@base-ui/react/tabs'), false);
});

const names = (css) => findCopies('a.css', css).map(({ name }) => name);

test('the CSS check finds a box on each part, however the rule is written', () => {
  for (const part of ['pill', 'chip', 'badge', 'tag']) {
    const copies = findCopies('a.css', `\n.x-${part} { border-radius: 6px; }`);
    assert.deepEqual(copies, [{ file: 'a.css', line: 2, name: `x-${part}`, part }]);
    assert.match(checkCopies(copies, [])[0], new RegExp(`^a\\.css:2: \\.x-${part} .*components/ui.*EXCEPTIONS`));
  }
  for (const declaration of ['border: 0', 'border-color: red', 'background: none', 'background-color: red', 'height: 1px', 'min-height: 1px', 'block-size: 1px', 'padding-left: 1px', 'font-size: 1px', 'font: inherit']) {
    assert.deepEqual(names(`.x__chip { ${declaration}; }`), ['x__chip'], declaration);
  }
  for (const selector of ['.row > .chip', '.row>.chip:hover', 'span.chip.is-on', '.chip--warn', ':is(.chip, .row)', '.chip:not(:has(.x))', '.chip[title="a b"]', '.row, .chip']) {
    assert.deepEqual(names(`${selector} { height: 1px; }`), ['chip'], selector);
  }
  assert.deepEqual(names('.chip { @media (width < 1px) { height: 1px; } }'), ['chip']);
  assert.deepEqual(names('.row { &.x-tag { height: 1px; } }'), ['x-tag']);
  assert.deepEqual(names('.x-tag { &:hover { height: 1px; } }'), ['x-tag']);
});

test('the CSS check passes what is no box on a part', () => {
  for (const css of [
    '.x-chip { color: red; display: flex; gap: 4px; }',
    '.x-chip svg { height: 12px; }',
    '.x-chip .label { padding: 0; }',
    '.x-chip::before { height: 6px; }',
    '.x-chip:before { height: 6px; }',
    '.x-chip { &:after { height: 6px; } }',
    '.row:has(.x-chip) { padding: 0; }',
    '.row:not(.x-chip) { padding: 0; }',
    '.x-chip-icon, .x-chips, .chipper, .xChip { height: 12px; }',
    '/* .x-chip { height: 1px; } */',
  ]) assert.deepEqual(names(css), [], css);
});

test('a CSS exception covers its class in its files, and fails once the box is gone', () => {
  const copies = findCopies('a.css', '.x-chip { height: 1px; }');
  const exception = { name: 'x-chip', files: ['a.css'], reason: 'A sample.' };
  assert.deepEqual(checkCopies(copies, [exception]), []);
  assert.equal(checkCopies(findCopies('b.css', '.x-chip { height: 1px; }').concat(copies), [exception]).length, 1);
  assert.equal(checkCopies(copies.concat(findCopies('a.css', '.y-chip { height: 1px; }')), [exception]).length, 1);
  const stale = checkCopies(findCopies('a.css', '.x-chip { color: red; }'), [exception]);
  assert.equal(stale.length, 1);
  assert.match(stale[0], /^a\.css: no longer gives \.x-chip its own look/);
});

const FACTORY_CSS = `${COWORK}/factory/new.css`;
const CODE_CSS = `${COWORK}/code/new.css`;
const GLOBALS = `${COWORK}/styles/globals.css`;
const namesIn = (file, css) => findCopies(file, css).map(({ name }) => name);

test('the CSS check finds a text link drawn again, in any stylesheet', () => {
  for (const declaration of ['color: red', 'background: none', 'font: inherit', 'font-size: 12px', 'font-weight: 600', 'text-decoration: underline', 'text-decoration-color: red']) {
    assert.deepEqual(names(`.x__link { ${declaration}; }`), ['x__link'], declaration);
  }
  const copies = findCopies('a.css', '.row > .x-skill-link:hover { color: red; }');
  assert.match(checkCopies(copies, [])[0], /^a\.css:1: \.x-skill-link .*Button with variant="link" from components\/ui.*EXCEPTIONS/);
});

test("the CSS check finds a button drawn again in Factory's and Code's stylesheets", () => {
  for (const file of [FACTORY_CSS, CODE_CSS]) {
    assert.deepEqual(namesIn(file, '.x-button { height: 28px; } .x__btn { border-radius: 7px; } .x__action { color: red; }'), ['x-button', 'x__btn', 'x__action'], file);
  }
  assert.deepEqual(names('.x-button { height: 28px; } .x__btn { color: red; } .x__action { color: red; }'), []);
});

test("the CSS check finds a rule that changes a Button's look, and names its whole selector", () => {
  for (const declaration of ['color: red', 'background: none', 'border-color: red', 'border-radius: 7px', 'box-shadow: none', 'font-size: 12px', 'font-weight: 600', 'text-decoration: underline', 'height: 30px', 'min-height: 30px', 'padding-inline: 9px', 'opacity: .3', 'filter: none', 'outline: 0', 'outline-color: red', 'letter-spacing: 1px', 'text-transform: uppercase', 'text-shadow: none', 'text-underline-offset: 9px']) {
    assert.deepEqual(names(`.card .btn { ${declaration}; }`), ['.card .btn'], declaration);
    assert.deepEqual(names(`.card .btn-link { ${declaration}; }`), ['.card .btn-link'], declaration);
  }
  assert.deepEqual(names('.card\n  .btn.sm:hover, .row .btn { color: red; }'), ['.card .btn.sm:hover', '.row .btn']);
  assert.deepEqual(namesIn(FACTORY_CSS, '.btn.sm.x__button { height: 30px; }'), ['.btn.sm.x__button']);
  assert.deepEqual(names('.card { & .btn { color: red; } }'), ['& .btn']);
  assert.match(checkCopies(findCopies('a.css', '.card .btn { color: red; }'), [])[0], /^a\.css:1: "\.card \.btn" changes the look of a Button/);
});

test("the CSS check passes a Button's layout, what is inside it, and the buttons that draw no copy", () => {
  for (const css of [
    '.card .btn { margin-left: auto; flex: none; width: 100%; max-width: 100%; justify-content: flex-start; align-self: end; gap: 4px; white-space: normal; overflow: hidden; text-overflow: ellipsis; text-align: start; }',
    '.x__link { min-width: 0; margin-top: 4px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
    '.card .btn kbd { font-size: 11px; color: red; }',
    '.card button:not(.btn) { color: red; }',
    '.row:has(> .btn) { padding: 0; }',
    '.x-links { color: red; }',
  ]) assert.deepEqual(namesIn(FACTORY_CSS, css), [], css);
  assert.deepEqual(namesIn(GLOBALS, '.btn { color: red; } .btn-link { color: red; }'), []);
});

test("the CSS check finds a composer's frame drawn again, in any stylesheet", () => {
  for (const declaration of ['border: 1px solid red', 'border-color: red', 'border-width: 2px', 'border-radius: 16px', 'border-top-left-radius: 0', 'box-shadow: none']) {
    assert.deepEqual(names(`.x-composer { ${declaration}; }`), ['x-composer'], declaration);
  }
  assert.deepEqual(names('.page .x__composer.is-dragging-files { border-color: red; } .y-composer--wide { border-radius: 4px; }'), ['x__composer', 'y-composer']);
  assert.match(checkCopies(findCopies('a.css', '.x-composer { border-radius: 16px; }'), [])[0], /^a\.css:1: \.x-composer .*Use ComposerFrame from components\/chat\. .*EXCEPTIONS/);
});

test("the CSS check passes a composer's layout, its parts and a line on one side", () => {
  for (const css of [
    '.x-composer { max-width: 720px; margin: 0 auto; padding: 8px 10px; background: transparent; display: grid; gap: 8px; }',
    '.x-composer { border-top: 1px solid red; border-bottom-color: red; }',
    '.x-composer textarea { border: 0; box-shadow: none; }',
    '.x-composer__actions, .x-composer-dock, .composer-icon { border-radius: 8px; }',
  ]) assert.deepEqual(namesIn(CODE_CSS, css), [], css);
});

test("an exception for one restyle leaves the surface's other rules failing", () => {
  const exception = { name: '.card .btn', files: ['a.css'], reason: 'A sample.' };
  const copies = findCopies('a.css', '.card .btn { height: 30px; } .card .btn.primary { color: red; }');
  assert.deepEqual(checkCopies(copies, [exception]).map((problem) => problem.match(/"(.+?)"/)[1]), ['.card .btn.primary']);
  assert.match(checkCopies([], [exception])[0], /^a\.css: no longer gives "\.card \.btn" its own look/);
});

test('every CSS exception is named once and says why', () => {
  const keys = EXCEPTIONS.flatMap(({ name, files }) => files.map((file) => `${file} ${name}`));
  assert.equal(new Set(keys).size, keys.length);
  for (const { name, reason } of EXCEPTIONS) assert.ok(reason, name);
});
