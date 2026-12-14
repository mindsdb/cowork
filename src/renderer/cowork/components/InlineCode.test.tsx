import { render } from '@testing-library/react';
import { expect, it } from 'vitest';
import { codeSpans, InlineCode } from './InlineCode';

it.each([
  ['plain text', 'Tests run in CI.', [{ code: false, text: 'Tests run in CI.' }]],
  ['one span', 'Run `make test` first.', [
    { code: false, text: 'Run ' }, { code: true, text: 'make test' }, { code: false, text: ' first.' }]],
  ['a span at each end', '`a` and `b`', [
    { code: true, text: 'a' }, { code: false, text: ' and ' }, { code: true, text: 'b' }]],
  ['a double fence around a backtick', 'Use ``a ` b`` here.', [
    { code: false, text: 'Use ' }, { code: true, text: 'a ` b' }, { code: false, text: ' here.' }]],
  ['one space stripped from each end', '`` `x` ``', [{ code: true, text: '`x`' }]],
  ['an unclosed fence stays as written', 'Quote ` alone.', [{ code: false, text: 'Quote ` alone.' }]],
  ['a fence closed only by a longer run stays as written', 'a `b`` c', [{ code: false, text: 'a `b`` c' }]],
  ['spaces alone are kept', '`  `', [{ code: true, text: '  ' }]],
  ['an escaped backtick as a backtick', 'Use \\`not code\\` here', [{ code: false, text: 'Use `not code` here' }]],
  ['an escaped backtick before a span', '\\``make`', [{ code: false, text: '`' }, { code: true, text: 'make' }]],
  ['an escaped backslash, so the backtick after it opens a span', 'C:\\\\`dir`', [
    { code: false, text: 'C:\\' }, { code: true, text: 'dir' }]],
  ['a backslash inside a span as text', '`a\\`b', [{ code: true, text: 'a\\' }, { code: false, text: 'b' }]],
  ['a backslash before any other character as written', 'C:\\Users\\me', [{ code: false, text: 'C:\\Users\\me' }]],
  ['a doubled backslash before any other character as written, as in a UNC path',
    'Mount the share at \\\\build01\\artifacts first.', [
      { code: false, text: 'Mount the share at \\\\build01\\artifacts first.' }]],
  ['a doubled backslash at the end as written', 'Ends in \\\\', [{ code: false, text: 'Ends in \\\\' }]],
  ['three backslashes before a backtick as one backslash and a plain backtick', 'a\\\\\\`b`', [
    { code: false, text: 'a\\`b`' }]],
  ['four backslashes before a span as two', '\\\\\\\\`dir`', [{ code: false, text: '\\\\' }, { code: true, text: 'dir' }]],
])('splits %s', (_name, line, parts) => {
  expect(codeSpans(line)).toEqual(parts);
});

it('draws each span as a chip and keeps the rest as text', () => {
  const { container } = render(<p><InlineCode text="Lint with `ruff check .` before a push." /></p>);
  expect(container.textContent).toBe('Lint with ruff check . before a push.');
  expect([...container.querySelectorAll('code.inline-code-chip')].map(chip => chip.textContent)).toEqual(['ruff check .']);
});
