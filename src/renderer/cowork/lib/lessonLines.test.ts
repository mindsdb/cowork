import { expect, it } from 'vitest';
import { lessonLines, normalizedLesson } from './lessonLines';

it('reads each bullet as a lesson and leaves headings, blank lines and notes without one', () => {
  expect(lessonLines('# Lessons\n\n- Use the fake clock.\nA typed note.\n- Keep it small.\n')).toEqual([
    { line: '# Lessons', lesson: null },
    { line: '', lesson: null },
    { line: '- Use the fake clock.', lesson: 'Use the fake clock.' },
    { line: 'A typed note.', lesson: null },
    { line: '- Keep it small.', lesson: 'Keep it small.' },
  ]);
});

it('drops a lesson’s trailing metadata comment and reads Windows line endings', () => {
  expect(lessonLines('- Retry twice. <!-- confidence:high ts:2026-12-10 -->\r\n- Plain.\r\n').map(line => line.lesson))
    .toEqual(['Retry twice.', 'Plain.']);
});

/* The sidecar reads the file with Python's str.splitlines, so each lesson it lists is one line here too. */
it.each([
  ['CR LF', '\r\n'],
  ['line feed', '\n'],
  ['carriage return', '\r'],
  ['line tabulation', '\v'],
  ['form feed', '\f'],
  ['file separator', '\x1c'],
  ['group separator', '\x1d'],
  ['record separator', '\x1e'],
  ['next line', '\x85'],
  ['line separator', '\u2028'],
  ['paragraph separator', '\u2029'],
])('ends a line at a %s, as str.splitlines does', (_name, separator) => {
  expect(lessonLines(`# Lessons${separator}- Use the fake clock.${separator}- Keep it small.${separator}`)).toEqual([
    { line: '# Lessons', lesson: null },
    { line: '- Use the fake clock.', lesson: 'Use the fake clock.' },
    { line: '- Keep it small.', lesson: 'Keep it small.' },
  ]);
});

it('reads an indented first bullet and an indented line as lessons, as Anton does', () => {
  expect(lessonLines('   - First.\n  continued note\n').map(line => line.lesson)).toEqual(['First.', 'continued note']);
});

it('compares lessons with their runs of white space as single spaces', () => {
  expect(normalizedLesson('  Use  the\tfake clock. ')).toBe('Use the fake clock.');
});

it.each([
  ['a unit separator, which Python splits at', 'Use\x1fthe fake clock.', 'Use the fake clock.'],
  ['a next line, which Python splits at', 'Use\x85the fake clock.', 'Use the fake clock.'],
  ['a byte order mark, which Python keeps as text', 'Use\ufeffthe fake clock.', 'Use\ufeffthe fake clock.'],
])('splits a lesson at white space as the sidecar does: %s', (_name, text, normalized) => {
  expect(normalizedLesson(text)).toBe(normalized);
});
