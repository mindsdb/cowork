import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { changeLocale } from '../../../lib/i18n';
import { ClashActionsContext, ClashLine, RemovedClash, TheirColumn, type ClashActions, type ClashLineProps, type TheirColumnProps } from './ClashParts';
import type { PageActor, PageVersion } from './pages';

vi.mock('../inbox/inboxSnapshot', async importOriginal => ({
  ...await importOriginal<typeof import('../inbox/inboxSnapshot')>(), useInboxSnapshot: () => null,
}));

function saved(actor: PageActor, given: Partial<PageVersion> = {}): PageVersion {
  return {
    page_id: 'pg_1', version: 6, sha256: '', base_version: 5, actor, summary: null, restored_from: null,
    created_at: '2026-12-06T20:00:00Z', ...given,
  };
}
const BUILD = saved({ kind: 'session', id: 'build-1' });

/* The ranges the Custom Highlight API draws, by highlight name. */
class FakeHighlight extends Set<Range> {
  constructor(...ranges: Range[]) { super(ranges); }
}
const painted = new Map<string, FakeHighlight>();
const paintedWords = () => [...painted.get('library-clash-word') ?? []].map(range => range.toString());

const actions: ClashActions = { agent: 'Build', writerSessionId: 'build-1', showDiff: vi.fn(), keepYours: vi.fn(), takeTheirs: vi.fn() };
let view: EditorView;

beforeEach(() => {
  vi.stubGlobal('Highlight', FakeHighlight);
  vi.stubGlobal('CSS', { ...globalThis.CSS, highlights: painted });
  view = new EditorView();
  vi.spyOn(view, 'focus').mockImplementation(() => {});
});
afterEach(async () => {
  cleanup();
  view.destroy();
  painted.clear();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  await changeLocale('en');
});

function line(given: Partial<ClashLineProps> = {}) {
  render(<ClashActionsContext.Provider value={actions}>
    <ClashLine id="c1" version={BUILD} merged={{ kind: 'none' }} view={view} {...given} />
  </ClashActionsContext.Provider>);
  return document.querySelector('.library-clash-line > span')!.textContent;
}

function column(given: Partial<TheirColumnProps> = {}) {
  const element = (props: Partial<TheirColumnProps>) => <ClashActionsContext.Provider value={actions}>
    <TheirColumn version={BUILD} theirs="Theirs." asSource={false} changed={[]} view={view} {...props} />
  </ClashActionsContext.Provider>;
  const { rerender } = render(element(given));
  return { show: (next: Partial<TheirColumnProps>) => rerender(element({ ...given, ...next })) };
}

describe('the clash line', () => {
  it.each<[string, PageVersion, string, string]>([
    ['the page’s agent', BUILD, 'Build saved version 6 while you were typing.', 'Use Build’s'],
    ['another agent', saved({ kind: 'session', id: 'plan-1' }, { actor_name: 'Plan' }), 'Plan saved version 6 while you were typing.', 'Use Plan’s'],
    ['an edit outside the app', saved({ kind: 'external', id: null }), 'An edit outside Cowork saved version 6 while you were typing.', 'Use the outside edit'],
    [
      'an edit outside the app, by a session that may have made it', saved({ kind: 'external', id: 'build-1', name: 'Build' }),
      'An edit outside Cowork, possibly by Build, saved version 6 while you were typing.', 'Use the outside edit',
    ],
    ['the user in another window', saved({ kind: 'user', id: null }), 'You saved version 6 in another window while you were typing.', 'Use version 6'],
  ])('names %s and that side’s button', (_name, version, words, use) => {
    expect(line({ version })).toBe(`${words} Its change to this paragraph clashes with yours.`);
    expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual(['Show diff', 'Keep yours', use]);
  });

  it.each([
    [{ kind: 'some' }, 'Its other changes are merged in, and its change to this paragraph clashes with yours.'],
    [{ kind: 'sections', headings: ['Risks'] }, 'Its change to Risks is merged in, and its change to this paragraph clashes with yours.'],
    [
      { kind: 'sections', headings: ['Risks', 'Plan', 'Next'] },
      'Its changes to Risks, Plan, and Next are merged in, and its change to this paragraph clashes with yours.',
    ],
  ] as const)('says what else merged: %o', (merged, words) => {
    expect(line({ merged })).toBe(`Build saved version 6 while you were typing. ${words}`);
  });

  it('joins the section names as the language does', async () => {
    await changeLocale('de');
    expect(line({ merged: { kind: 'sections', headings: ['Risks', 'Plan'] } })).toContain('Risks und Plan');
  });

  it('gives the text the focus once a button closes the clash, and keeps it on Show diff', async () => {
    const user = userEvent.setup();
    line();
    await user.tab();
    await user.keyboard('{Enter}');
    expect(actions.showDiff).toHaveBeenCalledTimes(1);
    expect(view.focus).not.toHaveBeenCalled();
    await user.tab();
    await user.keyboard('{Enter}');
    expect(actions.keepYours).toHaveBeenCalledWith('c1');
    expect(view.focus).toHaveBeenCalledTimes(1);
    await user.tab();
    await user.keyboard('{Enter}');
    expect(actions.takeTheirs).toHaveBeenCalledWith('c1');
    expect(view.focus).toHaveBeenCalledTimes(2);
  });

  it('offers no button to a page that gives no actions', () => {
    render(<ClashLine id="c1" version={BUILD} merged={{ kind: 'none' }} view={view} />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('the other side’s column', () => {
  it('marks the words that differ in the reader’s text, and takes the marks off as it goes', () => {
    const { show } = column({ theirs: 'Wait for **their** answer.', changed: [{ start: 9, end: 14 }] });
    expect(paintedWords()).toEqual(['their']);
    show({ changed: [{ start: 15, end: 21 }] });
    expect(paintedWords()).toEqual(['answer']);
    cleanup();
    expect(painted.has('library-clash-word')).toBe(false);
  });

  it('marks the words that differ in the text as written', () => {
    const source = 'const a = 1;\n\n  const b = 2;';
    column({ theirs: source, asSource: true, changed: [{ start: source.indexOf('2'), end: source.indexOf('2') + 1 }] });
    expect(screen.getByRole('group', { name: 'Version 6 · Build' }).textContent).toContain(source);
    expect(paintedWords()).toEqual(['2']);
  });

  it.each<[string, PageVersion, string]>([
    ['an agent', BUILD, 'Build removed this'],
    ['an edit outside the app', saved({ kind: 'external', id: null }), 'The outside edit removed this'],
    ['the user in another window', saved({ kind: 'user', id: null }), 'Version 6 removed this'],
  ])('says when %s deleted the paragraph, and marks nothing', (_name, version, words) => {
    column({ version, theirs: '' });
    expect(screen.getByRole('group')).toHaveTextContent(words);
    expect(painted.size).toBe(0);
  });

  it('opens a Library link through the page', async () => {
    const user = userEvent.setup();
    const onLibraryLink = vi.fn();
    column({ theirs: 'See [the plan](library:pg_2).', onLibraryLink });
    await user.click(screen.getByText('the plan'));
    expect(onLibraryLink).toHaveBeenCalledWith('library:pg_2');
  });

  it('has the editor measure again when the column’s height changes, until it goes', () => {
    const seen: { resized: () => void; disconnect: ReturnType<typeof vi.fn> }[] = [];
    vi.stubGlobal('ResizeObserver', class {
      readonly disconnect = vi.fn();
      constructor(resized: () => void) { seen.push({ resized, disconnect: this.disconnect }); }
      observe() {}
    });
    const measure = vi.spyOn(view, 'requestMeasure');
    column();
    expect(seen).toHaveLength(1);
    expect(measure).not.toHaveBeenCalled();
    seen[0].resized();
    expect(measure).toHaveBeenCalledTimes(1);
    cleanup();
    expect(seen[0].disconnect).toHaveBeenCalledTimes(1);
  });
});

it('shows a paragraph the user deleted as two named columns under the clash line', () => {
  render(<ClashActionsContext.Provider value={actions}>
    <RemovedClash id="c1" version={BUILD} merged={{ kind: 'none' }} theirs="Theirs." asSource={false} changed={[]} view={view} />
  </ClashActionsContext.Provider>);
  expect(screen.getAllByRole('button')).toHaveLength(3);
  expect(within(screen.getByRole('group', { name: 'Your text · not saved' })).getByText('You removed this')).toBeInTheDocument();
  expect(within(screen.getByRole('group', { name: 'Version 6 · Build' })).getByText('Theirs.')).toBeInTheDocument();
});
