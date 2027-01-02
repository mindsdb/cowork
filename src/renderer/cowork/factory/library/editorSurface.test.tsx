import { act, cleanup, render } from '@testing-library/react';
import { ensureSyntaxTree } from '@codemirror/language';
import { EditorView } from '@codemirror/view';
import { afterEach, expect, it } from 'vitest';

import MarkdownEditor from '../../components/markdown/MarkdownEditor';
import { livePreview } from '../../components/markdown/livePreview';
import { clashView, setClashes } from './clashView';
import { EditorSurface } from './editorSurface';

afterEach(cleanup);

function open(body: string) {
  const surface = new EditorSurface('pg_1');
  surface.connect(() => ({ version: 5, body }), () => Promise.resolve('failed'));
  render(<MarkdownEditor initialText={body} separator={'\n'} docKey="pg_1" onChange={() => {}} onSave={() => {}} ariaLabel="Markdown"
    livePreview={livePreview} extensions={[clashView, surface.extension]} />);
  const view = EditorView.findFromDOM(document.querySelector<HTMLElement>('.cm-editor')!)!;
  expect(ensureSyntaxTree(view.state, view.state.doc.length, 5_000)).not.toBeNull();
  act(() => { view.dispatch({}); });
  /* The words the surface marks for the first place the page shows `words`. */
  const markedFor = (words: string) => {
    const start = surface.text()!.rendered.text.indexOf(words);
    expect(start).toBeGreaterThanOrEqual(0);
    return surface.place({ start, end: start + words.length }).range?.toString();
  };
  return { view, markedFor };
}

it('marks a passage at the start of a clash’s paragraph on its own words, past the clash’s widgets', () => {
  const body = 'Before.\n\nMy words here.\n\nAfter.';
  const { view, markedFor } = open(body);
  const from = body.indexOf('My');
  act(() => {
    view.dispatch({ effects: setClashes.of([{
      id: 'c1', from, to: from + 14, empty: false, theirs: ['Their words here.'], merged: { kind: 'none' },
      version: {
        page_id: 'pg_1', version: 6, sha256: '', base_version: 5, actor: { kind: 'session', id: 'build-1' }, summary: null, restored_from: null,
        created_at: '2026-12-06T20:00:00Z',
      },
    }]) });
  });
  expect(markedFor('My words')).toBe('My words');
  expect(markedFor('here.')).toBe('here.');
});

it('marks a passage inside the block live preview draws for it', () => {
  const { markedFor } = open('Before.\n\n| Name |\n| - |\n| one cell |\n\nAfter.');
  expect(markedFor('one cell')).toBe('one cell');
});
