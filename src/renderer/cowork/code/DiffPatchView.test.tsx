import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DiffPatchView, parseDiffPatch } from './DiffPatchView';

const PATCH = [
  'diff --git a/demo.ts b/demo.ts',
  '--- a/demo.ts',
  '+++ b/demo.ts',
  '@@ -4,3 +4,4 @@',
  ' keep',
  '-old',
  '+new',
  '+extra',
].join('\n');

describe('DiffPatchView', () => {
  it('tracks old and new line numbers without making code unselectable', () => {
    const lines = parseDiffPatch(PATCH);
    expect(lines[4]).toMatchObject({ kind: 'context', oldLine: 4, newLine: 4 });
    expect(lines[5]).toMatchObject({ kind: 'deletion', oldLine: 5, newLine: null });
    expect(lines[6]).toMatchObject({ kind: 'addition', oldLine: null, newLine: 5 });
    expect(lines[7]).toMatchObject({ kind: 'addition', oldLine: null, newLine: 6 });
  });

  it('keeps changed lines that start with "--" or "++" as changes', () => {
    const patch = [
      'diff --git a/query.sql b/query.sql',
      '--- a/query.sql',
      '+++ b/query.sql',
      '@@ -1,3 +1,3 @@',
      '--- old comment',
      '+++i;',
      ' select 1;',
      '-x',
      'diff --git a/next.sql b/next.sql',
      '--- a/next.sql',
      '+++ b/next.sql',
      '@@ -7 +7 @@',
      '-a',
      '+b',
      '\\ No newline at end of file',
    ].join('\n');

    expect(parseDiffPatch(patch).map(({ kind, oldLine, newLine }) => [kind, oldLine, newLine])).toEqual([
      ['header', null, null],
      ['header', null, null],
      ['header', null, null],
      ['header', null, null],
      ['deletion', 1, null],
      ['addition', null, 1],
      ['context', 2, 2],
      ['deletion', 3, null],
      ['header', null, null],
      ['header', null, null],
      ['header', null, null],
      ['header', null, null],
      ['deletion', 7, null],
      ['addition', null, 7],
      ['header', null, null],
    ]);
  });

  it('recognizes unprefixed file headers only after the hunk is complete', () => {
    const patch = [
      '@@ -1 +1 @@',
      '--- comment',
      '+++ comment',
      '\\ No newline at end of file',
      '--- next.txt',
      '+++ next.txt',
      '@@ -7 +8 @@',
      '-before',
      '+after',
    ].join('\n');
    const lines = parseDiffPatch(patch);

    expect(lines.map(({ kind }) => kind)).toEqual([
      'header', 'deletion', 'addition', 'header', 'header', 'header', 'header', 'deletion', 'addition',
    ]);
    expect(lines[7].oldLine).toBe(7);
    expect(lines[8].newLine).toBe(8);
  });

  it('keeps a hunk open past counts a hand-made patch got wrong', () => {
    const lines = parseDiffPatch('@@ -10,1 +10,2 @@\n context\n+first\n+second\n--- a/next.ts');

    expect(lines.map(({ kind, newLine }) => [kind, newLine])).toEqual([
      ['header', null], ['context', 10], ['addition', 11], ['addition', 12], ['header', null],
    ]);
  });

  it('selects a line range from the line-number gutter', () => {
    const onSelectionChange = vi.fn();
    render(<DiffPatchView patch={PATCH} onSelectionChange={onSelectionChange} />);

    fireEvent.click(screen.getByRole('button', { name: 'Select 5' }));
    fireEvent.click(screen.getByRole('button', { name: 'Select 6' }), { shiftKey: true });

    expect(onSelectionChange).toHaveBeenLastCalledWith(expect.objectContaining({ label: 'lines 5–6' }));
  });

  it('drops the selection when the patch changes underneath it', () => {
    const onSelectionChange = vi.fn();
    const view = render(<DiffPatchView patch={PATCH} onSelectionChange={onSelectionChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Select 5' }));
    expect(document.querySelectorAll('.is-selected')).toHaveLength(1);

    view.rerender(<DiffPatchView patch={`${PATCH}\n+another`} onSelectionChange={onSelectionChange} />);

    expect(onSelectionChange).toHaveBeenLastCalledWith(null);
    expect(document.querySelectorAll('.is-selected')).toHaveLength(0);
  });

  it('numbers the lines as plain text, with no buttons, when nothing picks lines', () => {
    render(<DiffPatchView patch={PATCH} />);

    expect(screen.getAllByRole('row')).toHaveLength(8);
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(document.querySelectorAll('.code-diff-line__number')).toHaveLength(4);
    expect(document.querySelectorAll('.code-diff-line__number')[0]).toHaveTextContent('44');
  });

  it('keeps a button on every changed or context line when a handler picks lines', () => {
    render(<DiffPatchView patch={PATCH} onSelectionChange={vi.fn()} />);

    expect(screen.getAllByRole('button')).toHaveLength(4);
  });

  it("reads a deleted or added line that begins with the file header's dashes as a change inside a hunk", () => {
    const lines = parseDiffPatch([
      '--- a/SKILL.md',
      '+++ b/SKILL.md',
      '@@ -1,3 +1,3 @@',
      ' ## Steps',
      '----',
      '+++++',
      ' Done.',
      'diff --git a/other.md b/other.md',
      '--- a/other.md',
      '+++ b/other.md',
      '@@ -7 +7 @@',
      '----',
    ].join('\n'));

    expect(lines.slice(0, 3).map((line) => line.kind)).toEqual(['header', 'header', 'header']);
    expect(lines[4]).toMatchObject({ kind: 'deletion', text: '----', oldLine: 2, newLine: null });
    expect(lines[5]).toMatchObject({ kind: 'addition', text: '+++++', oldLine: null, newLine: 2 });
    expect(lines[6]).toMatchObject({ kind: 'context', oldLine: 3, newLine: 3 });
    // A `diff` line starts the next file, whose own `---` and `+++` lines head it again.
    expect(lines.slice(7, 11).map((line) => line.kind)).toEqual(['header', 'header', 'header', 'header']);
    expect(lines[11]).toMatchObject({ kind: 'deletion', text: '----', oldLine: 7 });
  });
});
