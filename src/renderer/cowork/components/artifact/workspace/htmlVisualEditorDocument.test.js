import { describe, expect, it } from 'vitest';
import {
  applyHtmlVisualEdit,
  applyHtmlVisualEditAtRanges,
  createHtmlVisualComparisonDocuments,
  createHtmlVisualEditorDocument,
  sanitizeHtmlVisualEdit,
} from './htmlVisualEditorDocument';

describe('HTML visual editor document', () => {
  it('marks authored text blocks without exposing HTML as the primary editor', () => {
    const html = `<!doctype html>
      <html><head><title>Deck</title></head><body>
        <main class="slide">
          <h1>Quarterly <em>review</em></h1>
          <p>One clear sentence.</p>
          <div><span>Supporting label</span></div>
        </main>
      </body></html>`;

    const result = createHtmlVisualEditorDocument(html, {
      baseUrl: 'https://draft.example/deck/index.html',
      token: 'test-token',
    });

    expect(result.editableCount).toBe(3);
    expect(result.content).toContain('data-cowork-editable-id="cowork-edit-0" tabindex="0"');
    expect(result.content).toContain('data-cowork-editable-id="cowork-edit-2"');
    expect(result.content).toContain('<base href="https://draft.example/deck/index.html">');
    expect(result.content.indexOf('test-token')).toBeLessThan(result.content.indexOf('<title>Deck</title>'));
  });

  it('does not inject an invalid base element for embedded preview URLs', () => {
    const result = createHtmlVisualEditorDocument('<h1>Hello</h1>', {
      baseUrl: 'data:text/html,%3Ch1%3EHello%3C%2Fh1%3E',
      token: 'embedded-token',
    });

    expect(result.content).not.toContain('<base');
  });

  it('builds rendered comparison documents and highlights changed copy', () => {
    const before = '<html><body><h1>Quarterly review</h1><p>Keep this.</p></body></html>';
    const after = '<html><body><h1>Launch review</h1><p>Keep this.</p></body></html>';
    const result = createHtmlVisualComparisonDocuments(before, after, {
      baseUrl: 'https://draft.example/deck.html',
    });

    expect(result.changes).toEqual([
      { before: 'Quarterly review', after: 'Launch review', inBefore: true, inAfter: true },
    ]);
    expect(result.before).toContain('<h1 data-cowork-comparison-change="0">Quarterly review</h1>');
    expect(result.after).toContain('<h1 data-cowork-comparison-change="0">Launch review</h1>');
    expect(result.before).toContain('<base href="https://draft.example/deck.html">');
    expect(result.before).not.toContain('data-cowork-editable-id');
  });

  it('keeps a text replacement paired when the updated element gains an id', () => {
    const result = createHtmlVisualComparisonDocuments(
      '<main><h2>At a glance</h2><p>Clear and warm.</p></main>',
      '<main><h2>At a glance</h2><p id="summary">Current conditions.</p></main>',
    );

    expect(result.changes).toEqual([
      { before: 'Clear and warm.', after: 'Current conditions.', inBefore: true, inAfter: true },
    ]);
  });

  it('numbers changes in reading order, on whichever side has the element', () => {
    const result = createHtmlVisualComparisonDocuments(
      '<main><h1 id="t">Title</h1><p id="a">Gone</p><p id="k">Keep</p></main>',
      '<main><p id="n">Added</p><h1 id="t">New title</h1><p id="k">Keep</p></main>',
    );

    expect(result.changes).toEqual([
      { before: '', after: 'Added', inBefore: false, inAfter: true },
      { before: 'Title', after: 'New title', inBefore: true, inAfter: true },
      { before: 'Gone', after: '', inBefore: true, inAfter: false },
    ]);
    expect(result.after).toContain('<p id="n" data-cowork-comparison-change="0">Added</p>');
    expect(result.before).toContain('<h1 id="t" data-cowork-comparison-change="1">Title</h1>');
    expect(result.after).toContain('<h1 id="t" data-cowork-comparison-change="1">New title</h1>');
    expect(result.before).toContain('<p id="a" data-cowork-comparison-change="2">Gone</p>');
    expect(result.before).toContain('<p id="k">Keep</p>');
  });

  it('injects the comparison runtime ahead of the artifact\'s own scripts', () => {
    const page = '<html><head><script>window.page = 1</script></head><body><h1>Before</h1></body></html>';
    const result = createHtmlVisualComparisonDocuments(page, page.replace('Before', 'After'), {
      token: 'compare-token',
    });

    for (const document of [result.before, result.after]) {
      expect(document).toContain('"compare-token"');
      expect(document.indexOf('compare-token')).toBeLessThan(document.indexOf('window.page'));
    }
    expect(createHtmlVisualComparisonDocuments(page, page).before).not.toContain('<script>(() =>');
  });

  it('keeps embedded comparison documents free of invalid base elements', () => {
    const result = createHtmlVisualComparisonDocuments('<h1>Before</h1>', '<h1>After</h1>', {
      baseUrl: 'data:text/html,%3Ch1%3EAfter%3C%2Fh1%3E',
    });

    expect(result.before).not.toContain('<base');
    expect(result.after).not.toContain('<base');
  });

  it('updates only the selected source range and keeps artifact logic untouched', () => {
    const html = `<!doctype html>
<html><body>
  <h1>Repeat</h1>
  <p>Repeat <em>now</em></p>
  <script>window.advanceSlide()</script>
</body></html>`;

    const next = applyHtmlVisualEdit(html, 'cowork-edit-1', 'Ready <em>today</em>');

    expect(next).toContain('<h1>Repeat</h1>');
    expect(next).toContain('<p>Ready <em>today</em></p>');
    expect(next).toContain('<script>window.advanceSlide()</script>');
    expect(next.split('\n')).toHaveLength(html.split('\n').length);
  });

  it('removes executable markup from edited text before it reaches the draft', () => {
    const edited = sanitizeHtmlVisualEdit(
      'Safe<script>alert(1)</script>'
      + '<a href="javascript:alert(1)" onclick="steal()">link</a>'
      + '<span style="background:url(javascript:steal())">text</span>',
    );

    expect(edited).toBe('Safe<a>link</a><span>text</span>');
  });

  it('preserves inert authoring comments inside an edited text block', () => {
    expect(sanitizeHtmlVisualEdit('Before<!-- keep -->after'))
      .toBe('Before<!-- keep -->after');
  });

  it('does not make explicitly locked or structurally complex regions editable', () => {
    const html = `<html><body>
      <p contenteditable="false">Locked by the artifact</p>
      <div>Before <section><p>Inside</p></section> after</div>
      <p aria-hidden="true">Hidden label</p>
    </body></html>`;

    const result = createHtmlVisualEditorDocument(html, { token: 'test-token' });

    expect(result.editableCount).toBe(1);
    expect(result.content).toContain(
      '<p data-cowork-editable-id="cowork-edit-0" tabindex="0">Inside</p>',
    );
    expect(result.content).not.toContain('contenteditable="false" data-cowork-editable-id');
  });

  // ENG-5281: on a slide, comments reached any text but inline edit only some.
  // A bullet with an icon, and text right inside a <header>, <article> or
  // <footer>, were left out.
  it('makes a slide\'s icon bullets and section-level text editable', () => {
    const html = `<html><body><section class="slide">
      <ul>
        <li><svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg> Revenue up 24%</li>
        <li><img src="up.png" alt=""> New logos: 48</li>
        <li><svg viewBox="0 0 16 16"><title>Done</title><path d="M2 8l4 4 8-8"/></svg></li>
      </ul>
      <header class="slide-header">Roadmap <small>2027</small></header>
      <article class="card">Ship the mobile app<br>and voice mode</article>
      <footer class="deck-footer"><span class="page">4 / 4</span> MindsHub</footer>
    </section></body></html>`;

    const { content } = createHtmlVisualEditorDocument(html, { token: 'test-token' });
    const editable = [...new DOMParser().parseFromString(content, 'text/html')
      .querySelectorAll('[data-cowork-editable-id]')]
      .map((element) => element.textContent.replace(/\s+/g, ' ').trim());

    expect(editable).toEqual([
      'Revenue up 24%',
      'New logos: 48',
      'Roadmap 2027',
      'Ship the mobile appand voice mode',
      '4 / 4 MindsHub',
    ]);
  });

  it('leaves a <nav>\'s links editable one by one', () => {
    const html = '<html><body><nav><a href="#s1">Intro</a> · <a href="#s2">Plan</a></nav></body></html>';
    const { content } = createHtmlVisualEditorDocument(html, { token: 'test-token' });
    const editable = [...new DOMParser().parseFromString(content, 'text/html')
      .querySelectorAll('[data-cowork-editable-id]')].map((element) => element.tagName.toLowerCase());

    expect(editable).toEqual(['a', 'a']);
  });

  it('keeps an icon through an edit of the text beside it', () => {
    const html = '<ul><li><svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"></circle></svg> Revenue up 24%</li></ul>';
    const next = applyHtmlVisualEdit(
      html,
      'cowork-edit-0',
      '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"></circle></svg> Revenue up 31%',
    );

    expect(next).toBe('<ul><li><svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"></circle></svg> Revenue up 31%</li></ul>');
  });

  it('keeps an icon\'s drawing and drops anything executable in it', () => {
    const edited = sanitizeHtmlVisualEdit(
      '<img src="logo.png" alt="Logo" onerror="steal()">'
      + '<img src="javascript:steal()">'
      + '<svg viewBox="0 0 16 16" onload="steal()"><script>steal()</script>'
      + '<foreignObject><p>html</p></foreignObject><animate attributeName="href" to="javascript:steal()"></animate>'
      + '<linearGradient id="g"><stop offset="0"></stop></linearGradient>'
      + '<a href="javascript:steal()"><text>x</text></a><path d="M0 0"></path></svg> Label',
    );

    expect(edited).toBe(
      '<img src="logo.png" alt="Logo"><img>'
      + '<svg viewBox="0 0 16 16"><linearGradient id="g"><stop offset="0"></stop></linearGradient>'
      + '<path d="M0 0"></path></svg> Label',
    );
  });

  it('fails safely when an obsolete element id is submitted', () => {
    expect(() => applyHtmlVisualEdit('<h1>Hello</h1>', 'cowork-edit-4', 'Goodbye'))
      .toThrow('no longer available');
  });

  it('fails safely when a stale range points outside the current source', () => {
    expect(() => applyHtmlVisualEditAtRanges(
      '<h1>Short</h1>',
      [{ id: 'cowork-edit-0', start: 4, end: 500 }],
      'cowork-edit-0',
      'Next',
    )).toThrow('no longer available');
  });

  it('keeps an element identity stable while its text is temporarily empty', () => {
    const html = '<html><body><h1>Title</h1><p>Body</p></body></html>';
    const document = createHtmlVisualEditorDocument(html, { token: 'test-token' });

    const emptied = applyHtmlVisualEditAtRanges(
      html,
      document.elements,
      'cowork-edit-0',
      '',
    );
    const retyped = applyHtmlVisualEditAtRanges(
      emptied.content,
      emptied.elements,
      'cowork-edit-0',
      'New title',
    );

    expect(retyped.content).toContain('<h1>New title</h1>');
    expect(retyped.content).toContain('<p>Body</p>');
  });
});

// A deck that draws its slides from a script: its text is only in the
// script's literals, so the editor finds it there, once, and writes an edit
// back into the literal (ENG: slides Live edit).
describe('text a script writes', () => {
  const deck = (script) => `<!doctype html><html><head></head><body><main id="stage"></main>
<nav><button id="prev">Back</button><span id="count">1 / 2</span></nav>
<script>${script}</script></body></html>`;

  it('offers a literal of plain text, and writes an edit back into it escaped', async () => {
    const { createHtmlVisualEditorDocument: create, applyHtmlVisualEditAtRanges: apply } = await import('./htmlVisualEditorDocument');
    const source = deck(`const slides = [{ title: 'Bitcoin fell while ANT climbed', sub: "Dec 1–6, 2026" }];
document.getElementById('stage').innerHTML = '<h1></h1>';`);
    const doc = create(source, { token: 't' });
    const scripted = doc.elements.filter((e) => e.kind);
    expect(scripted.map((e) => [e.kind, source.slice(e.start, e.end)])).toEqual([
      ['script-text', 'Bitcoin fell while ANT climbed'],
      ['script-text', 'Dec 1–6, 2026'],
    ]);
    expect(doc.editableCount).toBe(doc.elements.length);
    // The runtime gets the texts and their ids, and nothing that ends its script.
    expect(doc.content).toContain('Bitcoin fell while ANT climbed');

    const next = apply(source, doc.elements, scripted[0].id, "Bitcoin's fall");
    expect(next.content).toContain("title: 'Bitcoin\\'s fall'");
    // The script still parses.
    const script = next.content.slice(next.content.indexOf('<script>') + '<script>'.length, next.content.lastIndexOf('</script>'));
    expect(() => new Function(script)).not.toThrow();
  });

  it('offers an element written as HTML in a template string', async () => {
    const { createHtmlVisualEditorDocument: create, applyHtmlVisualEditAtRanges: apply } = await import('./htmlVisualEditorDocument');
    const source = deck('stage.innerHTML = `<section><h1>Bitcoin fell</h1><p>A sharp split between ${a} and b.</p></section>`;');
    const doc = create(source, { token: 't' });
    const scripted = doc.elements.filter((e) => e.kind);
    expect(scripted.map((e) => [e.kind, source.slice(e.start, e.end)])).toEqual([['script-html', 'Bitcoin fell']]);
    const next = apply(source, doc.elements, scripted[0].id, 'Costs `rose` <b>fast</b>');
    expect(next.content).toContain('<h1>Costs \\`rose\\` <b>fast</b></h1>');
  });

  it('leaves out text the source holds twice, or also in its own HTML, and words that are code', async () => {
    const { createHtmlVisualEditorDocument: create } = await import('./htmlVisualEditorDocument');
    const source = deck(`const a = 'Same title here'; const b = "Same title here";
const c = 'Back'; el.classList.add('active'); on('keydown');`);
    const doc = create(source, { token: 't' });
    expect(doc.elements.filter((e) => e.kind)).toEqual([]);
  });

  it('reads JSON data a script reads, and skips scripts it loads from elsewhere', async () => {
    const { createHtmlVisualEditorDocument: create } = await import('./htmlVisualEditorDocument');
    const source = `<html><head></head><body><script type="application/json" id="d">{"title": "From the data"}</script>
<script src="x.js">'Not mine at all'</script></body></html>`;
    const doc = create(source, { token: 't' });
    expect(doc.elements.filter((e) => e.kind).map((e) => source.slice(e.start, e.end))).toEqual(['From the data']);
  });

  it("offers a <template>'s text, which the page clones with its marks", async () => {
    const { createHtmlVisualEditorDocument: create } = await import('./htmlVisualEditorDocument');
    const source = '<html><head></head><body><template id="t"><section><h1>Cloned slide</h1></section></template></body></html>';
    const doc = create(source, { token: 't' });
    expect(doc.elements.map((e) => source.slice(e.start, e.end))).toContain('Cloned slide');
    expect(doc.content).toMatch(/<h1 data-cowork-editable-id="cowork-edit-0"[^>]*>Cloned slide<\/h1>/);
  });
});
