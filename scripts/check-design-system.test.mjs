import assert from 'node:assert/strict';
import { test } from 'node:test';

import { compare, countFile } from './check-design-system.mjs';

const counts = (file, text) => {
  const out = countFile(file, text);
  return Object.fromEntries(Object.entries(out).map(([rule, byFile]) => [rule, byFile[file]]));
};

test('counts arbitrary Tailwind values, not tokens', () => {
  assert.deepEqual(counts('a.jsx', '<div className="text-[13px] text-sm px-[7px] py-2.5 rounded-[5px] rounded-lg leading-[1.4]" />'), {
    'arbitrary-text-size': 1,
    'arbitrary-spacing': 1,
    'arbitrary-radius': 1,
    'arbitrary-leading': 1,
  });
});

test('counts several hits on one line', () => {
  assert.deepEqual(counts('a.tsx', 'cn("text-[12px]", open && "text-[11.5px]")'), { 'arbitrary-text-size': 2 });
});

test('counts inline styles without a token', () => {
  assert.deepEqual(counts('a.jsx', "style={{ fontSize: 13, padding: '6px 10px', boxShadow: '0 1px 2px #000' }}"), {
    'inline-font-size': 1,
    'inline-px': 1,
    'inline-shadow': 1,
    'hardcoded-color': 1,
  });
  assert.deepEqual(counts('a.jsx', "style={{ padding: 'var(--space-2)' }}"), {});
});

test('counts hand-rolled controls', () => {
  assert.deepEqual(counts('a.jsx', '<button><input /><textarea /><select /><div role="menu" /><div role="dialog" aria-modal /></button>'), {
    'raw-button': 1,
    'raw-input': 1,
    'raw-textarea': 1,
    'raw-select': 1,
    'handrolled-menu': 1,
    'handrolled-dialog': 1,
  });
});

test('counts raw stylesheet values, not tokens', () => {
  assert.deepEqual(counts('a.css', '.x { font-size: 13px; padding: 6px 10px; border-radius: 6px; }'), {
    'css-font-size': 1,
    'css-spacing-px': 1,
    'css-radius-px': 1,
  });
  assert.deepEqual(counts('a.css', '.x { font-size: var(--text-sm); padding: var(--space-2) 0; margin: 0; border-radius: var(--r); }'), {});
});

test('skips a line marked ds-ignore', () => {
  assert.deepEqual(counts('a.jsx', '<input type="file" /> {/* ds-ignore */}'), {});
});

test('skips lines that are only comments', () => {
  const text = ['// a transparent <textarea> sits on top', ' * the controlled <select> value', '{/* the title becomes an <input> */}', '<input />'].join('\n');
  assert.deepEqual(counts('a.jsx', text), { 'raw-input': 1 });
});

test('leaves out native pickers and selector strings', () => {
  const text = [
    '<input ref={a} type="file" hidden />',
    '<input',
    '  className="x"',
    '  type="color"',
    '/>',
    '<input type="text" />',
    "document.querySelector('[role=\"dialog\"], [role=\"menu\"]')",
  ].join('\n');
  assert.deepEqual(counts('a.jsx', text), { 'raw-input': 1 });
});

test('fails a per-file rise, including a new file', () => {
  const baseline = { 'raw-button': { 'a.jsx': 2 } };
  const { rises, canUpdate } = compare({ 'raw-button': { 'a.jsx': 2, 'b.jsx': 1 } }, baseline);
  assert.deepEqual(rises.map((r) => [r.file, r.limit, r.n]), [['b.jsx', 0, 1]]);
  assert.equal(canUpdate, false);
});

test('a rename fails the check but can be written to the baseline', () => {
  const { rises, canUpdate, net } = compare({ 'raw-button': { 'b.jsx': 2 } }, { 'raw-button': { 'a.jsx': 2 } });
  assert.equal(rises.length, 1);
  assert.equal(canUpdate, true);
  assert.equal(net, 0);
});

test('reports drops so the baseline can be lowered', () => {
  const { rises, dropped, net } = compare({ 'raw-button': { 'a.jsx': 1 } }, { 'raw-button': { 'a.jsx': 3 } });
  assert.deepEqual(rises, []);
  assert.equal(dropped, true);
  assert.equal(net, 2);
});

test('excludes visual fixtures and keeps the same markup in production', () => {
  const markup = '<button className="rounded-[9px]" />';
  assert.deepEqual(counts('src/renderer/visual-fixtures/page.jsx', markup), {});
  assert.deepEqual(counts('src/renderer/page.jsx', markup), { 'raw-button': 1, 'arbitrary-radius': 1 });
});

test('ignores multiline JSX comments and explicitly excluded static templates only', () => {
  const text = [
    '{/* explanation',
    '  <button>',
    '*/}<button />',
    'const message = /* ds-ignore: dev help */ `',
    'color: #123456;',
    '`;',
    'const other = `color: #123456;`;',
  ].join('\n');
  assert.deepEqual(counts('a.jsx', text), { 'raw-button': 1, 'hardcoded-color': 1 });
});

test('exempts resets without hiding other measurements', () => {
  assert.deepEqual(counts('a.jsx', "margin: 0, padding: '0', borderRadius: 0, boxShadow: 'none'"), {});
  assert.deepEqual(counts('a.jsx', "margin: 0, padding: '0 4px'"), { 'inline-px': 1 });
  assert.deepEqual(counts('a.jsx', 'gap: 0.5'), { 'inline-px': 1 });
  assert.deepEqual(counts('a.css', 'overflow-clip-margin: 14px;'), {});
  assert.deepEqual(counts('a.css', 'overflow-clip-margin: 14px; margin: 3px;'), { 'css-spacing-px': 1 });
});

test('distinguishes container lengths from raw inline spacing', () => {
  assert.deepEqual(counts('preview.ts', 'padding: 0.4cqw 0.8cqw; opacity: 0.5;'), {});
  assert.deepEqual(counts('preview.ts', 'gap: .5cqi; margin: 2cqmin 3cqmax;'), {});
  assert.deepEqual(counts('preview.ts', 'padding: 0.4cqw 8px;'), { 'inline-px': 1 });
  assert.deepEqual(counts('preview.ts', 'padding: 1cqh; gap: 4px;'), { 'inline-px': 1 });
  assert.deepEqual(counts('preview.ts', "margin: '-2px 1cqb'"), { 'inline-px': 1 });
});

test('allows radius token fallbacks and derived corners, including mixed lines', () => {
  const css = 'border-radius: var(--r-sm, 6px); border-top-left-radius: calc(var(--r-lg) - 1px);';
  assert.deepEqual(counts('a.css', css), {});
  assert.deepEqual(counts('a.css', css + ' border-radius: 7px;'), { 'css-radius-px': 1 });
});

test('exempts theme lookup fallbacks but still reports raw colors', () => {
  const colors = [
    "background: token('--surface', '#0b1220'),",
    "selectionBackground: get('--line', '#3a3d40'),",
    "color: 'var(--ink, #fff)',",
    "const ink = themeColor(canvas, '--ink', '#abc');",
    "const accent = colorOf(canvas, '--accent', '#abc');",
  ];
  for (const line of colors) {
    assert.deepEqual(counts('a.jsx', line), {});
    assert.deepEqual(counts('a.jsx', line + " color: '#def'"), { 'hardcoded-color': 1 });
  }
});

test('flags fixed numeric leading while allowing relative text styles', () => {
  assert.deepEqual(counts('a.jsx', 'className="leading-4 sm:leading-4.5 leading-snug leading-normal"'), {
    'arbitrary-leading': 2,
  });
});

test('checks numeric layout classes without restricting control dimensions', () => {
  const line = 'className="px-3.5 max-sm:-mx-7 gap-x-9 space-y-15 py-2.5 pb-16 w-7 h-9 m-auto"';
  assert.deepEqual(counts('a.jsx', line), { 'off-grid-spacing': 4 });
});
