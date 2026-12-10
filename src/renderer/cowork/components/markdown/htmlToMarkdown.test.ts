import { describe, expect, it } from 'vitest';

import { htmlToMarkdown } from './htmlToMarkdown';

/* Google Docs' clipboard HTML, as Chrome writes it: a <b> wrapper that is
   not bold, paragraphs of styled spans, and flat lists whose items carry
   aria-level. */
const DOCS_SPAN =
  'font-size:11pt;font-family:Arial,sans-serif;color:#000000;background-color:transparent;font-weight:400;' +
  'font-style:normal;font-variant:normal;text-decoration:none;vertical-align:baseline;white-space:pre;' +
  'white-space:pre-wrap;';
const DOCS_BOLD_SPAN = DOCS_SPAN.replace('font-weight:400', 'font-weight:700');
const DOCS_LINK_SPAN =
  'font-size:11pt;font-family:Arial,sans-serif;color:#1155cc;background-color:transparent;font-weight:400;' +
  'font-style:normal;font-variant:normal;text-decoration:underline;-webkit-text-decoration-skip:none;' +
  'text-decoration-skip-ink:none;vertical-align:baseline;white-space:pre;white-space:pre-wrap;';
const DOCS_PARAGRAPH = 'line-height:1.38;margin-top:0pt;margin-bottom:0pt;';
const DOCS_LIST = 'margin-top:0;margin-bottom:0;padding-inline-start:48px;';

function docsItem(level: number, listStyle: string, text: string): string {
  const style =
    `list-style-type:${listStyle};font-size:11pt;font-family:Arial,sans-serif;color:#000000;` +
    'background-color:transparent;font-weight:400;font-style:normal;font-variant:normal;text-decoration:none;' +
    'vertical-align:baseline;white-space:pre;';
  return (
    `<li dir="ltr" style="${style}" aria-level="${level}">` +
    `<p dir="ltr" style="${DOCS_PARAGRAPH}" role="presentation"><span style="${DOCS_SPAN}">${text}</span></p></li>`
  );
}

function googleDoc(body: string): string {
  return (
    '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1a2b3c4d-7fff-5e6f-8a9b-0c1d2e3f4a5b">' +
    `${body}</b>`
  );
}

const DOCS_PASTE = googleDoc(
  `<p dir="ltr" style="${DOCS_PARAGRAPH}">` +
    `<span style="${DOCS_SPAN}">Read the </span>` +
    `<span style="${DOCS_BOLD_SPAN}">word</span>` +
    `<span style="${DOCS_SPAN}"> in </span>` +
    `<a href="https://docs.mindsdb.com" style="text-decoration:none;"><span style="${DOCS_LINK_SPAN}">the MindsDB docs</span></a>` +
    `<span style="${DOCS_SPAN}">.</span></p>` +
    '<br>' +
    `<ul style="${DOCS_LIST}">` +
    docsItem(1, 'disc', 'First') +
    docsItem(2, 'circle', 'Nested') +
    docsItem(1, 'disc', 'Second') +
    '</ul>',
);

const DOCS_MARKDOWN = [
  'Read the **word** in [the MindsDB docs](https://docs.mindsdb.com).',
  '',
  '- First',
  '  - Nested',
  '- Second',
].join('\n');

describe('htmlToMarkdown from Google Docs', () => {
  it('writes the bold word, the link and a two-level bulleted list', () => {
    const markdown = htmlToMarkdown(DOCS_PASTE, '\n');
    expect(markdown).toBe(DOCS_MARKDOWN);
    expect(markdown).toContain('**word**');
    expect(markdown).toContain('](https://docs.mindsdb.com)');
    expect(markdown).toContain('\n  - Nested');
  });

  it('ends every line with CRLF when the file breaks lines with CRLF', () => {
    const markdown = htmlToMarkdown(DOCS_PASTE, '\r\n');
    expect(markdown).toBe(DOCS_MARKDOWN.replaceAll('\n', '\r\n'));
    expect(markdown?.replaceAll('\r\n', '')).not.toMatch(/[\r\n]/);
    expect(markdown?.endsWith('\r\n')).toBe(false);
  });

  it('ends every line with a lone CR when the file breaks lines with CR', () => {
    expect(htmlToMarkdown(DOCS_PASTE, '\r')).toBe(DOCS_MARKDOWN.replaceAll('\n', '\r'));
  });

  it('nests by aria-level across sibling ol and ul elements, each level with its own marker', () => {
    const html = googleDoc(
      `<ol style="${DOCS_LIST}">${docsItem(1, 'decimal', 'Plan')}</ol>` +
        `<ul style="${DOCS_LIST}">${docsItem(2, 'circle', 'Detail')}</ul>` +
        `<ol style="${DOCS_LIST}" start="2">${docsItem(1, 'decimal', 'Ship')}</ol>`,
    );
    expect(htmlToMarkdown(html, '\n')).toBe(['1. Plan', '   - Detail', '2. Ship'].join('\n'));
  });

  it('reads a ul placed directly inside a leveled list in place, so its items stay', () => {
    const html = googleDoc(
      `<ul style="${DOCS_LIST}">${docsItem(1, 'disc', 'Run the tests')}` +
        `<ul style="${DOCS_LIST}">${docsItem(2, 'circle', 'Unit tests')}<li>Browser tests</li></ul>` +
        `${docsItem(1, 'disc', 'Ship')}</ul>`,
    );
    expect(htmlToMarkdown(html, '\n')).toBe(['- Run the tests', '  - Unit tests', '  - Browser tests', '- Ship'].join('\n'));
  });

  it('merges a bold word that Google Docs splits across spans', () => {
    const html = googleDoc(
      `<p dir="ltr" style="${DOCS_PARAGRAPH}">` +
        `<span style="${DOCS_BOLD_SPAN}">bo</span>` +
        `<span style="${DOCS_BOLD_SPAN.replace('color:#000000', 'color:#cc0000')}">ld</span>` +
        `<span style="${DOCS_SPAN}"> and </span>` +
        `<span style="${DOCS_BOLD_SPAN}">two </span><span style="${DOCS_BOLD_SPAN}">words</span></p>`,
    );
    expect(htmlToMarkdown(html, '\n')).toBe('**bold** and **two words**');
  });

  it('reads a checklist item from role=checkbox and aria-checked', () => {
    const html =
      '<ul><li role="checkbox" aria-checked="true" aria-level="1"><p><span>Done</span></p></li>' +
      '<li role="checkbox" aria-checked="false" aria-level="1"><img src="data:image/png;base64,AAAA">' +
      '<p><span>Open</span></p></li></ul>';
    expect(htmlToMarkdown(html, '\n')).toBe('- [x] Done\n- [ ] Open');
  });
});

describe('htmlToMarkdown safety', () => {
  it('drops the image and the script without running either', async () => {
    const before = document.querySelectorAll('img, script').length;
    document.title = 'before';
    const html =
      '<p>Hi <b>there</b> <img src=x onerror="document.title=\'ran\'"></p>' +
      "<script>document.title='ran'</script>";

    expect(htmlToMarkdown(html, '\n')).toBe('Hi **there**');

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(document.title).not.toBe('ran');
    expect(document.querySelectorAll('img, script').length).toBe(before);
  });

  it('leaves out an image and its alt text entirely', () => {
    const markdown = htmlToMarkdown('<p><img src="https://example.com/a.png" alt="Alt text"><b>Caption</b></p>', '\n');
    expect(markdown).toBe('**Caption**');
  });

  it('keeps only the text of javascript:, data: and relative links', () => {
    const html =
      '<p><a href="javascript:alert(1)">run</a>, <a href="data:text/html,hi">data</a>, ' +
      '<a href="/docs/page">relative</a> and <b>bold</b></p>';
    expect(htmlToMarkdown(html, '\n')).toBe('run, data, relative and **bold**');
  });

  it('returns null when an unsafe link is the only formatting', () => {
    expect(htmlToMarkdown('<p><a href="javascript:alert(1)">run</a></p>', '\n')).toBeNull();
  });

  it('never writes image syntax when a ! comes right before a link', () => {
    expect(htmlToMarkdown('<p>Wow!<a href="https://example.com">link</a></p>', '\n')).toBe(
      'Wow\\![link](https://example.com)',
    );
  });
});

describe('htmlToMarkdown without formatting', () => {
  it.each([
    ['two paragraphs', '<p>a</p><p>b</p>'],
    ['divs, spans and a line break', '<div>plain <span>text</span><br>more</div>'],
    ['an empty string', ''],
    ['bold around whitespace alone', '<p><b> </b>text</p>'],
  ])('returns null for %s', (_name, html) => {
    expect(htmlToMarkdown(html, '\n')).toBeNull();
  });
});

describe('htmlToMarkdown inline formatting', () => {
  it('moves whitespace at a bold run edge outside the marks', () => {
    expect(htmlToMarkdown('<p>a<b> word </b>b</p>', '\n')).toBe('a **word** b');
  });

  it('keeps an italic sentence one span around a bold word', () => {
    expect(htmlToMarkdown('<p><i>an <b>important</b> point</i></p>', '\n')).toBe('_an **important** point_');
  });

  it('reads bold from font-weight and not from a b or strong set to a normal weight', () => {
    const html =
      '<p><span style="font-weight:600">six</span> <span style="font-weight:500">five</span> ' +
      '<strong style="font-weight:normal">plain</strong> <span style="font-weight: bold !important">bold</span></p>';
    expect(htmlToMarkdown(html, '\n')).toBe('**six** five plain **bold**');
  });

  it('writes strikethrough from s, del and text-decoration-line', () => {
    const html =
      '<p><s>old</s> and <span style="text-decoration-line:line-through">gone</span> and <del>cut</del></p>';
    expect(htmlToMarkdown(html, '\n')).toBe('~~old~~ and ~~gone~~ and ~~cut~~');
  });

  it('writes italic inside a word with *, and _ elsewhere', () => {
    expect(htmlToMarkdown('<p>un<i>believ</i>able and <em>whole</em> word</p>', '\n')).toBe(
      'un*believ*able and _whole_ word',
    );
  });

  it('fences inline code longer than the backticks inside it', () => {
    expect(htmlToMarkdown('<p>Type <code>a`b</code> or <kbd>`x</kbd></p>', '\n')).toBe('Type ``a`b`` or `` `x ``');
  });

  it('keeps bold inside a link and encodes spaces and parentheses in the address', () => {
    expect(htmlToMarkdown('<p><a href="https://example.com/a b(c)"><b>word</b></a></p>', '\n')).toBe(
      '[**word**](https://example.com/a%20b%28c%29)',
    );
  });

  it('encodes a backslash in the address, so it cannot escape the link\'s end', () => {
    expect(htmlToMarkdown('<p><a href="https://example.com/a\\">word</a></p>', '\n')).toBe('[word](https://example.com/a%5C)');
  });

  it('keeps a mailto: link and drops a link with no text', () => {
    const html = '<p>Write <a href="mailto:team@example.com">us</a><a href="https://example.com"> </a></p>';
    expect(htmlToMarkdown(html, '\n')).toBe('Write [us](mailto:team@example.com)');
  });

  it('reads a block element style as formatting', () => {
    expect(htmlToMarkdown('<p style="font-weight:bold">Whole</p>', '\n')).toBe('**Whole**');
  });
});

describe('htmlToMarkdown escaping', () => {
  it('escapes Markdown characters in text but not in code', () => {
    const html = '<p><b>Note:</b> 2 * 3, snake_case, [x], a\\b, &lt;div&gt; and <code>a*b</code></p>';
    expect(htmlToMarkdown(html, '\n')).toBe('**Note:** 2 \\* 3, snake\\_case, \\[x\\], a\\\\b, \\<div> and `a*b`');
  });

  it('escapes an ampersand that would start a character reference, and no other', () => {
    expect(htmlToMarkdown('<p><b>Escape</b> &amp;amp; and &amp;#38; but not R&amp;D</p>', '\n')).toBe('**Escape** \\&amp; and \\&#38; but not R&D');
  });

  it('escapes a tilde, which remark-gfm reads as strikethrough', () => {
    expect(htmlToMarkdown('<p><b>Note</b> it takes ~5 min, not ~10~ min</p>', '\n'))
      .toBe('**Note** it takes \\~5 min, not \\~10\\~ min');
  });

  it('escapes what would start a block at the start of a line', () => {
    const html =
      '<p># Not a heading</p><p>1. Not a list</p><p>- Not a bullet</p><p>&gt; Not a quote</p>' +
      '<p><b>Total</b><br>2. on the next line</p>';
    expect(htmlToMarkdown(html, '\n')).toBe(
      [
        '\\# Not a heading',
        '',
        '1\\. Not a list',
        '',
        '\\- Not a bullet',
        '',
        '\\> Not a quote',
        '',
        '**Total**',
        '2\\. on the next line',
      ].join('\n'),
    );
  });
});

describe('htmlToMarkdown blocks', () => {
  it('writes headings without bold marks', () => {
    const html = '<h1>Title</h1><h2>Sub <b>bold</b> <i>it</i></h2><h6>Six</h6><p>Body</p>';
    expect(htmlToMarkdown(html, '\n')).toBe('# Title\n\n## Sub bold _it_\n\n###### Six\n\nBody');
  });

  it('writes a rule between paragraphs', () => {
    expect(htmlToMarkdown('<p>Above</p><hr><p>Below</p>', '\n')).toBe('Above\n\n---\n\nBelow');
  });

  it('writes a blockquote of two paragraphs and a nested quote', () => {
    const html =
      '<blockquote><p>First <b>point</b>.</p><p>Second point.</p>' +
      '<blockquote><p>Inner</p></blockquote></blockquote>';
    expect(htmlToMarkdown(html, '\n')).toBe(
      ['> First **point**.', '>', '> Second point.', '>', '> > Inner'].join('\n'),
    );
  });

  it('fences a pre with its language and keeps the code exactly', () => {
    const html = '<pre><code class="language-python">def greet(name):\n    return f"hi {name}"\n</code></pre>';
    const expected = ['```python', 'def greet(name):', '    return f"hi {name}"', '```'].join('\n');
    expect(htmlToMarkdown(html, '\n')).toBe(expected);
    expect(htmlToMarkdown(html, '\r\n')).toBe(expected.replaceAll('\n', '\r\n'));
  });

  it('puts each line a site draws as a div inside the code on a line of its own', () => {
    const html = '<p><b>Install</b></p><pre><code><div class="line"><div>curl -fsSL https://get.example.com | sh</div></div>' +
      '<div class="line"><div>example init</div></div></code></pre>';
    expect(htmlToMarkdown(html, '\n')).toBe(['**Install**', '', '```', 'curl -fsSL https://get.example.com | sh', 'example init', '```'].join('\n'));
  });

  it('keeps a shell prompt and a command\'s output that sit beside the code element', () => {
    const html = '<p><b>Run</b></p><pre><span class="prompt">$ </span><code>npm i</code>\nadded 3 packages</pre>';
    expect(htmlToMarkdown(html, '\n')).toBe(['**Run**', '', '```', '$ npm i', 'added 3 packages', '```'].join('\n'));
  });

  it('keeps a header drawn inside the pre out of the code', () => {
    const html =
      '<p>Do <b>this</b>:</p><pre><div class="code-header"><span>bash</span><button>Copy code</button></div>' +
      '<div><code class="hljs language-bash">npm install</code></div></pre>';
    expect(htmlToMarkdown(html, '\n')).toBe(['Do **this**:', '', '```bash', 'npm install', '```'].join('\n'));
  });

  it('reads the language from a lang- class on the pre', () => {
    expect(htmlToMarkdown('<pre class="lang-sql">SELECT 1;</pre>', '\n')).toBe('```sql\nSELECT 1;\n```');
  });

  it('fences a pre that holds triple backticks with four', () => {
    const html = '<pre>```js\nconsole.log(1)\n```</pre>';
    expect(htmlToMarkdown(html, '\n')).toBe(['````', '```js', 'console.log(1)', '```', '````'].join('\n'));
  });

  it('writes a GFM table with an escaped pipe and padded rows', () => {
    const html =
      '<table><thead><tr><th>Name</th><th>Rule</th></tr></thead><tbody>' +
      '<tr><td>pipe</td><td>a | b</td></tr>' +
      '<tr><td><code>x|y</code></td><td><b>bold</b></td></tr>' +
      '<tr><td>short</td></tr>' +
      '</tbody></table>';
    expect(htmlToMarkdown(html, '\n')).toBe(
      ['| Name | Rule |', '| --- | --- |', '| pipe | a \\| b |', '| `x\\|y` | **bold** |', '| short | |'].join('\n'),
    );
  });

  it('takes a table header from its first row when it has no thead', () => {
    const html = '<table><tr><td>h1</td><td>h2</td></tr><tr><td>c</td><td>d</td></tr></table>';
    expect(htmlToMarkdown(html, '\n')).toBe(['| h1 | h2 |', '| --- | --- |', '| c | d |'].join('\n'));
  });

  it('writes a one-column table, as an email lays out its text, as its blocks', () => {
    const html =
      '<table><tr><td><table><tr><td><p>Hi <b>John</b>,</p><p>Thanks for the notes.</p></td></tr></table></td></tr>' +
      '<tr><td><p>See <a href="https://docs.mindsdb.com">the docs</a>.</p></td></tr></table>';
    expect(htmlToMarkdown(html, '\n')).toBe(
      ['Hi **John**,', '', 'Thanks for the notes.', '', 'See [the docs](https://docs.mindsdb.com).'].join('\n'),
    );
  });

  it('writes a table\'s caption above it', () => {
    const html = '<table><caption>Q3 totals</caption><tr><th>Region</th><th>Sales</th></tr><tr><td>East</td><td>10</td></tr></table>';
    expect(htmlToMarkdown(html, '\n')).toBe(['Q3 totals', '', '| Region | Sales |', '| --- | --- |', '| East | 10 |'].join('\n'));
  });

  it('keeps an emoji drawn as an image as its alt, and leaves any other image out', () => {
    const html =
      '<b>Shipped</b> <img src="https://emoji.example.com/parrot.gif" alt=":partyparrot:"> and <img alt="🎉"> ' +
      'with <img src="https://example.com/chart.png" alt="Sales chart"><img alt="2024">.';
    expect(htmlToMarkdown(html, '\n')).toBe('**Shipped** :partyparrot: and 🎉 with .');
  });

  it('leaves out a column with no text, such as an email\'s logo column, and a row with none', () => {
    const html =
      '<table><tr><td><img src="https://example.com/logo.png" alt="Logo"></td><td><p><b>Build passed.</b> All checks ran.</p></td></tr>' +
      '<tr><td></td><td></td></tr></table>';
    expect(htmlToMarkdown(html, '\n')).toBe('**Build passed.** All checks ran.');
    const data = '<table><tr><th>Name</th><th></th><th>Rule</th></tr><tr><td>a</td><td><img src="x"></td><td>b</td></tr></table>';
    expect(htmlToMarkdown(data, '\n')).toBe(['| Name | Rule |', '| --- | --- |', '| a | b |'].join('\n'));
  });

  it('keeps the text of Word HTML and ignores its o:p tags and comments', () => {
    const html =
      '<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><style>p.MsoNormal{margin:0}</style></head>' +
      "<body><!--StartFragment--><p class=MsoNormal><b><span style='font-size:12.0pt'>Word</span></b>" +
      "<span style='font-size:12.0pt'> text<o:p></o:p></span></p>" +
      '<p class=MsoNormal><o:p>&nbsp;</o:p></p><!--EndFragment--></body></html>';
    expect(htmlToMarkdown(html, '\n')).toBe('**Word** text');
  });

  it('has no blank line at either end', () => {
    expect(htmlToMarkdown('<p></p><br><p><b>x</b></p><div> </div>', '\n')).toBe('**x**');
  });
});

describe('htmlToMarkdown lists', () => {
  it('nests an ordered list under a bullet two spaces in', () => {
    const html = '<ul><li>Fruit<ol><li>Apple</li><li>Pear</li></ol></li><li>Vegetables</li></ul>';
    expect(htmlToMarkdown(html, '\n')).toBe(['- Fruit', '  1. Apple', '  2. Pear', '- Vegetables'].join('\n'));
  });

  it('nests bullets under 1. three spaces in, and under 10. four', () => {
    const html = '<ol><li>Install<ul><li>Run setup</li></ul></li><li>Configure</li></ol>';
    expect(htmlToMarkdown(html, '\n')).toBe(['1. Install', '   - Run setup', '2. Configure'].join('\n'));

    const wide = '<ol start="9"><li>Nine</li><li>Ten<ul><li>Sub</li></ul></li></ol>';
    expect(htmlToMarkdown(wide, '\n')).toBe(['9. Nine', '10. Ten', '    - Sub'].join('\n'));
  });

  it('numbers from the start attribute', () => {
    expect(htmlToMarkdown('<ol start="3"><li>Third</li><li>Fourth</li></ol>', '\n')).toBe('3. Third\n4. Fourth');
  });

  it('writes task boxes from a checkbox at the item start only', () => {
    const html =
      '<ul><li><input type="checkbox" checked disabled> Ship it</li>' +
      '<li><input type="checkbox" disabled> Test it</li>' +
      '<li>Pick <input type="checkbox" checked> one</li></ul>';
    expect(htmlToMarkdown(html, '\n')).toBe(['- [x] Ship it', '- [ ] Test it', '- Pick one'].join('\n'));
  });

  it('indents an item line break and a second paragraph to the item text', () => {
    const html = '<ol><li>One<br>wrapped</li><li><p>Two</p><p>More</p></li></ol>';
    expect(htmlToMarkdown(html, '\n')).toBe(['1. One', '   wrapped', '2. Two', '', '   More'].join('\n'));
  });
});
