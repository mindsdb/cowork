import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';

// Keep the diagram on its source view while exercising its passage controls.
vi.mock('../../factory/library/mermaid/bundle', () => ({ loadMermaidBundle: () => new Promise(() => {}) }));
vi.mock('../../lib/skillsStore', () => ({ useSkillNames: () => new Set() }));
const openExternal = vi.hoisted(() => vi.fn());
vi.mock('../../../platform/host', async (importOriginal) => {
  const mod = await importOriginal();
  return { ...mod, host: { ...mod.host, openExternal, isWeb: false } };
});

import { MarkdownContent } from './MarkdownContent';
import { normalizeMathDelimiters } from './readerPipeline';
import { isProjectFileHref, parseProjectFileHref, ProjectFileLinkContext, libraryMarkdownAddress, parseLibraryHref, parseRelativeLibraryHref } from './markdownReader';
import * as clipboard from '../../lib/clipboard';

beforeEach(() => openExternal.mockClear());

/* A page with one block of each kind. Every `data-line` the reader sets must
   point at the file line where that block starts, below a display formula on
   its own line, which the chat's math rewrite turns into five lines. */
const PAGE = [
  '\\[x\\]', //                     1  display formula on its own line (inline math in a paragraph)
  '',
  '# Heading one', //               3
  '',
  '## Heading two', //              5
  '### Heading three', //           6
  '#### Heading four', //           7
  '##### Heading five', //          8
  '###### Heading six', //          9
  '',
  'A paragraph with \\(y\\) and $z$ inline,', // 11
  'continued on a second line.',
  '',
  '- first item', //                14
  '- second item', //               15
  '  - nested item', //             16
  '',
  '1. ordered item', //             18
  '',
  '> a quote', //                   20
  '> on two lines',
  '',
  '| a | b |', //                   23
  '| - | - |',
  '| 1 | 2 |',
  '',
  '```js', //                       27  code block with a language
  'const a = 1;',
  '```',
  '',
  '```', //                         31  code block without one
  'plain text',
  '```',
  '',
  '$$', //                          35  display math block
  'e = mc^2',
  '$$',
  '',
  'Last paragraph.', //             39
  '',
].join('\n');

const EXPECTED = [
  ['p', 1], ['h1', 3], ['h2', 5], ['h3', 6], ['h4', 7], ['h5', 8], ['h6', 9],
  ['p', 11], ['li', 14], ['li', 15], ['li', 16], ['li', 18], ['blockquote', 20],
  ['table', 23], ['div', 27], ['div', 31], ['div', 35], ['p', 39],
];

function lines(container) {
  return [...container.querySelectorAll('[data-line]')].map((el) => [
    el.tagName.toLowerCase(),
    Number(el.getAttribute('data-line')),
  ]);
}

describe('the reader sets data-line from the file', () => {
  it('puts the file line on every block kind, below a display formula', () => {
    const { container } = render(<MarkdownContent text={PAGE} reader />);
    // Paragraphs inside list items, the quote and the table cells carry their
    // own lines too; keep the blocks the fixture names.
    const got = lines(container).filter(([tag, line]) => EXPECTED.some(([t, l]) => t === tag && l === line));
    expect(got).toEqual(EXPECTED);
    for (const [, line] of lines(container)) {
      expect(PAGE.split('\n')[line - 1].trim()).not.toBe('');
    }
  });

  it('sets the line on the code card wrapper, with and without a language', () => {
    const { container } = render(<MarkdownContent text={PAGE} reader />);
    const cards = [...container.querySelectorAll('.anton-code-block')];
    expect(cards.map((c) => c.getAttribute('data-line'))).toEqual(['27', '31']);
    expect(container.querySelector('pre[data-line]')).toBeNull();
  });

  it('still renders each formula, inline and display', () => {
    const { container } = render(<MarkdownContent text={PAGE} reader />);
    // \[x\], \(y\), $z$ and the $$ block: four KaTeX renders.
    expect(container.querySelectorAll('.katex').length).toBe(4);
    expect(container.querySelector('[data-line="35"] .katex-display')).not.toBeNull();
  });

  it('counts lines the same in a file saved with CRLF line endings', () => {
    const { container } = render(<MarkdownContent text={PAGE.replace(/\n/g, '\r\n')} reader />);
    const got = lines(container).filter(([tag, line]) => EXPECTED.some(([t, l]) => t === tag && l === line));
    expect(got).toEqual(EXPECTED);
  });

  it('puts a block inside a list item or a quote on its own line', () => {
    const text = '- item\n\n  ```sh\n  ls\n  ```\n\n> outer\n>\n> > inner quote\n';
    const { container } = render(<MarkdownContent text={text} reader />);
    expect(container.querySelector('.anton-code-block').getAttribute('data-line')).toBe('3');
    expect(container.querySelectorAll('blockquote')[1].getAttribute('data-line')).toBe('9');
  });

  it('cannot be set by the page: a typed data-line is dropped as raw HTML', () => {
    const { container } = render(
      <MarkdownContent text={'<p data-line="999">fake</p>\n\nreal'} reader />,
    );
    expect(container.querySelector('[data-line="999"]')).toBeNull();
    expect(container.querySelector('p[data-line="3"]')).not.toBeNull();
  });
});

describe('keepLines math', () => {
  const samples = [
    '\\[x\\]\n\ntext',
    'a \\[x\\] in a line\n\nb',
    '\\[\n  x = 1\n\\]\n\nafter',
    'inline \\(a\\) and $b$ and $5 cost\n\nnext',
    '```\n\\[not math\\]\n```\n\\[y\\]',
  ];

  it('moves no text to another line', () => {
    for (const text of samples) {
      const out = normalizeMathDelimiters(text, { keepLines: true });
      expect(out.split('\n').length).toBe(text.split('\n').length);
      expect(out.split('\n').map((l) => l.length === 0)).toEqual(text.split('\n').map((l) => l.length === 0));
    }
  });

  it('turns each delimiter into $$ and leaves code alone', () => {
    expect(normalizeMathDelimiters('\\[x\\]', { keepLines: true })).toBe('$$x$$');
    expect(normalizeMathDelimiters('\\[\n x\n\\]', { keepLines: true })).toBe('$$\n x\n$$');
    expect(normalizeMathDelimiters('see \\(a\\) and $b$', { keepLines: true })).toBe('see $$a$$ and $$b$$');
    expect(normalizeMathDelimiters('`\\(a\\)` costs $5', { keepLines: true })).toBe('`\\(a\\)` costs $5');
  });

  it('leaves the chat rewrite as it was', () => {
    expect(normalizeMathDelimiters('\\[ x=1 \\]')).toBe('\n\n$$\nx=1\n$$\n\n');
  });

  // A `$$` that starts a line opens a display block, which closes only on a
  // line holding nothing but `$$`. A swap in any of these layouts would turn
  // the rest of the page into one broken formula, so each stays as written.
  const LAYOUTS = {
    'text after the closing delimiter': '\\[\nx = 1\n\\] where x is one.',
    'text before the opening delimiter': 'Lead text \\[\nx = 1\n\\]',
    'a body on the opening line': '\\[x = 1\n\\]',
    'a body on the closing line': '\\[\nx = 1\\]',
    'a body on both lines': '\\[x = 1 \\\\\ny = 2\\]',
    'a list item': '- item \\[\n  x = 1\n  \\]',
    'an inline formula whose closer starts a line': 'Text \\(x = 1 +\n\\) more text.',
  };

  it.each(Object.entries(LAYOUTS))('keeps the rest of the page after %s', (_name, formula) => {
    const lines = formula.split('\n').length;
    const text = `${formula}\n\nNext paragraph.\n\n## Later heading\n`;
    const { container } = render(<MarkdownContent text={text} reader />);
    expect(container.querySelector('.katex-error')).toBeNull();
    expect(container.textContent).toContain('x = 1');
    expect(container.textContent).not.toContain('$$');
    expect(container.querySelector(`p[data-line="${lines + 2}"]`)?.textContent).toBe('Next paragraph.');
    expect(container.querySelector(`h2[data-line="${lines + 4}"]`)?.textContent).toBe('Later heading');
  });

  it('renders a formula on lines of its own, in a list or a quote, or inside a line of text', () => {
    const formulas = [
      '\\[\nx = 1\n\\]',
      '- \\[x = 1\\]',
      '- \\[\n  x = 1\n  \\]',
      '> \\[\n> x = 1\n> \\]',
      'Text \\(a +\nb\\) more text.',
    ];
    for (const formula of formulas) {
      const { container, unmount } = render(<MarkdownContent text={formula} reader />);
      expect(container.querySelectorAll('.katex')).toHaveLength(1);
      expect(container.querySelector('.katex-error')).toBeNull();
      unmount();
    }
  });

  it('leaves a bracket pair in the middle of a sentence as written', () => {
    expect(normalizeMathDelimiters('a \\[x\\] b', { keepLines: true })).toBe('a \\[x\\] b');
    const { container } = render(
      <MarkdownContent text={'Fill in \\[VERIFY\\] before sending.\n\nBack (⌘\\[) and Forward (⌘\\]) move between pages.'} reader />,
    );
    expect(container.querySelector('.katex')).toBeNull();
    expect([...container.querySelectorAll('p')].map((p) => p.textContent)).toEqual([
      'Fill in [VERIFY] before sending.',
      'Back (⌘[) and Forward (⌘]) move between pages.',
    ]);
  });
});

describe('the reader runs nothing a page holds', () => {
  const PROBE = [
    '```chartjs',
    "{type:'bar', data:(document.title='ran', {labels:[], datasets:[]})}",
    '```',
    '',
    '```data-vault-form',
    '{"form_id": "f1", "fields": []}',
    '```',
    '',
    '<script>document.title = "ran"</script>',
    '',
    '<div onclick="alert(1)">html block</div>',
    '',
    '![probe](http://127.0.0.1:26866/api/v1/health) and ![](http://x/y.png)',
  ].join('\n');

  it('shows chart and form fences as code, drops HTML and, with no page images, shows images as alt text', () => {
    document.title = 'before';
    const { container } = render(<MarkdownContent text={PROBE} reader />);
    expect(document.title).toBe('before');
    const cards = [...container.querySelectorAll('.anton-code-block')];
    expect(cards).toHaveLength(2);
    expect(cards[0].textContent).toContain("document.title='ran'");
    expect(cards[1].textContent).toContain('"form_id"');
    expect(container.querySelector('[data-chart-block]')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('[onclick]')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    const alt = container.querySelector('.library-reader-image-alt');
    expect(alt.textContent).toBe('probe');
    expect(alt.getAttribute('role')).toBe('img');
  });
});

describe('library: links', () => {
  const LINKS = '[at 45](library:pg_abc#L45) [bare](library:pg_abc) [web](https://example.com) [bad](library:pg_abc#two%20words)';

  it('in the reader, hands each link to the handler and never to the OS', () => {
    const onLibraryLink = vi.fn();
    render(<MarkdownContent text={LINKS} reader onLibraryLink={onLibraryLink} />);
    fireEvent.click(screen.getByText('at 45'));
    fireEvent.click(screen.getByText('bare'));
    expect(onLibraryLink.mock.calls).toEqual([['library:pg_abc#L45'], ['library:pg_abc']]);
    expect(screen.getByText('bad').closest('button')).toBeNull();
    fireEvent.click(screen.getByText('bad'));
    expect(openExternal).not.toHaveBeenCalled();
    // An ordinary web link still opens through the host bridge.
    fireEvent.click(screen.getByText('web'));
    expect(openExternal).toHaveBeenCalledWith('https://example.com');
  });

  it('keeps each link mounted, and calls the newest handler, when the handler changes', () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = render(<MarkdownContent text={LINKS} reader onLibraryLink={first} />);
    const button = screen.getByText('at 45').closest('button');
    button.focus();
    rerender(<MarkdownContent text={LINKS} reader onLibraryLink={second} />);
    expect(screen.getByText('at 45').closest('button')).toBe(button);
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith('library:pg_abc#L45');
  });

  it('with no handler, shows a library: link as inert text', () => {
    render(<MarkdownContent text={LINKS} reader />);
    fireEvent.click(screen.getByText('at 45'));
    expect(screen.getByText('at 45').closest('button, a')).toBeNull();
    expect(openExternal).not.toHaveBeenCalled();
  });

  it('in chat, shows a library: link as inert text', () => {
    render(<MarkdownContent text={LINKS} isAssistant />);
    fireEvent.click(screen.getByText('at 45'));
    expect(screen.getByText('at 45').closest('button, a')).toBeNull();
    expect(openExternal).not.toHaveBeenCalled();
  });

  it('parses an address and its line', () => {
    expect(parseLibraryHref('library:pg_abc#L45')).toEqual({ pageId: 'pg_abc', line: 45 });
    expect(parseLibraryHref('library:pg_abc')).toEqual({ pageId: 'pg_abc', line: null });
    expect(parseLibraryHref('library:pg_abc#L0')).toEqual({ pageId: 'pg_abc', line: null });
    expect(parseLibraryHref('library:pg_abc#doc-cause')).toEqual({ pageId: 'pg_abc', line: null, heading: 'doc-cause' });
    expect(parseLibraryHref('library:../x')).toBeNull();
    expect(parseLibraryHref('https://x')).toBeNull();
  });
});

describe('Library passage addresses', () => {
  it('generates reader ids after sanitizing across six heading levels and restarts numbering for each page', () => {
    const text = '# Cause\n## Cause\n### **Cause**\n#### Résumé\n##### 📌\n###### End\n\n<h2 id="author">HTML</h2>';
    const check = (container) => {
      expect([...container.querySelectorAll('h1,h2,h3,h4,h5,h6')].map(h => h.id)).toEqual([
        'doc-cause', 'doc-cause-1', 'doc-cause-2', 'doc-résumé', 'doc-', 'doc-end',
      ]);
      expect(container.querySelector('#author, #user-content-author')).toBeNull();
      expect(container.querySelector('h3')).toHaveAttribute('data-heading-label', 'Cause');
      expect(container.querySelector('[data-copy-heading="doc-cause"]')).toHaveAccessibleName('Copy address to Cause, line 1');
      expect(container.querySelector('[data-copy-heading="doc-cause-1"]')).toHaveAccessibleName('Copy address to Cause, line 2');
    };
    check(render(<MarkdownContent reader readerPageId="pg_a" text={text} />).container);
    check(render(<MarkdownContent reader readerPageId="pg_b" text={text} />).container);
  });

  it('places a line address beside every addressable block, and a Copy address chip after every heading', () => {
    const { container } = render(<MarkdownContent text={PAGE} reader readerPageId="pg_a" />);
    const lines = [...container.querySelectorAll('[data-line]:not(h1, h2, h3, h4, h5, h6)')].map(el => Number(el.dataset.line));
    const chips = [...container.querySelectorAll('button[data-copy-line]')].map(el => Number(el.dataset.copyLine));
    expect(chips.sort((a, b) => a - b)).toEqual(lines.sort((a, b) => a - b));
    const headingChips = [...container.querySelectorAll('button[data-copy-heading]')];
    expect(headingChips).toHaveLength(6);
    for (const chip of headingChips) {
      expect(chip).toHaveTextContent('Copy address');
      const passage = chip.closest('.library-passage');
      expect(passage).toHaveClass('library-passage-heading');
      expect(passage.querySelector('[data-copy-line]')).toBeNull();
      expect(passage.firstElementChild.tagName).toMatch(/^H[1-6]$/);
    }
    expect(container.querySelectorAll('.anton-code-block button[data-copy-code]')).toHaveLength(2);
    expect(container.querySelector('button button, a button, h1 button, table > button, ul > div, ol > div')).toBeNull();
  });

  it('offers only a line address for a footnote definition with a generated list-item id', () => {
    const { container } = render(<MarkdownContent reader readerPageId="pg_a"
      text={'# Report\n\nExample[^1].\n\n[^1]: Source'} />);
    const definition = container.querySelector('section[data-footnotes] li[id]');
    expect(definition.querySelector('[data-copy-line]')).not.toBeNull();
    expect(definition.querySelector('[data-copy-heading]')).toBeNull();
    expect(container.querySelectorAll('[data-copy-heading]')).toHaveLength(1);
  });

  it('copies a nested Mermaid fence using its opening line and diagram source label', async () => {
    const copy = vi.spyOn(clipboard, 'copyText').mockResolvedValue(true);
    try {
      const text = ['- Release', '', '  > Diagram:', '  >', '  > ```mermaid', '  > flowchart LR',
        '  > Draft --> Publish', '  > ```'].join('\n');
      const { container } = render(<MarkdownContent reader readerPageId="pg_a" text={text} />);
      const diagram = container.querySelector('li blockquote [data-mermaid-source]');
      expect(diagram).toHaveAttribute('data-line', '5');
      const passage = diagram.closest('.library-passage');
      await act(async () => { fireEvent.click(passage.querySelector('[data-copy-line="5"]')); });
      expect(copy).toHaveBeenCalledExactlyOnceWith('[flowchart LR](library:pg_a#L5)');
    } finally {
      copy.mockRestore();
    }
  });

  it('opens the exact Markdown copied from a Unicode heading and a line with literal Markdown characters', async () => {
    const copy = vi.spyOn(clipboard, 'copyText').mockResolvedValue(true);
    try {
      const { container, rerender } = render(<MarkdownContent reader readerPageId="pg_a"
        text={'### Résumé [notes]\n\nQuoted \\*text\\* &amp; [brackets].'} />);
      await act(async () => { fireEvent.click(container.querySelector('[data-copy-heading]')); });
      await act(async () => { fireEvent.click(container.querySelector('[data-copy-line="3"]')); });
      const copied = copy.mock.calls.map(([value]) => value);
      expect(copied).toEqual([
        '[Résumé \\[notes\\]](library:pg_a#doc-résumé-notes)',
        '[Quoted \\*text\\* \\& \\[brackets\\].](library:pg_a#L3)',
      ]);
      const open = vi.fn();
      rerender(<MarkdownContent reader readerPageId="pg_b" onLibraryLink={open} text={copied.join('\n\n')} />);
      fireEvent.click(screen.getByRole('button', { name: 'Résumé [notes]' }));
      fireEvent.click(screen.getByRole('button', { name: 'Quoted *text* & [brackets].' }));
      expect(open.mock.calls.map(([href]) => parseLibraryHref(href))).toEqual([
        { pageId: 'pg_a', line: null, heading: 'doc-résumé-notes' },
        { pageId: 'pg_a', line: 3 },
      ]);
      expect(openExternal).not.toHaveBeenCalled();
    } finally {
      copy.mockRestore();
    }
  });

  it('uses the current reader for local and relative destinations and leaves ordinary external links on their own path', () => {
    const open = vi.fn();
    const page = '../plans/2026-12-03-p-pg_0123456789abcdef0123456789abcdef.md#doc-fix';
    /* A Markdown file in a project's own Library folder keeps its own name,
       with no page id in it. */
    const note = '../design/Session%20store.md#L2';
    const text = `[here](#doc-) [line](#L4) [page](${page}) [note](${note}) [file](../notes/run.txt) [web](https://example.com)`;
    render(<MarkdownContent reader readerPageId="pg_a" onLibraryLink={open} text={text} />);
    for (const label of ['here', 'line', 'page', 'note', 'file', 'web']) fireEvent.click(screen.getByText(label));
    // Only a Markdown file opens from a relative link, so any other file is inert text.
    expect(screen.getByText('file').closest('button')).toBeNull();
    expect(open.mock.calls).toEqual([['#doc-'], ['#L4'], [page], [note]]);
    expect(openExternal.mock.calls).toEqual([['https://example.com']]);
    expect(parseLibraryHref('#doc-', 'pg_a')).toEqual({ pageId: 'pg_a', line: null, heading: 'doc-doc-', fallbackHeading: 'doc-' });
    expect(parseRelativeLibraryHref('../plans/My%20plan.md#doc-r%C3%A9sum%C3%A9')).toEqual({
      path: '../plans/My%20plan.md', line: null, heading: 'doc-doc-résumé', fallbackHeading: 'doc-résumé',
    });
    expect(parseLibraryHref('library:pg_a#doc-%FF')).toBeNull();
    for (const href of ['javascript:bad', '//example.com', '/outside.md', '#bad', 'library:x']) {
      expect(parseRelativeLibraryHref(href)).toBeNull();
    }
    expect(libraryMarkdownAddress('pg_a', 'Page title')).toBe('[Page title](library:pg_a)');
  });

  it('opens a heading link to its own page or a relative file, and keeps a footnote\'s links inert', () => {
    const open = vi.fn();
    const { container } = render(<MarkdownContent reader readerPageId="pg_a" onLibraryLink={open}
      text={'# Install\n\nSee [here](#install), [setup](setup.md#install) and a note[^1].\n\n[^1]: Source.'} />);
    fireEvent.click(screen.getByText('here'));
    fireEvent.click(screen.getByText('setup'));
    expect(open.mock.calls).toEqual([['#install'], ['setup.md#install']]);
    /* A footnote's links name GFM's generated ids, which no heading has. */
    const reference = container.querySelector('sup');
    const back = screen.getByText('↩');
    expect(reference).toHaveTextContent('1');
    for (const link of [reference.firstElementChild, back]) {
      expect(link.closest('button, a')).toBeNull();
      fireEvent.click(link);
    }
    expect(open).toHaveBeenCalledTimes(2);
  });

  it('keeps literal math delimiters from a code passage as the pasted link label', () => {
    const label = String.raw`Use $name$ or \(name\) in the template`;
    const { container } = render(<MarkdownContent reader readerPageId="pg_a" onLibraryLink={vi.fn()}
      text={libraryMarkdownAddress('pg_a', label, 'L3')} />);
    expect(screen.getByRole('button', { name: label })).toHaveAttribute('data-library-href', 'library:pg_a#L3');
    expect(container.querySelector('.katex')).toBeNull();
  });

  it('keeps caret-prefixed heading, line and page labels when the paste destination defines a matching footnote', async () => {
    const copy = vi.spyOn(clipboard, 'copyText').mockResolvedValue(true);
    try {
      const { container, rerender } = render(<MarkdownContent reader readerPageId="pg_a" text={'# ^Apple\n\n^Apple'} />);
      await act(async () => { fireEvent.click(container.querySelector('[data-copy-heading]')); });
      await act(async () => { fireEvent.click(container.querySelector('[data-copy-line="3"]')); });
      const addresses = [...copy.mock.calls.map(([value]) => value), libraryMarkdownAddress('pg_a', '^Apple')];
      const open = vi.fn();
      rerender(<MarkdownContent reader readerPageId="pg_b" onLibraryLink={open}
        text={[...addresses, '[^Apple]: A footnote'].join('\n\n')} />);
      const links = screen.getAllByRole('button', { name: '^Apple', exact: true });
      for (const link of links) fireEvent.click(link);
      expect(open.mock.calls).toEqual([['library:pg_a#doc-apple'], ['library:pg_a#L3'], ['library:pg_a']]);
    } finally {
      copy.mockRestore();
    }
  });

  it('copies inline and display formulas using their TeX source once', async () => {
    const copy = vi.spyOn(clipboard, 'copyText').mockResolvedValue(true);
    try {
      const { container } = render(<MarkdownContent reader readerPageId="pg_a"
        text={'Cost grows as $$n^2$$ units.\n\n$$\nx+y\n$$'} />);
      expect(container.querySelectorAll('.katex')).toHaveLength(2);
      await act(async () => { fireEvent.click(container.querySelector('[data-copy-line="1"]')); });
      await act(async () => { fireEvent.click(container.querySelector('[data-copy-line="3"]')); });
      expect(copy.mock.calls).toEqual([
        ['[Cost grows as n^2 units.](library:pg_a#L1)'],
        ['[x+y](library:pg_a#L3)'],
      ]);
    } finally {
      copy.mockRestore();
    }
  });
});

describe('project-file: links', () => {
  const FILES = [
    '[report](project-file:ci%20flake%20%281%29.pdf)',
    '[up](project-file:..)',
    '[nested](project-file:a%2Fb.pdf)',
    '[hidden](project-file:.hidden)',
    '[broken](project-file:%E0%A4%A)',
  ].join(' ');

  /* A renderer like the reader's: each card is a button for the file it names. */
  const fileRenderer = (onOpen) => ({ name }) => (
    <button type="button" data-file-card={name} onClick={() => onOpen(name)}>{name}</button>
  );

  it('parses a percent-encoded file name', () => {
    expect(parseProjectFileHref('project-file:ci-flake-report.pdf')).toEqual({ name: 'ci-flake-report.pdf' });
    expect(parseProjectFileHref('project-file:ci%20flake%20%281%29.pdf')).toEqual({ name: 'ci flake (1).pdf' });
    expect(parseProjectFileHref(`project-file:${encodeURIComponent('résumé 2026.pdf')}`)).toEqual({ name: 'résumé 2026.pdf' });
    expect(isProjectFileHref('project-file:ci-flake-report.pdf')).toBe(true);
    expect(isProjectFileHref('library:pg_abc')).toBe(false);
  });

  it('refuses anything but a plain file name at the project root', () => {
    for (const href of [
      'project-file:', 'project-file:.', 'project-file:..', 'project-file:%2E%2E',
      'project-file:a/b', 'project-file:a%2Fb', 'project-file:..%2Fsecrets', 'project-file:a%5Cb', 'project-file:a\\b',
      'project-file:a%00b', 'project-file:.hidden', 'project-file:%E0%A4%A',
      'library:pg_abc', 'file:///etc/passwd', null, 42,
    ]) {
      expect(parseProjectFileHref(href)).toBeNull();
    }
  });

  it('in the reader, hands a file link to the renderer the host provides, and never to the OS', () => {
    const onOpen = vi.fn();
    const { container } = render(
      <ProjectFileLinkContext.Provider value={fileRenderer(onOpen)}>
        <MarkdownContent text={FILES} reader />
      </ProjectFileLinkContext.Provider>,
    );
    fireEvent.click(container.querySelector('[data-file-card]'));
    expect(onOpen).toHaveBeenCalledWith('ci flake (1).pdf');
    for (const text of ['up', 'nested', 'hidden', 'broken']) {
      expect(screen.getByText(text).closest('button, a')).toBeNull();
      fireEvent.click(screen.getByText(text));
    }
    expect(container.querySelectorAll('[data-file-card]')).toHaveLength(1);
    expect(container.querySelector('a')).toBeNull();
    expect(openExternal).not.toHaveBeenCalled();
  });

  it('keeps each card mounted, and calls the newest renderer, when the renderer changes', () => {
    const first = vi.fn();
    const second = vi.fn();
    const { container, rerender } = render(
      <ProjectFileLinkContext.Provider value={fileRenderer(first)}>
        <MarkdownContent text={FILES} reader />
      </ProjectFileLinkContext.Provider>,
    );
    const card = container.querySelector('[data-file-card]');
    card.focus();
    rerender(
      <ProjectFileLinkContext.Provider value={fileRenderer(second)}>
        <MarkdownContent text={FILES} reader />
      </ProjectFileLinkContext.Provider>,
    );
    expect(container.querySelector('[data-file-card]')).toBe(card);
    expect(document.activeElement).toBe(card);
    fireEvent.click(card);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith('ci flake (1).pdf');
  });

  it('with no renderer, shows a file link as inert text', () => {
    const { container } = render(<MarkdownContent text={FILES} reader />);
    fireEvent.click(screen.getByText('report'));
    expect(screen.getByText('report').closest('button, a')).toBeNull();
    expect(container.querySelector('a')).toBeNull();
    expect(openExternal).not.toHaveBeenCalled();
  });

  it('outside the reader, hands a file link to the renderer the view provides', () => {
    const onOpen = vi.fn();
    const { container } = render(
      <ProjectFileLinkContext.Provider value={fileRenderer(onOpen)}>
        <MarkdownContent text={FILES} enableCharts={false} enableForms={false} />
      </ProjectFileLinkContext.Provider>,
    );
    fireEvent.click(container.querySelector('[data-file-card]'));
    expect(onOpen).toHaveBeenCalledWith('ci flake (1).pdf');
    expect(container.querySelectorAll('[data-file-card]')).toHaveLength(1);
    expect(container.querySelector('a')).toBeNull();
    expect(openExternal).not.toHaveBeenCalled();
  });

  it('in chat, which provides no renderer, shows a file link as inert text', () => {
    const { container } = render(<MarkdownContent text={FILES} isAssistant />);
    fireEvent.click(screen.getByText('report'));
    expect(screen.getByText('report').closest('button, a')).toBeNull();
    expect(container.querySelector('a')).toBeNull();
    expect(openExternal).not.toHaveBeenCalled();
  });
});

describe('every other view renders as today', () => {
  it('sets no data-line without the reader', () => {
    for (const props of [{}, { isAssistant: true }, { variant: 'user', enableForms: false, enableCharts: false }, { dense: true }]) {
      const { container, unmount } = render(<MarkdownContent text={PAGE} {...props} />);
      expect(container.querySelector('[data-line]')).toBeNull();
      expect(container.querySelector('h1[id], h2[id], [data-copy-heading], [data-copy-line]')).toBeNull();
      unmount();
    }
  });
});
