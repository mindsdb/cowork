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

it('reads an indented first bullet and an indented line as lessons, as Anton does', () => {
  expect(lessonLines('   - First.\n  continued note\n').map(line => line.lesson)).toEqual(['First.', 'continued note']);
});

it('compares lessons with their runs of white space as single spaces', () => {
  expect(normalizedLesson('  Use  the\tfake clock. ')).toBe('Use the fake clock.');
});
