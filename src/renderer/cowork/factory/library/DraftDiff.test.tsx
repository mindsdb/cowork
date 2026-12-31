import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { DraftDiff } from './DraftDiff';
import type { PageActor, PageVersionDetail } from './pages';
import { threeWayMerge, type MergeClash } from './threeWayMerge';

const BUILD: PageActor = { kind: 'session', id: 'build-12a' };

/* Version 5 as stored, with the file's byte order mark; the user's draft
   from it, as the editor holds it; and Build's version 6. Both changed the
   recommendation, and only the draft changed the last line. */
const BASE = '﻿# Login flake\n\nRun the login test 50 times before review.\n\nNothing else changed.\n';
const DRAFT = '# Login flake\n\nRun the login test 80 times before review.\n\nThe draft changed this line.\n';
const THEIRS = '﻿# Login flake\n\nRun the login test 100 times before review, on CI too.\n\nNothing else changed.\n';

function stored(actor: PageActor): PageVersionDetail {
  return {
    page_id: 'pg_1', version: 6, sha256: 'sha-6', base_version: 5, actor, summary: null, restored_from: null,
    created_at: '2026-12-06T12:00:00Z', body_markdown: THEIRS,
  };
}

/* The clashes Merge found, from the merge itself. */
function clashes(): MergeClash[] {
  const result = threeWayMerge({ base: BASE, draft: DRAFT, theirs: THEIRS, separator: '\n' });
  if (result.clashes.length === 0) throw new Error('The fixture expected a clash');
  return result.clashes;
}

function textbox(name: string): HTMLElement {
  return screen.getByRole('textbox', { name });
}

function clashLines(side: string): string[] {
  return Array.from(textbox(side).querySelectorAll('.cm-line.cm-clashLine'), line => line.textContent ?? '');
}

it('heads the draft "Your draft" and the newer version by its number and writer', () => {
  render(<DraftDiff draft={DRAFT} theirs={stored(BUILD)} agent="Build" writerSessionId={BUILD.id} clashes={clashes()} onClose={() => {}} />);
  expect(screen.getByRole('heading', { name: 'Your draft' })).toBeVisible();
  expect(screen.getByRole('heading', { name: 'Version 6 · Build' })).toBeVisible();
  expect(textbox('Your draft')).toHaveTextContent('The draft changed this line.');
  expect(textbox('Version 6 · Build')).toHaveTextContent('Run the login test 100 times before review, on CI too.');
});

interface WriterCase {
  writer: string;
  actor: PageActor;
  line: string;
}

const WRITERS: WriterCase[] = [
  { writer: 'Build', actor: BUILD, line: 'Merge stopped: you and Build changed the same lines. Each clash is marked.' },
  {
    writer: 'an edit outside Cowork', actor: { kind: 'external', id: null },
    line: 'Merge stopped: you and an edit outside Cowork changed the same lines. Each clash is marked.',
  },
  {
    writer: 'another save of yours', actor: { kind: 'user', id: 'owner' },
    line: 'Merge stopped: you and another save of yours changed the same lines. Each clash is marked.',
  },
  {
    writer: 'Auto', actor: { kind: 'auto', id: null },
    line: 'Merge stopped: you and Auto changed the same lines. Each clash is marked.',
  },
];

it.each(WRITERS)('says Merge stopped on a clash with $writer', ({ actor, line }) => {
  render(<DraftDiff draft={DRAFT} theirs={stored(actor)} agent="Build" writerSessionId={BUILD.id} clashes={clashes()} onClose={() => {}} />);
  expect(screen.getByRole('alert')).toHaveTextContent(line);
  expect(screen.getByRole('region', { name: line })).toBeInTheDocument();
});

it('draws the stopped line as the edit\'s other notices draw theirs, with no icon', () => {
  render(<DraftDiff draft={DRAFT} theirs={stored(BUILD)} agent="Build" writerSessionId={BUILD.id} clashes={clashes()} onClose={() => {}} />);
  const line = screen.getByRole('alert');
  expect(line.querySelector('svg')).toBeNull();
  expect(within(line).getByRole('button', { name: 'Back to the draft' })).toBeVisible();
});

it('offers Discard, with what to copy first, only while the draft can’t save over the signed plan', () => {
  const onDiscard = vi.fn();
  const diff = (discards: boolean) => <DraftDiff draft={DRAFT} theirs={stored(BUILD)} agent="Build" writerSessionId={BUILD.id} clashes={clashes()}
    onClose={() => {}} onDiscard={discards ? onDiscard : undefined} />;
  const { rerender } = render(diff(false));
  expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull();
  expect(screen.queryByText(/^Copy what you want to keep first/)).toBeNull();
  rerender(diff(true));
  expect(screen.getByText('Copy what you want to keep first: Discard drops your draft and opens the newest version.')).toBeVisible();
  /* The region keeps the stopped line's name alone. */
  expect(screen.getByRole('region', { name: 'Merge stopped: you and Build changed the same lines. Each clash is marked.' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
  expect(onDiscard).toHaveBeenCalledOnce();
});

it('marks each clash on both sides of the diff, and names it to a screen reader at its first line', () => {
  render(<DraftDiff draft={DRAFT} theirs={stored(BUILD)} agent="Build" writerSessionId={BUILD.id} clashes={clashes()} onClose={() => {}} />);
  expect(clashLines('Your draft')).toEqual(['Clash: Run the login test 80 times before review.']);
  expect(clashLines('Version 6 · Build')).toEqual(['Clash: Run the login test 100 times before review, on CI too.']);
});

it('shows no change on the first line for the byte order mark the draft doesn\'t hold', () => {
  render(<DraftDiff draft={DRAFT} theirs={stored(BUILD)} agent="Build" writerSessionId={BUILD.id} clashes={clashes()} onClose={() => {}} />);
  expect(Array.from(textbox('Version 6 · Build').querySelectorAll('.cm-changedLine:not(.cm-unchangedLine)'),
    line => line.textContent)).toEqual(['Clash: Run the login test 100 times before review, on CI too.', 'Nothing else changed.']);
});

it('goes back to the draft', () => {
  const onClose = vi.fn();
  render(<DraftDiff draft={DRAFT} theirs={stored(BUILD)} agent="Build" writerSessionId={BUILD.id} clashes={clashes()} onClose={onClose} />);
  fireEvent.click(screen.getByRole('button', { name: 'Back to the draft' }));
  expect(onClose).toHaveBeenCalledTimes(1);
});
