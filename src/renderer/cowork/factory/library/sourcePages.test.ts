import { expect, it } from 'vitest';
import { MalformedBody } from '../health/parseHelpers';
import { defaultTitle, formatMegabytes, parseWorkItemChoices, readSourceFile } from './sourcePages';

it('titles a file by its name without the last extension', () => {
  expect(defaultTitle('set-cookie-notes.md')).toBe('set-cookie-notes');
  expect(defaultTitle('release.v2.pdf')).toBe('release.v2');
  expect(defaultTitle('.notes')).toBe('.notes');
  expect(defaultTitle('README')).toBe('README');
});

it('formats megabytes with at most one decimal in the locale', () => {
  expect(formatMegabytes(3_400_000, 1_000_000, 'en')).toBe('3.4');
  expect(formatMegabytes(2 * 1024 * 1024, 1024 * 1024, 'en')).toBe('2');
  expect(formatMegabytes(3_400_000, 1_000_000, 'de')).toBe('3,4');
});

it('reads text by name and encoding, and keeps every other file as a project file', async () => {
  expect(await readSourceFile(new File(['# A\r\n'], 'a.MARKDOWN'))).toEqual({ kind: 'text', markdown: '# A\r\n' });
  expect(await readSourceFile(new File([new Uint8Array([0xc3, 0x28])], 'a.txt'))).toEqual({ kind: 'project_file', pdf: false });
  for (const type of ['text/plain', 'text/markdown; charset=utf-8']) {
    expect(await readSourceFile(new File(['notes'], 'build.log', { type }))).toEqual({ kind: 'text', markdown: 'notes' });
  }
  expect(await readSourceFile(new File(['%PDF'], 'a.PDF'))).toEqual({ kind: 'project_file', pdf: true });
  expect(await readSourceFile(new File(['x'], 'a.md.png'))).toEqual({ kind: 'project_file', pdf: false });
});

it('reads a snapshot without work items as none, and refuses a malformed part', () => {
  expect(parseWorkItemChoices({ epoch: 1, as_of_seq: 0 })).toEqual([]);
  const id = '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f';
  expect(parseWorkItemChoices({ work_items: [{ id, title: 'T', project_id: 'p' }] }))
    .toEqual([{ id, title: 'T', project_id: 'p' }]);
  expect(() => parseWorkItemChoices({ work_items: {} })).toThrow(MalformedBody);
  expect(() => parseWorkItemChoices({ work_items: [{ title: 'No id', project_id: 'p' }] })).toThrow(MalformedBody);
});
