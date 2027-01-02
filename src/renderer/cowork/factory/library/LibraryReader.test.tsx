import { StrictMode } from 'react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

vi.mock('../../lib/skillsStore', () => ({ useSkillNames: () => new Set() }));
// Position belongs to the Mermaid wrapper, including while its bundle is loading.
vi.mock('./mermaid/bundle', () => ({ loadMermaidBundle: () => new Promise(() => {}) }));
const openExternal = vi.hoisted(() => vi.fn());
vi.mock('../../../platform/host', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../../../platform/host')>();
  return { ...mod, host: { ...mod.host, openExternal, isWeb: false } };
});

import { LibraryReader, LINE_FLASH_MS, type LibraryPageText } from './LibraryReader';
import { activeHeading } from './useReaderContents';

/* A findings page: a display formula on line 1, filler paragraphs, a code
   block on lines 43 to 50, and the four links of the ticket's How to test. */
function findingsPage(): string {
  const lines = ['\\[x\\]', ''];
  for (let n = 3; n <= 41; n += 2) lines.push(`Paragraph on line ${n}.`, '');
  lines.push('```js', ...Array.from({ length: 6 }, (_, i) => `const line${44 + i} = ${44 + i};`), '```', '');
  lines.push(
    '[to 45](library:pg_find#L45) [to end](library:pg_find#L9999) [to top](library:pg_find)',
    '',
    '[other](library:pg_other#L3) [unknown](library:pg_unknown) [broken](library:pg_broken)',
    '',
  );
  return lines.join('\n');
}
const PAGE = findingsPage();
const OTHER = 'Other title\n\nOther body\n\nThird block on line 5.\n';

function loadPage(pageId: string): Promise<LibraryPageText | null> {
  if (pageId === 'pg_other') return Promise.resolve({ pageId, text: OTHER });
  if (pageId === 'pg_broken') return Promise.reject(new Error('sidecar down'));
  return Promise.resolve(null);
}

/* happy-dom lays nothing out: give every [data-line] block a top at 20px per
   file line and a height of 20px, the scroll container a top of 0 and a
   height of `viewHeight`, and a fixed scrollHeight. */
function layOut(viewHeight: number) {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function rect(this: HTMLElement) {
    const line = Number(this.getAttribute('data-line') || 0);
    const container = this.closest('.library-reader') as HTMLElement | null;
    const isView = this.classList.contains('library-reader');
    const top = isView ? 0 : line * 20 - (container?.scrollTop ?? 0);
    const height = isView ? viewHeight : 20;
    return { top, bottom: top + height, left: 0, right: 0, width: 0, height, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
  });
}

beforeEach(() => {
  layOut(20);
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(5000);
  openExternal.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function reader(container: HTMLElement): HTMLElement {
  return container.querySelector('.library-reader') as HTMLElement;
}

const OUTLINE = '# Plan\n\n## Cause\n\n#### Detail\n\n## Cause\n\n[Go to detail](#doc-detail) · [Unknown](#doc-gone) · [Duplicate](library:pg_plan#doc-cause-1)';

describe('Library reader heading navigation', () => {
  it('draws the host header at the top of the text column, inside the scroll area, so it scrolls with the page', () => {
    const { container } = render(<LibraryReader pageId="pg_plan" text={OUTLINE} loadPage={loadPage}
      header={<h1>Page title</h1>} />);
    const column = reader(container).querySelector('.library-reader-column') as HTMLElement;
    expect(column.firstElementChild).toHaveTextContent('Page title');
    expect(column.querySelector('h1 + div [data-line="1"]')).not.toBeNull();
    expect(container.querySelector('.library-contents')?.contains(column)).toBe(false);
  });

  it('indents the rail from the top heading level the page lists', () => {
    const levels = (text: string) => {
      const { container, unmount } = render(<LibraryReader pageId="pg_levels" text={text} loadPage={loadPage} />);
      const found = [...container.querySelectorAll('.library-contents li')].map(li => li.getAttribute('data-level'));
      unmount();
      return found;
    };
    expect(levels('## Found\n\n### Detail\n\n## Next')).toEqual(['1', '2', '1']);
    expect(levels('# Plan\n\n## Cause\n\n### Detail')).toEqual(['1', '2', '3']);
  });

  it('lists three levels and scopes duplicate and deeper heading jumps to the clicked pane', () => {
    const { container } = render(<>
      <section aria-label="Left"><LibraryReader pageId="pg_plan" text={OUTLINE} loadPage={loadPage} /></section>
      <section aria-label="Right"><LibraryReader pageId="pg_plan" text={OUTLINE} loadPage={loadPage} /></section>
    </>);
    const left = reader(container);
    left.scrollTop = 37;
    const right = screen.getByRole('region', { name: 'Right' });
    const contents = within(right).getByRole('navigation', { name: 'On this page' });
    expect(within(contents).getAllByRole('button').map(el => el.textContent)).toEqual(['Plan', 'Cause', 'Cause']);
    fireEvent.click(within(right).getByText('Duplicate'));
    expect(reader(right).scrollTop).toBe(140);
    expect(within(contents).getAllByText('Cause')[1]).toHaveAttribute('aria-current', 'location');
    fireEvent.click(within(right).getByText('Go to detail'));
    expect(reader(right).scrollTop).toBe(100);
    expect(within(contents).getAllByText('Cause')[0]).toHaveAttribute('aria-current', 'location');
    expect(left.scrollTop).toBe(37);
    fireEvent.click(within(right).getByText('Unknown'));
    expect(reader(right).scrollTop).toBe(0);
    expect(within(right).getByRole('alert')).toHaveTextContent('Section not found');
    expect(left.scrollTop).toBe(37);
  });

  it('keeps an opened heading in view across a new version that moves it, and follows its fragment again', () => {
    const context = 'A paragraph of unchanged evidence. '.repeat(8);
    const text = `# Report\n\n${context}\n\n## Local caching\n\n${context}\n`;
    const view = render(<LibraryReader pageId="pg" text={text} loadPage={loadPage} />);
    const pane = reader(view.container);
    const jump = () => fireEvent.click(within(screen.getByRole('navigation')).getByRole('button', { name: 'Local caching' }));
    jump();
    expect(pane.scrollTop).toBe(5 * 20);
    view.rerender(<LibraryReader pageId="pg" text={`New preface.\n\n${text}`} loadPage={loadPage} />);
    expect(pane.scrollTop).toBe(7 * 20);
    pane.scrollTop = 0;
    fireEvent.scroll(pane);
    jump();
    expect(pane.scrollTop).toBe(7 * 20);
  });

  it('selects the first intersection or the preceding heading across a gap', () => {
    const { container } = render(<LibraryReader pageId="pg_plan" text={OUTLINE} loadPage={loadPage} />);
    const headings = Array.from(container.querySelectorAll<HTMLElement>('.library-reader :is(h1, h2, h3)'));
    expect(activeHeading(headings, 0, 90)?.id).toBe('doc-plan');
    expect(activeHeading(headings, 65, 95)?.id).toBe('doc-cause');
    expect(activeHeading(headings, 90, 130)?.id).toBe('doc-cause');
    expect(activeHeading(headings, 170, 210)?.id).toBe('doc-cause-1');
    expect(activeHeading(headings, 0, 15)).toBeUndefined();
  });

  it('leaves the generated footnote label out of the contents', () => {
    render(<LibraryReader pageId="pg_plan" text={'# Summary\n\nRead this[^1].\n\n[^1]: Further details.'} loadPage={loadPage} />);
    const nav = screen.getByRole('navigation', { name: 'On this page' });
    expect(within(nav).getAllByRole('button').map(el => el.textContent)).toEqual(['Summary']);
  });

  it('scrolls its Contents rail to keep the current heading’s entry in sight', () => {
    const text = Array.from({ length: 12 }, (_, index) => `## Section ${index + 1}\n\nBody ${index + 1}.`).join('\n\n');
    render(<LibraryReader pageId="pg_long" text={text} loadPage={loadPage} />);
    const nav = screen.getByRole('navigation', { name: 'On this page' });
    const buttons = within(nav).getAllByRole('button');
    /* The rail shows 60px at the top of the window, with its entries 30px apart. */
    Object.defineProperty(nav, 'clientHeight', { configurable: true, get: () => 60 });
    const page = vi.mocked(HTMLElement.prototype.getBoundingClientRect).getMockImplementation()!;
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function rect(this: HTMLElement) {
      const index = buttons.indexOf(this as HTMLButtonElement);
      if (index < 0) return page.call(this);
      const top = index * 30 - nav.scrollTop;
      return { top, bottom: top + 30, left: 0, right: 0, width: 0, height: 30, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
    });
    fireEvent.click(buttons[11]);
    expect(buttons[11]).toHaveAttribute('aria-current', 'location');
    expect(nav.scrollTop).toBe(11 * 30 + 30 - 60);
    fireEvent.click(buttons[0]);
    expect(buttons[0]).toHaveAttribute('aria-current', 'location');
    expect(nav.scrollTop).toBe(0);
  });
});

describe('LibraryReader opens a page at a line', () => {
  it('scrolls to the code block that holds line 45 and highlights it for 2 seconds', () => {
    vi.useFakeTimers();
    const { container } = render(<LibraryReader pageId="pg_find" text={PAGE} loadPage={loadPage} />);
    fireEvent.click(screen.getByText('to 45'));

    const block = container.querySelector('.anton-code-block') as HTMLElement;
    expect(block.getAttribute('data-line')).toBe('43');
    expect(block).toHaveClass('library-reader-flash');
    expect(reader(container).scrollTop).toBe(43 * 20);
    expect(container.querySelectorAll('.library-reader-flash')).toHaveLength(1);

    act(() => { vi.advanceTimersByTime(LINE_FLASH_MS - 1); });
    expect(block).toHaveClass('library-reader-flash');
    act(() => { vi.advanceTimersByTime(1); });
    expect(block).not.toHaveClass('library-reader-flash');
  });

  it.each([
    ['LF', '\n', '\n'],
    ['CRLF', '\r\n', '\r\n'],
    ['CR', '\r', '\r'],
    ['mixed', '\r', '\r\n'],
  ])('opens the copied block line in a file with %s endings', async (_name, first, second) => {
    const text = '# Plan' + first + second + 'Target' + second + first + 'Tail' + first;
    const view = render(<LibraryReader pageId="pg_plan" text={text} loadPage={loadPage} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Copy address to line 3' }));
    const copied = await navigator.clipboard.readText();
    expect(copied).toBe('[Target](library:pg_plan#L3)');
    view.rerender(<LibraryReader pageId="pg_note" text={copied}
      loadPage={async () => ({ pageId: 'pg_plan', text })} />);
    await user.click(screen.getByRole('button', { name: 'Target' }));
    const block = view.container.querySelector('.library-reader-flash');
    expect(block).toHaveAttribute('data-line', '3');
    expect(block).toHaveTextContent('Target');
    expect(reader(view.container).scrollTop).toBe(60);
  });

  it('opens a line past the end at the end, and a bare id at the top', () => {
    const { container } = render(<LibraryReader pageId="pg_find" text={PAGE} loadPage={loadPage} />);
    fireEvent.click(screen.getByText('to end'));
    expect(reader(container).scrollTop).toBe(5000);
    expect(container.querySelector('.library-reader-flash')).toBeNull();

    fireEvent.click(screen.getByText('to top'));
    expect(reader(container).scrollTop).toBe(0);
  });

  it('opens at the line the host passes', () => {
    const { container } = render(<LibraryReader pageId="pg_find" text={PAGE} line={21} loadPage={loadPage} />);
    const lit = container.querySelector('.library-reader-flash') as HTMLElement;
    expect(lit.getAttribute('data-line')).toBe('21');
    expect(lit.textContent).toBe('Paragraph on line 21.');
  });

  it('reapplies a repeated address after the user scrolled away', () => {
    const props = { pageId: 'pg_find', text: PAGE, line: 21, loadPage };
    const view = render(<LibraryReader {...props} navigation={{}} />);
    reader(view.container).scrollTop = 90;
    fireEvent.scroll(reader(view.container));
    view.rerender(<LibraryReader {...props} navigation={{}} />);
    expect(reader(view.container).scrollTop).toBe(420);
  });

  it('applies a restored line when its pane becomes visible', () => {
    const props = { pageId: 'pg_find', text: PAGE, line: 21, loadPage };
    const view = render(<LibraryReader {...props} visible={false} />);
    expect(view.container.querySelector('.library-reader-flash')).toBeNull();
    view.rerender(<LibraryReader {...props} visible />);
    expect(view.container.querySelector('.library-reader-flash')).toHaveAttribute('data-line', '21');
  });

  it('opens at the line the host passes under StrictMode, which runs effects twice', () => {
    const { container } = render(
      <StrictMode><LibraryReader pageId="pg_find" text={PAGE} line={21} loadPage={loadPage} /></StrictMode>,
    );
    expect(container.querySelector('.library-reader-flash')?.getAttribute('data-line')).toBe('21');
  });

  it('keeps its place when the host passes a new version of the page', () => {
    const { container, rerender } = render(<LibraryReader pageId="pg_find" text={PAGE} loadPage={loadPage} />);
    reader(container).scrollTop = 700;
    fireEvent.scroll(reader(container));
    rerender(<LibraryReader pageId="pg_find" text={`${PAGE}\nA new last paragraph.\n`} loadPage={loadPage} />);
    expect(screen.getByText('A new last paragraph.')).toBeInTheDocument();
    expect(reader(container).scrollTop).toBe(700);
    expect(container.querySelector('.library-reader-flash')).toBeNull();
  });

  it('keeps the reader on the block it was at when a new version adds lines above it', () => {
    const { container, rerender } = render(<LibraryReader pageId="pg_find" text={PAGE} loadPage={loadPage} />);
    // Line 31's paragraph sits at the top of the view.
    reader(container).scrollTop = 31 * 20;
    fireEvent.scroll(reader(container));
    rerender(<LibraryReader pageId="pg_find" text={`Two new lines.\n\n${PAGE}`} loadPage={loadPage} />);
    const block = container.querySelector('[data-line="33"]') as HTMLElement;
    expect(block).toHaveTextContent('Paragraph on line 31.');
    expect(reader(container).scrollTop).toBe(33 * 20);
    expect(block.getBoundingClientRect().top).toBe(0);
  });

  it('keeps the reader on its block when the browser moved the view before the new version rendered', () => {
    const { container, rerender } = render(<LibraryReader pageId="pg_find" text={PAGE} loadPage={loadPage} />);
    reader(container).scrollTop = 31 * 20;
    fireEvent.scroll(reader(container));
    // Chrome's scroll anchoring shifts the view with no scroll event the
    // reader sees before its effect runs.
    reader(container).scrollTop = 31 * 20 - 76;
    rerender(<LibraryReader pageId="pg_find" text={`Two new lines.\n\n${PAGE}`} loadPage={loadPage} />);
    const block = container.querySelector('[data-line="33"]') as HTMLElement;
    expect(reader(container).scrollTop).toBe(33 * 20);
    expect(block.getBoundingClientRect().top).toBe(0);
  });

  it('restores a prior visit’s scroll when Back keeps the same page reader mounted', () => {
    const away = {};
    const back = {};
    const view = render(<LibraryReader pageId="pg_find" text={PAGE} navigation={away} line={31} loadPage={loadPage} />);
    view.rerender(<LibraryReader pageId="pg_find" text={PAGE} navigation={back} initialScrollTop={175} loadPage={loadPage} />);
    expect(reader(view.container).scrollTop).toBe(175);
  });

  it('keeps the view where it is when the block the reader was at is gone', () => {
    const { container, rerender } = render(<LibraryReader pageId="pg_find" text={PAGE} loadPage={loadPage} />);
    reader(container).scrollTop = 31 * 20;
    fireEvent.scroll(reader(container));
    const reworded = PAGE.replace('Paragraph on line 31.', 'Rewritten words.');
    rerender(<LibraryReader pageId="pg_find" text={`Two new lines.\n\n${reworded}`} loadPage={loadPage} />);
    expect(screen.getByText('Rewritten words.')).toBeInTheDocument();
    expect(reader(container).scrollTop).toBe(31 * 20);
  });

  const flow = 'flowchart TD\nDraft --> Publish';
  const mermaid = ['```mermaid', flow, '```'].join('\n');
  const plain = ['```text', flow, '```'].join('\n');
  const releaseSection = (fence: string) => ['The release process starts with a draft.', fence,
    'The writer signs the completed release.'].join('\n\n');
  const appendix = ['The appendix describes a different process.', mermaid, 'Appendix notes.'].join('\n\n');
  const example = releaseSection(plain);
  const diagram = releaseSection(mermaid);

  it.each(['Back', 'heading'])('restores a %s target after a diagram grows, until the reader takes over', navigation => {
    let maxScroll = 40;
    const setScroll = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!.set!;
    vi.spyOn(Element.prototype, 'scrollTop', 'set').mockImplementation(function (this: Element, value: number) {
      setScroll.call(this, this.classList.contains('library-reader') ? Math.min(maxScroll, value) : value);
    });
    const diagramResizes = new Set<() => void>();
    vi.stubGlobal('ResizeObserver', class {
      constructor(private notify: () => void) {}
      observe(element: Element) {
        if (element.hasAttribute('data-mermaid-source')) diagramResizes.add(this.notify);
      }
      disconnect() { diagramResizes.delete(this.notify); }
    });
    const text = [mermaid, '## Final section', 'After the diagram.'].join('\n\n');
    const view = render(<LibraryReader pageId="pg" text={text} loadPage={loadPage}
      heading={navigation === 'heading' ? 'doc-final-section' : undefined}
      initialScrollTop={navigation === 'Back' ? 120 : 0} />);
    const pane = reader(view.container);
    expect(pane.scrollTop).toBe(40);
    maxScroll = 200;
    act(() => diagramResizes.forEach(resize => resize()));
    expect(pane.scrollTop).toBe(120);

    fireEvent.pointerDown(pane);
    pane.scrollTop = 12;
    act(() => diagramResizes.forEach(resize => resize()));
    expect(pane.scrollTop).toBe(12);
  });

  it.each([
    { name: 'a unique diagram past a plain-code copy with its old context',
      before: [diagram, example], after: ['New lead.', appendix, example], expectedLine: 5 },
    { name: 'a removed diagram replaced by plain code in the same context',
      before: [diagram], after: ['New lead.', example], expectedLine: 3 },
    { name: 'the remaining copy when the old version had two identical diagrams',
      before: [diagram, appendix], after: ['New lead.', appendix], expectedLine: 3 },
    { name: 'two new diagram matches when the old context is gone',
      before: [diagram], after: ['New lead.', appendix, appendix], expectedLine: 3 },
  ])('resolves a saved reading position for $name', ({ before, after, expectedLine }) => {
    const show = (sections: string[]) => <LibraryReader pageId="pg" text={sections.join('\n\n')} loadPage={loadPage} />;
    const { container, rerender } = render(show(before));
    const view = reader(container);
    // The original diagram is at the top of a viewport that fits one block.
    view.scrollTop = 3 * 20;
    fireEvent.scroll(view);
    rerender(show(after));
    expect(view.scrollTop).toBe(expectedLine * 20);
  });

  /* Findings whose headings a new first finding renumbers. Each finding's
     text names its file, so it stays with the file whatever its number. */
  function findings(count: number, { renumbered = false, paragraphs = 1 } = {}): string[] {
    const out: string[] = [];
    for (let file = 1; file <= count; file += 1) {
      out.push(`## Finding ${renumbered ? file + 1 : file}`, '');
      out.push(`The planner reads file ${file} of the checkout again on every turn.`, '');
      if (paragraphs === 3) {
        out.push(`Keying the read of file ${file} by its hash removes the cost without changing what the planner sees.`, '');
        out.push(`File ${file} is read ${file * 3} times in a typical session, so the saving adds up.`, '');
      }
    }
    return out;
  }

  it('keeps the view where it is when a renumbering gave the heading at the top to another section', () => {
    const v3 = findings(12).join('\n');
    const { container, rerender } = render(<LibraryReader pageId="pg" text={v3} loadPage={loadPage} />);
    // "Finding 9", over file 9, sits at the top of the view.
    reader(container).scrollTop = 33 * 20;
    fireEvent.scroll(reader(container));
    /* Version 4 adds a six-line Finding 1, so "Finding 9" now heads file 8,
       on line 35, and no block in view keeps the text around it. */
    const v4 = ['## Finding 1', '', 'A new first finding about the cache.', '', 'It also covers the cache size.', '',
      ...findings(12, { renumbered: true })].join('\n');
    rerender(<LibraryReader pageId="pg" text={v4} loadPage={loadPage} />);
    expect(container.querySelector('[data-line="35"]')).toHaveTextContent('Finding 9');
    expect(reader(container).scrollTop).toBe(33 * 20);
  });

  it('keeps the place of the first block in view that keeps the text around it', () => {
    layOut(200);
    const v3 = findings(12, { paragraphs: 3 }).join('\n');
    const { container, rerender } = render(<LibraryReader pageId="pg" text={v3} loadPage={loadPage} />);
    /* "Finding 9" (line 65), its first paragraph and the one about its hash
       (line 69, 80px down) are in view. */
    reader(container).scrollTop = 65 * 20;
    fireEvent.scroll(reader(container));
    /* A new Finding 1 renumbers the rest: the heading and the first paragraph
       lose their context, and the hash paragraph keeps its own on line 73. */
    const v4 = ['## Finding 1', '', 'A new first finding about the cache.', '',
      ...findings(12, { renumbered: true, paragraphs: 3 })].join('\n');
    rerender(<LibraryReader pageId="pg" text={v4} loadPage={loadPage} />);
    const hash = container.querySelector('[data-line="73"]') as HTMLElement;
    expect(hash).toHaveTextContent('Keying the read of file 9 by its hash');
    expect(hash.getBoundingClientRect().top).toBe(80);
    const top = container.querySelector('[data-line="69"]') as HTMLElement;
    expect(top.getBoundingClientRect().top).toBe(0);
    expect(top).toHaveTextContent('Finding 10');
  });

  it('opens a new version at the line the host passes with it, not at the old place', () => {
    const { container, rerender } = render(<LibraryReader pageId="pg_find" text={PAGE} loadPage={loadPage} />);
    reader(container).scrollTop = 31 * 20;
    fireEvent.scroll(reader(container));
    rerender(<LibraryReader pageId="pg_find" text={`Two new lines.\n\n${PAGE}`} line={21} loadPage={loadPage} />);
    expect(container.querySelector('.library-reader-flash')?.getAttribute('data-line')).toBe('21');
    expect(reader(container).scrollTop).toBe(21 * 20);
  });

  it('opens at a new line the host passes', () => {
    const { container, rerender } = render(<LibraryReader pageId="pg_find" text={PAGE} loadPage={loadPage} />);
    rerender(<LibraryReader pageId="pg_find" text={PAGE} line={21} loadPage={loadPage} />);
    expect(container.querySelector('.library-reader-flash')?.getAttribute('data-line')).toBe('21');
  });

  it('finds the line only inside its own pane', () => {
    const { container } = render(
      <>
        <div data-testid="left"><LibraryReader pageId="pg_find" text={PAGE} loadPage={loadPage} /></div>
        <div data-testid="right"><LibraryReader pageId="pg_find" text={PAGE} loadPage={loadPage} /></div>
      </>,
    );
    fireEvent.click(within(screen.getByTestId('right')).getByText('to 45'));
    const lit = container.querySelectorAll('.library-reader-flash');
    expect(lit).toHaveLength(1);
    expect(screen.getByTestId('right').contains(lit[0])).toBe(true);
  });
});

describe('LibraryReader follows links to other pages', () => {
  it('loads another page through the host and opens it at its line', async () => {
    const spy = vi.fn(loadPage);
    const { container } = render(<LibraryReader pageId="pg_find" text={PAGE} loadPage={spy} />);
    await act(async () => { fireEvent.click(screen.getByText('other')); });
    expect(spy).toHaveBeenCalledWith('pg_other');
    expect(screen.getByText('Other body')).toBeInTheDocument();
    expect(container.querySelector('.library-reader-flash')?.getAttribute('data-line')).toBe('3');
  });

  it('loads through the newest loadPage the host passes', async () => {
    const first = vi.fn(loadPage);
    const second = vi.fn(loadPage);
    const { rerender } = render(<LibraryReader pageId="pg_find" text={PAGE} loadPage={first} />);
    rerender(<LibraryReader pageId="pg_find" text={PAGE} loadPage={second} />);
    await act(async () => { fireEvent.click(screen.getByText('other')); });
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith('pg_other');
    expect(screen.getByText('Other body')).toBeInTheDocument();
  });

  it('shows "Page not found" with the address for a page the host does not have', async () => {
    render(<LibraryReader pageId="pg_find" text={PAGE} loadPage={loadPage} />);
    await act(async () => { fireEvent.click(screen.getByText('unknown')); });
    const notice = screen.getByRole('alert');
    expect(notice).toHaveTextContent('Page not found');
    expect(notice).toHaveTextContent('library:pg_unknown');
    // The page stays.
    expect(screen.getByText('Paragraph on line 3.')).toBeInTheDocument();
    expect(openExternal).not.toHaveBeenCalled();
  });

  it('says it could not open a page the host failed to read, never that it is missing', async () => {
    render(<LibraryReader pageId="pg_find" text={PAGE} loadPage={loadPage} />);
    await act(async () => { fireEvent.click(screen.getByText('broken')); });
    const notice = screen.getByRole('alert');
    expect(notice).toHaveTextContent("Couldn't open this page");
    expect(notice).not.toHaveTextContent('Page not found');
  });

  it.each([true, false])('opens a link through the workspace and keeps this reader in place (%s)', async modified => {
    const open = vi.fn();
    const { container } = render(<LibraryReader pageId="pg_find" text={PAGE} loadPage={loadPage} onOpenPage={open} />);
    const source = reader(container);
    source.scrollTop = 130;
    await act(async () => { fireEvent.click(screen.getByText('other'), { metaKey: modified }); });
    expect(open).toHaveBeenCalledExactlyOnceWith({ pageId: 'pg_other', text: OTHER }, { line: 3, heading: undefined });
    expect(source.dataset.pageId).toBe('pg_find');
    expect(source.scrollTop).toBe(130);
  });

  it('ignores a slow workspace link after leaving the source tab', async () => {
    let complete!: (page: LibraryPageText) => void;
    const slow = () => new Promise<LibraryPageText>(resolve => { complete = resolve; });
    const open = vi.fn();
    const view = render(<LibraryReader pageId="pg_find" text={PAGE} loadPage={slow} onOpenPage={open} />);
    fireEvent.click(screen.getByText('other'), { metaKey: true });
    view.rerender(<LibraryReader pageId="pg_find" text={PAGE} loadPage={slow} onOpenPage={open} navigationActive={false} />);
    await act(async () => { complete({ pageId: 'pg_other', text: OTHER }); });
    expect(open).not.toHaveBeenCalled();
  });

  it('keeps only the answer to the last link clicked', async () => {
    let answerOther: (page: LibraryPageText | null) => void = () => {};
    const slow = (pageId: string) => (pageId === 'pg_other'
      ? new Promise<LibraryPageText | null>((resolve) => { answerOther = resolve; })
      : Promise.resolve(null));
    render(<LibraryReader pageId="pg_find" text={PAGE} loadPage={slow} />);
    fireEvent.click(screen.getByText('other'));
    await act(async () => { fireEvent.click(screen.getByText('unknown')); });
    await act(async () => { answerOther({ pageId: 'pg_other', text: OTHER }); });
    expect(screen.queryByText('Other body')).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent('library:pg_unknown');
  });

  it('drops the answer to a link once the host shows another page', async () => {
    let answerOther: (page: LibraryPageText | null) => void = () => {};
    const slow = (pageId: string) => (pageId === 'pg_other'
      ? new Promise<LibraryPageText | null>((resolve) => { answerOther = resolve; })
      : Promise.resolve(null));
    const { rerender } = render(<LibraryReader pageId="pg_find" text={PAGE} loadPage={slow} />);
    fireEvent.click(screen.getByText('other'));
    rerender(<LibraryReader pageId="pg_third" text={'Third page body.\n'} loadPage={slow} />);
    await act(async () => { answerOther({ pageId: 'pg_other', text: OTHER }); });
    expect(screen.queryByText('Other body')).toBeNull();
    expect(screen.getByText('Third page body.')).toBeInTheDocument();
  });

  it('names each page it shows to the host, and no page a link failed to show', async () => {
    const onShowPage = vi.fn();
    render(<LibraryReader pageId="pg_find" text={PAGE} loadPage={loadPage} onShowPage={onShowPage} />);
    expect(onShowPage.mock.calls).toEqual([['pg_find']]);
    for (const name of ['to 45', 'unknown', 'broken']) {
      await act(async () => { fireEvent.click(screen.getByText(name)); });
    }
    expect(onShowPage.mock.calls).toEqual([['pg_find']]);
    await act(async () => { fireEvent.click(screen.getByText('other')); });
    expect(onShowPage.mock.calls).toEqual([['pg_find'], ['pg_other']]);
  });

  it('stays on the page a link showed when the host passes a new version of its own page', async () => {
    const onShowPage = vi.fn();
    const { rerender } = render(<LibraryReader pageId="pg_find" text={PAGE} loadPage={loadPage} onShowPage={onShowPage} />);
    await act(async () => { fireEvent.click(screen.getByText('other')); });
    rerender(<LibraryReader pageId="pg_find" text={`${PAGE}\nA new last paragraph.\n`} loadPage={loadPage}
      onShowPage={onShowPage} />);
    expect(screen.getByText('Other body')).toBeInTheDocument();
    expect(screen.queryByText('A new last paragraph.')).toBeNull();
    expect(onShowPage.mock.calls).toEqual([['pg_find'], ['pg_other']]);
  });

  it('never hands a library: link to the OS', async () => {
    render(<LibraryReader pageId="pg_find" text={PAGE} loadPage={loadPage} />);
    for (const name of ['to 45', 'to end', 'to top', 'unknown', 'other']) {
      await act(async () => { fireEvent.click(screen.getByText(name)); });
    }
    expect(openExternal).not.toHaveBeenCalled();
  });
});

/* A notes folder's own Markdown links a heading by its slug, as GitHub does. */
describe('LibraryReader follows a heading link by its slug', () => {
  const SETUP = '# Setup\n\nRequirements.\n\n## Install\n\nRun the installer.\n';
  const README = '# Readme\n\n[Install it](setup.md#install) · [Gone](setup.md#gone) · [Below](#usage)\n\n## Usage\n\nRun it.\n';
  const loadRelativePage = (path: string) => Promise.resolve(path === 'setup.md' ? { pageId: 'pg_setup', text: SETUP } : null);

  it('opens a relative link at the heading it names, and an in-page one in place', async () => {
    const load = vi.fn(loadRelativePage);
    const { container } = render(<LibraryReader pageId="pg_readme" text={README} loadPage={loadPage} loadRelativePage={load} />);
    const pane = reader(container);
    fireEvent.click(screen.getByRole('button', { name: 'Below' }));
    expect(pane.scrollTop).toBe(5 * 20);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Install it' })); });
    expect(load).toHaveBeenCalledExactlyOnceWith('setup.md', 'pg_readme');
    expect(pane.dataset.pageId).toBe('pg_setup');
    expect(pane.scrollTop).toBe(5 * 20);
    expect(within(screen.getByRole('navigation')).getByRole('button', { name: 'Install' })).toHaveAttribute('aria-current', 'location');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('hands a workspace the heading a relative link names', async () => {
    const open = vi.fn();
    render(<LibraryReader pageId="pg_readme" text={README} loadPage={loadPage} loadRelativePage={loadRelativePage} onOpenPage={open} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Install it' })); });
    expect(open).toHaveBeenCalledExactlyOnceWith({ pageId: 'pg_setup', text: SETUP }, { line: undefined, heading: 'doc-install' });
  });

  it('opens the page at its top and says the section is not there for a heading it lacks', async () => {
    const { container } = render(<LibraryReader pageId="pg_readme" text={README} loadPage={loadPage} loadRelativePage={loadRelativePage} />);
    const pane = reader(container);
    pane.scrollTop = 60;
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Gone' })); });
    expect(pane.dataset.pageId).toBe('pg_setup');
    expect(screen.getByText('Run the installer.')).toBeInTheDocument();
    expect(pane.scrollTop).toBe(0);
    const notice = screen.getByRole('alert');
    expect(notice).toHaveTextContent('Section not found');
    expect(notice).toHaveTextContent('library:pg_setup#doc-gone');
  });

  /* A link that names a heading by its words, spaces and capitals included,
     as Obsidian writes it, opens the heading whose slug those words make. */
  const STEPS = '# Setup\n\nRequirements.\n\n## Install\n\nRun the installer.\n\n## Install steps\n\nOne, two.\n';
  const WORDS = '# Readme\n\n[Steps](setup.md#Install%20Steps) · [Install](setup.md#Install) · [Here](#Usage%20Notes)\n\n'
    + '## Usage notes\n\nRun it.\n';
  const loadSteps = (path: string) => Promise.resolve(path === 'setup.md' ? { pageId: 'pg_setup', text: STEPS } : null);

  it('opens a relative link that names a heading by its words, and an in-page one in place', async () => {
    for (const [name, line, heading] of [['Steps', 9, 'Install steps'], ['Install', 5, 'Install']] as const) {
      const view = render(<LibraryReader pageId="pg_readme" text={WORDS} loadPage={loadPage} loadRelativePage={loadSteps} />);
      const pane = reader(view.container);
      if (name === 'Steps') {
        fireEvent.click(screen.getByRole('button', { name: 'Here' }));
        expect(pane.scrollTop).toBe(5 * 20);
      }
      await act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
      expect(pane.dataset.pageId).toBe('pg_setup');
      expect(pane.scrollTop).toBe(line * 20);
      expect(within(screen.getByRole('navigation')).getByRole('button', { name: heading })).toHaveAttribute('aria-current', 'location');
      expect(screen.queryByRole('alert')).toBeNull();
      view.unmount();
    }
  });

  it('hands a workspace the slug of a heading a relative link names by its words', async () => {
    const open = vi.fn();
    render(<LibraryReader pageId="pg_readme" text={WORDS} loadPage={loadPage} loadRelativePage={loadSteps} onOpenPage={open} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Steps' })); });
    expect(open).toHaveBeenCalledExactlyOnceWith({ pageId: 'pg_setup', text: STEPS }, { line: undefined, heading: 'doc-install-steps' });
  });
});

/* rehype-slug gives "## Doc tools" the reader's id doc-doc-tools, and GitHub
   the slug doc-tools, so a Markdown link's #doc-tools names "Doc tools". */
describe('LibraryReader reads a Markdown link\'s doc- fragment as GitHub does', () => {
  const contents = () => within(screen.getByRole('navigation'));
  const BOTH = '# Guide\n\n[Tools link](#doc-tools) · [Reader id](library:pg_guide#doc-tools)\n\n'
    + '## Tools\n\nUse the tools.\n\n## Doc tools\n\nWrite the docs.\n';
  const TOOLS = '# Guide\n\n[Tools link](#doc-tools)\n\n## Tools\n\nUse the tools.\n';
  const SETUP = '# Setup\n\nRequirements.\n\n## Doc tools\n\nWrite the docs.\n';
  const README = '# Readme\n\n[Setup tools](setup.md#doc-tools) · [Reader id](library:pg_setup#doc-tools)\n';
  const loadSetup = (path: string) => Promise.resolve(path === 'setup.md' ? { pageId: 'pg_setup', text: SETUP } : null);
  const loadSetupById = (pageId: string) => Promise.resolve(pageId === 'pg_setup' ? { pageId, text: SETUP } : null);

  it('opens "Doc tools", not "Tools", from an in-page #doc-tools, and "Tools" from a library: address with #doc-tools', () => {
    const { container } = render(<LibraryReader pageId="pg_guide" text={BOTH} loadPage={loadPage} />);
    const pane = reader(container);
    fireEvent.click(screen.getByRole('button', { name: 'Tools link' }));
    expect(pane.scrollTop).toBe(9 * 20);
    expect(contents().getByRole('button', { name: 'Doc tools' })).toHaveAttribute('aria-current', 'location');
    fireEvent.click(screen.getByRole('button', { name: 'Reader id' }));
    expect(pane.scrollTop).toBe(5 * 20);
    expect(contents().getByRole('button', { name: 'Tools' })).toHaveAttribute('aria-current', 'location');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('opens "Doc tools" from a relative setup.md#doc-tools to a page with only that heading', async () => {
    const { container } = render(<LibraryReader pageId="pg_readme" text={README} loadPage={loadPage} loadRelativePage={loadSetup} />);
    const pane = reader(container);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Setup tools' })); });
    expect(pane.dataset.pageId).toBe('pg_setup');
    expect(pane.scrollTop).toBe(5 * 20);
    expect(contents().getByRole('button', { name: 'Doc tools' })).toHaveAttribute('aria-current', 'location');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('opens "Tools" through the reader\'s id as written on a page with only "Tools"', () => {
    const { container } = render(<LibraryReader pageId="pg_guide" text={TOOLS} loadPage={loadPage} />);
    const pane = reader(container);
    fireEvent.click(screen.getByRole('button', { name: 'Tools link' }));
    expect(pane.scrollTop).toBe(5 * 20);
    expect(contents().getByRole('button', { name: 'Tools' })).toHaveAttribute('aria-current', 'location');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('opens a host\'s heading, else its fallback, and says the section is not there when the page has neither', () => {
    const view = render(<LibraryReader pageId="pg_guide" text={TOOLS} loadPage={loadPage} heading="doc-doc-tools" fallbackHeading="doc-tools" />);
    const pane = reader(view.container);
    expect(pane.scrollTop).toBe(5 * 20);
    expect(screen.queryByRole('alert')).toBeNull();
    view.rerender(<LibraryReader pageId="pg_guide" text={TOOLS} loadPage={loadPage} heading="doc-doc-tools" />);
    expect(pane.scrollTop).toBe(0);
    const notice = screen.getByRole('alert');
    expect(notice).toHaveTextContent('Section not found');
    expect(notice).toHaveTextContent('library:pg_guide#doc-doc-tools');
  });

  it('keeps a library: address\'s #doc-tools as the reader\'s id, with no fallback to "Doc tools"', async () => {
    const { container } = render(<LibraryReader pageId="pg_readme" text={README} loadPage={loadSetupById} />);
    const pane = reader(container);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Reader id' })); });
    expect(pane.dataset.pageId).toBe('pg_setup');
    expect(pane.scrollTop).toBe(0);
    const notice = screen.getByRole('alert');
    expect(notice).toHaveTextContent('Section not found');
    expect(notice).toHaveTextContent('library:pg_setup#doc-tools');
  });

  it('hands a workspace both readings of a relative link\'s doc- fragment', async () => {
    const open = vi.fn();
    render(<LibraryReader pageId="pg_readme" text={README} loadPage={loadPage} loadRelativePage={loadSetup} onOpenPage={open} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Setup tools' })); });
    expect(open).toHaveBeenCalledExactlyOnceWith({ pageId: 'pg_setup', text: SETUP },
      { line: undefined, heading: 'doc-doc-tools', fallbackHeading: 'doc-tools' });
  });
});

describe('Library attachment navigation', () => {
  it('enables only the verified attachment of the page currently displayed', async () => {
    const text = '[report.pdf](project-file:report.pdf)\n\n[other](library:pg_other)\n';
    const linked = async () => ({
      pageId: 'pg_other', attachmentName: 'notes.pdf',
      text: '[not an attachment](project-file:report.pdf) [notes.pdf](project-file:notes.pdf)',
    });
    const { container } = render(<LibraryReader pageId="pg_initial" text={text} loadPage={linked} />);
    expect(screen.getByText('report.pdf').closest('button, a')).toBeNull();
    expect(container.querySelector('[data-project-file]')).toBeNull();
    await act(async () => { fireEvent.click(screen.getByText('other')); });
    expect(container.querySelector('[data-project-file="notes.pdf"]')).not.toBeNull();
    expect(screen.getByText('not an attachment').closest('button, a')).toBeNull();
    expect(container.querySelectorAll('[data-project-file]')).toHaveLength(1);
  });
});

describe('Library reader "Needs your word" items', () => {
  const FINDINGS = [
    '# Login flake', // 1
    '', // 2
    '## What I found', // 3
    '', // 4
    '- [q7] Mentioned outside the section.', // 5
    '', // 6
    '## Needs your word', // 7
    '', // 8
    '- [q1] Should part a wait for the session store fix?', // 9
    '- [q2] Is 100 runs on CI too slow for every PR?', // 10
    '  **Answer (user):** Yes, nightly only.', // 11
    '', // 12
    '```md', // 13
    '- [q3] A fenced example of the section.', // 14
    '```', // 15
    '', // 16
    '- [q04] A key with a leading zero.', // 17
    '', // 18
    '### Notes', // 19
    '', // 20
    '- [q5] Still in the section under a level-3 heading.', // 21
    '', // 22
    '## How I checked', // 23
    '', // 24
    '- [q6] After the section.', // 25
  ].join('\n');

  it('draws the section\'s items without their keys, and leaves fences and other sections as written', () => {
    const { container } = render(<LibraryReader pageId="pg_find" text={FINDINGS} loadPage={loadPage} />);
    const item = (line: number) => container.querySelector(`li[data-line="${line}"]`);
    expect(item(9)).toHaveTextContent(/^Should part a wait for the session store fix\?/);
    expect(item(10)?.textContent).toMatch(/^Is 100 runs on CI too slow for every PR\?/);
    expect(item(10)).toHaveTextContent('Answer (user): Yes, nightly only.');
    expect(item(21)).toHaveTextContent(/^Still in the section under a level-3 heading\./);
    expect(container.querySelector('pre, .anton-code-block')).toHaveTextContent('- [q3] A fenced example of the section.');
    expect(item(17)).toHaveTextContent('[q04] A key with a leading zero.');
    expect(item(5)).toHaveTextContent('[q7] Mentioned outside the section.');
    expect(item(25)).toHaveTextContent('[q6] After the section.');
  });

  it('draws the section as one box, with a dot per item that is amber while it waits, and the closing line as its note', () => {
    const page = [
      '## Needs your word', // 1
      '', // 2
      '- [q1] Should part a wait for the session store fix?', // 3
      '- [q2] Is 100 runs on CI too slow for every PR?', // 4
      '  **Answer (user):** Only on PRs that touch login.', // 5
      '', // 6
      'Each of these needs you in the Inbox, and your answer is written back here.', // 7
      '', // 8
      '## How I checked', // 9
      '', // 10
      'Each of these needs you in the Inbox, and your answer is written back here.', // 11
    ].join('\n');
    const { container } = render(<LibraryReader pageId="pg_find" text={page} loadPage={loadPage} />);
    const box = container.querySelector('[data-needs-word-section]') as HTMLElement;
    expect(box.querySelectorAll('li')).toHaveLength(2);
    expect(box.querySelector('li[data-line="3"]')).toHaveAttribute('data-needs-word', 'open');
    expect(box.querySelector('li[data-line="4"]')).toHaveAttribute('data-needs-word', 'closed');
    expect(box.querySelector('p[data-line="7"]')).toHaveAttribute('data-needs-word-note');
    expect(box.contains(container.querySelector('h2[data-line="1"]'))).toBe(false);
    expect(box.contains(container.querySelector('[data-line="11"]'))).toBe(false);
    expect(container.querySelector('p[data-line="11"]')).not.toHaveAttribute('data-needs-word-note');
    expect(container.querySelectorAll('[data-needs-word-section]')).toHaveLength(1);
  });

  it('marks a question after any list mark on shared findings alone, as a link or the host changes the page', async () => {
    const starred = '## Needs your word\n\n* [q1] One?\n\n[other](library:pg_other)\n';
    const linked = async () => ({ pageId: 'pg_other', text: '## Needs your word\n\n+ [q1] Two?\n', sharedFindings: true });
    const questions = () => [...container.querySelectorAll('[data-needs-word="open"]')].map(item => item.textContent?.match(/\w+\?/)?.[0]);
    const { container, rerender } = render(<LibraryReader pageId="pg_find" text={starred} loadPage={linked} />);
    expect(container.querySelector('li[data-line="3"]')).toHaveTextContent('[q1] One?');
    expect(questions()).toEqual([]);
    rerender(<LibraryReader pageId="pg_find" text={starred} sharedFindings loadPage={linked} />);
    expect(questions()).toEqual(['One?']);
    rerender(<LibraryReader pageId="pg_find" text={starred} loadPage={linked} />);
    expect(questions()).toEqual([]);
    await act(async () => { fireEvent.click(screen.getByText('other')); });
    expect(questions()).toEqual(['Two?']);
  });

  it('opens the page at an item\'s line', () => {
    const { container } = render(<LibraryReader pageId="pg_find" text={FINDINGS} line={10} loadPage={loadPage} />);
    const lit = container.querySelector('.library-reader-flash');
    expect(lit).toHaveAttribute('data-line', '10');
    expect(lit?.textContent).toMatch(/^Is 100 runs/);
  });

  it('counts only the first section, and none whose heading sits in a fence', () => {
    const fenced = '```\n## Needs your word\n\n- [q1] Inside the fence.\n```\n\n- [q2] Not in a section.\n';
    const { container, rerender } = render(<LibraryReader pageId="pg_find" text={fenced} loadPage={loadPage} />);
    expect(container.querySelector('li[data-line="7"]')).toHaveTextContent('[q2] Not in a section.');
    const twice = '## Needs your word\n\n- [q1] First.\n\n## Needs your word\n\n- [q2] Second.\n';
    rerender(<LibraryReader pageId="pg_find" text={twice} loadPage={loadPage} />);
    expect(container.querySelector('li[data-line="3"]')).toHaveTextContent(/^First\./);
    expect(container.querySelector('li[data-line="7"]')).toHaveTextContent('[q2] Second.');
  });

  it('hides a key the page also defines as a link, and draws a repeated key as written', () => {
    const page = [
      '## Needs your word', // 1
      '', // 2
      '- [q1] Should part a wait for the session store fix?', // 3
      '- [q1] A repeat of q1.', // 4
      '', // 5
      '[q1]: https://example.com/q1', // 6
    ].join('\n');
    const { container } = render(<LibraryReader pageId="pg_find" text={page} loadPage={loadPage} />);
    const item = container.querySelector('li[data-line="3"]');
    expect(item).toHaveTextContent(/^Should part a wait for the session store fix\?/);
    expect(item?.querySelector('a')).toBeNull();
    const repeat = container.querySelector('li[data-line="4"]');
    expect(repeat).not.toHaveAttribute('data-needs-word');
    expect(repeat?.querySelector('a')).toHaveTextContent('q1');
  });

  it("names each item's state to assistive tech, beside its dot, and leaves it out of the item's address", async () => {
    const page = [
      '## Needs your word', // 1
      '', // 2
      '- [q1] Should part a wait for the session store fix?', // 3
      '- [q2] Is 100 runs on CI too slow for every PR?', // 4
      '  **Answer (user):** Only on PRs that touch login.', // 5
    ].join('\n');
    const { container } = render(<LibraryReader pageId="pg_find" text={page} loadPage={loadPage} />);
    const hidden = (line: number) => Array.from(container.querySelectorAll(`li[data-line="${line}"] .sr-only`), node => node.textContent?.trim());
    expect(hidden(3)).toContain('Needs you');
    expect(hidden(4)).toContain('Answered');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Copy address to line 3' }));
    expect(await navigator.clipboard.readText()).toBe('[Should part a wait for the session store fix?](library:pg_find#L3)');
  });
});
