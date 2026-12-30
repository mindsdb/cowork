import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  draftFileName,
  isAbsoluteArtifactPreviewUrl,
  TEXT_PREVIEW_EXTS,
  withArtifactCommentFlag,
  withArtifactVersion,
  injectDraftBaseHref,
  canFetchDraftWithCredentials,
  draftNavigationIsAuthorized,
  countCsvRows,
  csvPreviewNotice,
  csvRowsToGfmTable,
  CSV_PREVIEW_ROW_LIMIT,
  draftPreviewErrorMessage,
  parseCsv,
  summarizeCsvPreview,
  DRAFT_FRAGMENT_GUARD_SCRIPT,
  limitArtifactFrames, artifactFramePolicy
} from './artifactPreviewUtils';
import { TEXT_PREVIEW_EXTS as SHARED_TEXT_PREVIEW_EXTS } from '../../lib/artifactKinds';
import { previewListenerPossible } from '../../../lib/previewListener';

vi.mock('../../../lib/previewListener', () => ({ previewListenerPossible: vi.fn(() => false) }));

describe('artifact preview URLs', () => {
  it('recognizes network and embedded absolute URLs', () => {
    expect(isAbsoluteArtifactPreviewUrl('https://example.com/draft.html')).toBe(true);
    expect(isAbsoluteArtifactPreviewUrl('blob:http://localhost/id')).toBe(true);
    expect(isAbsoluteArtifactPreviewUrl('data:text/html,hello')).toBe(true);
    expect(isAbsoluteArtifactPreviewUrl('//example.com/draft.html')).toBe(true);
    expect(isAbsoluteArtifactPreviewUrl('/api/v1/artifacts/drafts/id/file.html')).toBe(false);
    expect(isAbsoluteArtifactPreviewUrl('javascript:alert(1)')).toBe(false);
  });

  it('versions query-capable preview URLs', () => {
    expect(withArtifactVersion('/draft.html', 'rev-5')).toBe('/draft.html?v=rev-5');
    expect(withArtifactCommentFlag('/draft.html?v=rev-5'))
      .toBe('/draft.html?v=rev-5&__antonComments=2');
  });

  it('does not corrupt content-addressed preview URLs with query suffixes', () => {
    const dataUrl = 'data:text/html,%3Ch1%3EHello%3C%2Fh1%3E';
    const blobUrl = 'blob:http://localhost/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

    expect(withArtifactVersion(dataUrl, 'rev-5')).toBe(dataUrl);
    expect(withArtifactCommentFlag(dataUrl)).toBe(dataUrl);
    expect(withArtifactVersion(blobUrl, 'rev-5')).toBe(blobUrl);
    expect(withArtifactCommentFlag(blobUrl)).toBe(blobUrl);
  });
});

/*
 * The viewer's text renderer and the click gates that promise it have to read
 * one set. They used to hold a copy each, so adding a format meant editing
 * both: miss the gate and no click reaches a file the viewer renders; miss the
 * viewer and a card offers a preview that falls through to the iframe.
 */
describe('TEXT_PREVIEW_EXTS', () => {
  it('is the same set the artifact click gates read', () => {
    expect(TEXT_PREVIEW_EXTS).toBe(SHARED_TEXT_PREVIEW_EXTS);
  });
});

/*
 * The old `src=` iframe navigation never attached credentials, regardless of
 * what origin it pointed at. `authFetch` attaches the web Keycloak bearer to
 * whatever URL it is given, so routing a draft through it is only safe when
 * that URL is our own API — anything else (a data:/blob: URL with no network
 * request at all, or a genuinely different origin) must keep using the old
 * unauthenticated `src=` path instead.
 */
describe('canFetchDraftWithCredentials', () => {
  const API_ORIGIN = 'https://cowork.example';

  it('allows a same-origin absolute draft URL', () => {
    expect(canFetchDraftWithCredentials(`${API_ORIGIN}/api/v1/artifacts/drafts/p/1/index.html`, API_ORIGIN))
      .toBe(true);
  });

  it('rejects an embedded data: URL', () => {
    expect(canFetchDraftWithCredentials('data:text/html,%3Ch1%3EHi%3C%2Fh1%3E', API_ORIGIN)).toBe(false);
  });

  it('rejects an embedded blob: URL', () => {
    expect(canFetchDraftWithCredentials('blob:http://localhost/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', API_ORIGIN))
      .toBe(false);
  });

  it('rejects a genuinely cross-origin absolute URL', () => {
    expect(canFetchDraftWithCredentials('https://evil.example/index.html', API_ORIGIN)).toBe(false);
  });

  it('rejects rather than throwing when the API origin itself is unparseable', () => {
    expect(canFetchDraftWithCredentials('https://cowork.example/index.html', '')).toBe(false);
  });
});

/*
 * The rule that decides whether the viewer may navigate the preview iframe
 * rather than fetching and injecting the draft through srcdoc (ENG-2818).
 * Navigation is what lets an artifact's CDN scripts, web fonts and remote
 * images load at all, so this predicate should be true wherever it can be —
 * but only where the navigation actually arrives authenticated.
 */
describe('draftNavigationIsAuthorized', () => {
  it('is true on Desktop against the local loopback, where main injects the bearer', () => {
    expect(draftNavigationIsAuthorized(true, true)).toBe(true);
  });

  it('is false in the web build, where nothing signs an iframe navigation', () => {
    expect(draftNavigationIsAuthorized(false, false)).toBe(false);
  });

  /*
   * A desktop shell pointed at a remote server: the loopback bearer injection
   * is scoped to 127.0.0.1/localhost, so a navigation to the remote API
   * carries nothing and the forward-auth ingress answers 401.
   */
  it('is false for a desktop shell pointed at a remote API origin', () => {
    expect(draftNavigationIsAuthorized(true, false)).toBe(false);
  });

  it('returns a boolean rather than a passed-through falsy value', () => {
    expect(draftNavigationIsAuthorized(undefined, undefined)).toBe(false);
  });
});

/*
 * srcdoc gives an iframe no base URL of its own. Fetched draft HTML that used
 * to navigate the iframe's `src` directly relied on the browser deriving the
 * base from that URL; srcdoc needs the same base stated explicitly or every
 * relative <script src>/<link href>/anchor in the document breaks.
 */
describe('draftFileName', () => {
  it('names the file, decoded, without the query', () => {
    expect(draftFileName('https://cowork.example/api/v1/artifacts/drafts/p/a/Q3%20report.html?v=2'))
      .toBe('Q3 report.html');
  });

  it('keeps a name with a bare % literal', () => {
    expect(draftFileName('https://cowork.example/api/v1/artifacts/drafts/p/a/100%.html')).toBe('100%.html');
  });
});

describe('injectDraftBaseHref, base and doctype handling', () => {
  const url = 'https://cowork.example/api/v1/artifacts/drafts/p/a/index.html';

  it('adds the base when the page has only a <base target>', () => {
    expect(injectDraftBaseHref('<html><head><base target="_blank"></head></html>', url))
      .toContain('<base href="https://cowork.example/api/v1/artifacts/drafts/p/a/">');
  });

  it('puts the base after a doctype, never ahead of it, when there is no <head>', () => {
    expect(injectDraftBaseHref('<!DOCTYPE html>\n<title>x</title>', url))
      .toMatch(/^<!DOCTYPE html><base href=/);
  });
});

describe('injectDraftBaseHref', () => {
  it('inserts a base tag pointing at the draft directory, inside <head>', () => {
    const html = '<html><head><title>Deck</title></head><body>Hi</body></html>';

    const result = injectDraftBaseHref(
      html,
      'https://cowork.example/api/v1/artifacts/drafts/p1/a1/index.html?v=5',
    );

    expect(result).toContain('<base href="https://cowork.example/api/v1/artifacts/drafts/p1/a1/">');
    expect(result.indexOf('<head')).toBeLessThan(result.indexOf('<base'));
    expect(result.indexOf('<base')).toBeLessThan(result.indexOf('<title>Deck</title>'));
  });

  it('prepends the base tag when the document has no <head>', () => {
    const result = injectDraftBaseHref(
      '<body>Hi</body>',
      'https://cowork.example/api/v1/artifacts/drafts/p1/a1/index.html',
    );

    expect(result).toContain('<base href="https://cowork.example/api/v1/artifacts/drafts/p1/a1/">');
    expect(result.endsWith('<body>Hi</body>')).toBe(true);
  });

  it('does not add a second base tag (or the guard script) when the document already has one', () => {
    const html = '<html><head><base href="https://custom.example/"></head><body>Hi</body></html>';

    const result = injectDraftBaseHref(
      html,
      'https://cowork.example/api/v1/artifacts/drafts/p1/a1/index.html',
    );

    expect(result).toBe(html);
  });

  it('strips the query string and filename, keeping only the directory', () => {
    const result = injectDraftBaseHref(
      '<head></head>',
      'https://cowork.example/api/v1/artifacts/drafts/p1/a1/report.html?v=3&__antonComments=2',
    );

    expect(result).toContain('<base href="https://cowork.example/api/v1/artifacts/drafts/p1/a1/">');
  });

  it('escapes characters that are unsafe inside an HTML attribute', () => {
    // `&` is a valid, unencoded path character per the URL spec (only query
    // strings require escaping it) but is unsafe left bare inside an HTML
    // attribute value — this is the one realistic way a draft directory path
    // could carry a character `escapeHtmlAttribute` has to neutralize.
    const result = injectDraftBaseHref(
      '<head></head>',
      'https://cowork.example/api/v1/artifacts/drafts/p1/a&b/index.html',
    );

    expect(result).toContain('<base href="https://cowork.example/api/v1/artifacts/drafts/p1/a&amp;b/">');
  });

  /*
   * srcdoc's document.URL stays `about:srcdoc` no matter what <base> says, so
   * a fragment-only link (href="#x") resolves against the base and no longer
   * matches the document's own URL — the browser treats it as a real
   * navigation instead of an in-page scroll (confirmed against a live
   * browser during review of PR #765). That navigation has no Authorization
   * header, so it reproduces the very 401 this file exists to fix. The guard
   * script intercepts it.
   */
  it('injects the fragment-navigation guard script alongside the base tag', () => {
    const result = injectDraftBaseHref('<head></head>', 'https://cowork.example/drafts/p1/a1/index.html');

    expect(result).toContain(DRAFT_FRAGMENT_GUARD_SCRIPT);
    expect(result.indexOf('<base')).toBeLessThan(result.indexOf('<script>'));
  });
});

/*
 * Runs the guard's source inside a fresh iframe's own realm (its own
 * `document`/`window`/`Function`), mirroring how it actually executes —
 * inside the srcdoc document, not the parent page. A plain `new Function()`
 * against the top-level test document would register a `click` listener that
 * outlives and accumulates across tests instead.
 */
function mountGuardedDocument(bodyHtml) {
  const iframe = document.createElement('iframe');
  iframe.srcdoc = `<!doctype html><html><body>${bodyHtml}</body></html>`;
  document.body.appendChild(iframe);
  new iframe.contentWindow.Function(DRAFT_FRAGMENT_GUARD_SCRIPT)();
  return iframe;
}

describe('DRAFT_FRAGMENT_GUARD_SCRIPT', () => {
  it('prevents default and scrolls to the target for a fragment-only link', () => {
    const iframe = mountGuardedDocument('<a id="link" href="#target">Go</a><div id="target"></div>');
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    const target = doc.getElementById('target');
    const scrollSpy = vi.spyOn(target, 'scrollIntoView').mockImplementation(() => {});
    const fetchSpy = vi.spyOn(win, 'fetch').mockImplementation(() => Promise.reject(new Error('must not fetch')));

    const event = new win.MouseEvent('click', { bubbles: true, cancelable: true });
    doc.getElementById('link').dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(scrollSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('finds the target by id even when the fragment is percent-encoded', () => {
    const iframe = mountGuardedDocument(
      '<a id="link" href="#Section%20One">Go</a><div id="Section One"></div>',
    );
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    const target = doc.getElementById('Section One');
    const scrollSpy = vi.spyOn(target, 'scrollIntoView').mockImplementation(() => {});

    const event = new win.MouseEvent('click', { bubbles: true, cancelable: true });
    doc.getElementById('link').dispatchEvent(event);

    expect(scrollSpy).toHaveBeenCalledTimes(1);
  });

  it('does not intercept an ordinary (non-fragment) link', () => {
    const iframe = mountGuardedDocument('<a id="link" href="page2.html">Next</a>');
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;

    const event = new win.MouseEvent('click', { bubbles: true, cancelable: true });
    doc.getElementById('link').dispatchEvent(event);

    expect(event.defaultPrevented).toBe(false);
  });

  it('scrolls to top for a bare "#" link', () => {
    const iframe = mountGuardedDocument('<a id="link" href="#">Top</a>');
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    const scrollToSpy = vi.spyOn(win, 'scrollTo').mockImplementation(() => {});

    const event = new win.MouseEvent('click', { bubbles: true, cancelable: true });
    doc.getElementById('link').dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(scrollToSpy).toHaveBeenCalledTimes(1);
  });

  it('prevents default without throwing when the fragment is malformed percent-encoding', () => {
    const iframe = mountGuardedDocument('<a id="link" href="#100%25%">Broken</a>');
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;

    const event = new win.MouseEvent('click', { bubbles: true, cancelable: true });
    expect(() => doc.getElementById('link').dispatchEvent(event)).not.toThrow();
    expect(event.defaultPrevented).toBe(true);
  });

  it('preventDefaults even when no element matches the fragment', () => {
    const iframe = mountGuardedDocument('<a id="link" href="#nowhere">Go</a>');
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;

    const event = new win.MouseEvent('click', { bubbles: true, cancelable: true });
    doc.getElementById('link').dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
  });

  it('delegates from a click on a descendant of the anchor', () => {
    const iframe = mountGuardedDocument(
      '<a id="link" href="#target"><span id="icon">></span></a><div id="target"></div>',
    );
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    const target = doc.getElementById('target');
    const scrollSpy = vi.spyOn(target, 'scrollIntoView').mockImplementation(() => {});

    const event = new win.MouseEvent('click', { bubbles: true, cancelable: true });
    doc.getElementById('icon').dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(scrollSpy).toHaveBeenCalledTimes(1);
  });

  it('injects the fragment guard without adding a line', () => {
    // Every inline script below the injection shifts by the lines it adds, and
    // the shim's line-offset correction is computed server-side where this
    // client-side injection is invisible. Zero added lines keeps the two in
    // step and the reported positions true.
    expect(DRAFT_FRAGMENT_GUARD_SCRIPT).not.toContain('\n');
    const out = injectDraftBaseHref('<html><head></head><body></body></html>', 'https://x/y/a.html');
    expect(out.split('\n')).toHaveLength(1);
  });
});

/*
 * A CSV preview printed Chromium's "Failed to fetch" where the table should
 * have been, because the text branch showed whatever it caught. These pin the
 * two rules the mapper owes its callers: a status is always named, and
 * a browser-internal string never reaches the modal.
 */
describe('draftPreviewErrorMessage', () => {
  it('maps 401 and 403 to the copy the draft-HTML branch already showed', () => {
    expect(draftPreviewErrorMessage({ status: 401 }))
      .toBe('Your session expired — reload the page and try again.');
    expect(draftPreviewErrorMessage({ status: 403 }))
      .toBe('You do not have access to this draft.');
  });

  it('names the status for anything else the server answered', () => {
    expect(draftPreviewErrorMessage({ status: 404 })).toBe('Could not load this preview (HTTP 404).');
    expect(draftPreviewErrorMessage({ status: 500 })).toBe('Could not load this preview (HTTP 500).');
  });

  it('keeps a server detail and adds the status to it', () => {
    expect(draftPreviewErrorMessage(Object.assign(new Error('Artifact not found'), { status: 404 })))
      .toBe('Artifact not found (HTTP 404)');
  });

  it('does not make a loader say its status twice', () => {
    expect(draftPreviewErrorMessage(
      Object.assign(new Error('Could not load private draft (500)'), { status: 500 }),
    )).toBe('Could not load private draft (500)');
  });

  it('never shows the browser text for a fetch that failed at the network layer', () => {
    const message = draftPreviewErrorMessage(new TypeError('Failed to fetch'));

    expect(message).not.toContain('Failed to fetch');
    expect(message).toBe('Could not reach the server to load this preview. Check the connection, then reload.');
  });

  // The message test is the backstop for a runtime that rejects with something
  // other than a TypeError, or wraps it on the way through.
  it.each([
    'Failed to fetch',
    'Load failed',
    'NetworkError when attempting to fetch resource.',
  ])('maps the browser transport string %s even off a plain Error', (raw) => {
    expect(draftPreviewErrorMessage(new Error(raw))).not.toContain(raw);
  });

  it('passes our own messages through, since they already read as sentences', () => {
    expect(draftPreviewErrorMessage(new Error('Preview returned no content')))
      .toBe('Preview returned no content');
    expect(draftPreviewErrorMessage(new Error('Refusing to send credentials to an embedded draft URL')))
      .toBe('Refusing to send credentials to an embedded draft URL');
  });

  it('falls back to the caller phrasing when there is nothing to report', () => {
    expect(draftPreviewErrorMessage(undefined)).toBe('Could not load preview');
    expect(draftPreviewErrorMessage({}, 'Could not load this draft')).toBe('Could not load this draft');
  });
});

/*
 * The CSV preview path had no coverage at all, which is how the three parsing
 * defects below survived. `.csv` is the only artifact type these
 * four exports serve, so a wrong cell here is a wrong table on screen.
 */
describe('parseCsv', () => {
  it('parses a header and its rows', () => {
    expect(parseCsv('id,name\n1,Ada\n2,Grace\n')).toEqual([
      ['id', 'name'],
      ['1', 'Ada'],
      ['2', 'Grace'],
    ]);
  });

  it('keeps commas, newlines and escaped quotes inside a quoted field', () => {
    expect(parseCsv('name,note\n"Ada, L","said ""hi""\nthen left"\n')).toEqual([
      ['name', 'note'],
      ['Ada, L', 'said "hi"\nthen left'],
    ]);
  });

  it('reads a stray quote mid-value as literal text', () => {
    // One bare quote used to open a quoted field that never closed, so every
    // remaining row collapsed into a single cell.
    expect(parseCsv('id,note\n1,part"ial\n2,fine\n')).toEqual([
      ['id', 'note'],
      ['1', 'part"ial'],
      ['2', 'fine'],
    ]);
    expect(parseCsv('id,note\n1,he said "hi" loudly\n')).toEqual([
      ['id', 'note'],
      ['1', 'he said "hi" loudly'],
    ]);
  });

  it('strips the UTF-8 BOM that spreadsheet exporters write', () => {
    expect(parseCsv('\uFEFFid,name\n1,Ada\n')[0]).toEqual(['id', 'name']);
  });

  it.each([
    ['CRLF', 'id,name\r\n1,Ada\r\n'],
    ['LF', 'id,name\n1,Ada\n'],
    ['CR only', 'id,name\r1,Ada\r'],
  ])('ends a row on %s line endings', (_label, text) => {
    expect(parseCsv(text)).toEqual([['id', 'name'], ['1', 'Ada']]);
  });

  it('stops scanning once it has the header plus `limit` rows', () => {
    const rows = parseCsv('id\n1\n2\n3\n4\n', 2);

    expect(rows).toEqual([['id'], ['1'], ['2']]);
  });

  it('keeps a trailing row that has no final newline', () => {
    expect(parseCsv('id,name\n1,Ada')).toEqual([['id', 'name'], ['1', 'Ada']]);
  });

  it('returns nothing for an empty file', () => {
    expect(parseCsv('')).toEqual([]);
  });
});

describe('countCsvRows', () => {
  it('counts the header with the data rows, which is what the notice reports', () => {
    expect(countCsvRows('id,name\n1,Ada\n2,Grace\n')).toBe(3);
  });

  it('counts a trailing row with no final newline', () => {
    expect(countCsvRows('id,name\n1,Ada')).toBe(2);
  });

  it('returns 0 for nothing to count', () => {
    expect(countCsvRows('')).toBe(0);
    expect(countCsvRows(undefined)).toBe(0);
  });

  /*
   * The two functions read the same file for the same screen: the table comes
   * from parseCsv, the "showing N of M" notice above it from countCsvRows. If
   * they disagree on quoting or line endings the notice contradicts the table,
   * so the shared rules are asserted together rather than once each.
   */
  it.each([
    ['plain', 'id,name\n1,Ada\n2,Grace\n'],
    ['no trailing newline', 'id,name\n1,Ada'],
    ['CRLF', 'id,name\r\n1,Ada\r\n'],
    ['CR only', 'id,name\r1,Ada\r2,Grace\r'],
    ['BOM', '\uFEFFid,name\n1,Ada\n'],
    ['newline inside a quoted field', 'id,note\n1,"two\nlines"\n'],
    ['stray quote', 'id,note\n1,part"ial\n2,fine\n'],
  ])('agrees with parseCsv on the row count for %s', (_label, text) => {
    expect(countCsvRows(text)).toBe(parseCsv(text).length);
  });

  // Keep in sync with SHARED_CASES in cowork-server tests/test_artifact_preview_csv.py:
  // the server counts the rows of a cut CSV by these same rules.
  const SHARED_CASES = [
    ['', 0],
    ['id,name', 1],
    ['id,name\n', 1],
    ['id,name\n1,Ada\n2,Grace\n', 3],
    ['id,name\n1,Ada', 2],
    ['\uFEFFid,name\n1,Ada\n', 2],
    ['\uFEFF"a,b",c\n1,2\n', 2],
    ['id,note\n1,"two\nlines"\n', 2],
    ['id,note\n1,"say ""hi""\nthere"\n', 2],
    ['id,note\n1,part"ial\n2,fine\n', 3],
    ['id,name\r1,Ada\r2,Grace\r', 3],
    ['id,name\r\n1,Ada\r\n', 2],
    ['"abc\n', 0],
  ];

  it.each(SHARED_CASES)('counts %j as %i records', (text, expected) => {
    expect(countCsvRows(text)).toBe(expected);
  });
});

describe('csvRowsToGfmTable', () => {
  it('renders the first row as the header with a separator under it', () => {
    expect(csvRowsToGfmTable([['id', 'name'], ['1', 'Ada']])).toBe(
      '| id | name |\n| --- | --- |\n| 1 | Ada |',
    );
  });

  it('escapes the backslash before the pipe, so neither breaks the table', () => {
    expect(csvRowsToGfmTable([['a'], ['x|y'], ['c:\\path']])).toBe(
      '| a |\n| --- |\n| x\\|y |\n| c:\\\\path |',
    );
  });

  it('collapses a line break inside a cell to a space', () => {
    expect(csvRowsToGfmTable([['note'], ['two\nlines'], ['crlf\r\nlines']])).toBe(
      '| note |\n| --- |\n| two lines |\n| crlf lines |',
    );
  });

  it('pads a short row and truncates a long one to the header width', () => {
    expect(csvRowsToGfmTable([['a', 'b'], ['1'], ['1', '2', '3']])).toBe(
      '| a | b |\n| --- | --- |\n| 1 |  |\n| 1 | 2 |',
    );
  });

  it('renders nothing for no rows', () => {
    expect(csvRowsToGfmTable([])).toBe('');
    expect(csvRowsToGfmTable(null)).toBe('');
  });
});

describe('CSV_PREVIEW_ROW_LIMIT', () => {
  it('caps the inline table at 100 rows', () => {
    expect(CSV_PREVIEW_ROW_LIMIT).toBe(100);
    expect(parseCsv(`id\n${'1\n'.repeat(500)}`, CSV_PREVIEW_ROW_LIMIT))
      .toHaveLength(CSV_PREVIEW_ROW_LIMIT + 1);
  });
});

describe('limitArtifactFrames', () => {
  const policy = (html) => new DOMParser().parseFromString(html, 'text/html')
    .querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content');
  const sources = (html) => policy(html).split(';').map((part) => part.trim().split(/\s+/));

  afterEach(() => previewListenerPossible.mockReturnValue(false));

  it('frames only what the shell allowed before live apps, in the head and on one line', () => {
    const html = limitArtifactFrames('<!doctype html><html><head><title>x</title></head><body><script>a()</script></body></html>');
    expect(policy(html)).toBe(artifactFramePolicy());
    for (const [, ...allowed] of sources(html)) {
      expect(allowed).not.toContain('http://*.localhost:*');
      expect(allowed.filter((source) => source.includes('*.localhost'))).toEqual([]);
    }
    expect(html.split('\n')).toHaveLength(1);
    expect(html.indexOf('Content-Security-Policy')).toBeLessThan(html.indexOf('<title>'));
  });

  it('frames preview listener hosts where a srcdoc base can point there', () => {
    previewListenerPossible.mockReturnValue(true);
    const [frames, children] = sources(limitArtifactFrames('<p>x</p>'));
    expect(frames).toContain('http://*.localhost:*');
    expect(children).toContain('http://*.localhost:*');
  });

  it('heads a document that has no head of its own', () => {
    expect(policy(limitArtifactFrames('<p>no head</p>'))).toBe(artifactFramePolicy());
  });

  it('passes an empty document through', () => {
    expect(limitArtifactFrames('')).toBe('');
    expect(limitArtifactFrames(undefined)).toBeUndefined();
  });
});

describe('summarizeCsvPreview', () => {
  const manyRows = (n) => `id,name\n${Array.from({ length: n }, (_, i) => `${i},row${i}\n`).join('')}`;

  it('counts an uncut file itself', () => {
    expect(summarizeCsvPreview(manyRows(150))).toMatchObject({ shownRows: 100, totalRows: 150, truncated: true });
    expect(summarizeCsvPreview(manyRows(30))).toMatchObject({ shownRows: 30, totalRows: 30, truncated: false });
  });

  it('takes the total of a cut file from the source', () => {
    const preview = summarizeCsvPreview(manyRows(150), { truncated: true, totalRows: 20_000 });

    expect(preview).toMatchObject({ shownRows: 100, totalRows: 20_000, truncated: true });
  });

  it('leaves the total of a cut file unknown when the source gave none', () => {
    const preview = summarizeCsvPreview(manyRows(150), { truncated: true, totalRows: null });

    expect(preview).toMatchObject({ shownRows: 100, totalRows: null, truncated: true });
  });

  it('never claims a cut file is shown whole', () => {
    const preview = summarizeCsvPreview(manyRows(30), { truncated: true, totalRows: 30 });

    expect(preview).toMatchObject({ shownRows: 30, totalRows: null, truncated: true });
  });

  it('drops the row the cut fell inside', () => {
    const preview = summarizeCsvPreview(`${manyRows(30)}30,par`, { truncated: true, totalRows: 20_000 });

    expect(preview.shownRows).toBe(30);
    expect(preview.markdown).not.toContain('par');
  });

  it('keeps the table when the cut leaves only part of the header', () => {
    const preview = summarizeCsvPreview('id,na', { truncated: true, totalRows: 20_000 });

    expect(preview).toMatchObject({ shownRows: 0, truncated: true });
  });

  it('returns null for nothing to show', () => {
    expect(summarizeCsvPreview('')).toBeNull();
  });
});

describe('csvPreviewNotice', () => {
  it('states the shown rows and the known total', () => {
    expect(csvPreviewNotice({ shownRows: 100, totalRows: 20_000, truncated: true })).toBe('Showing first 100 of 20,000 rows.');
  });

  it('says the file is larger than the preview when the total is unknown', () => {
    expect(csvPreviewNotice({ shownRows: 100, totalRows: null, truncated: true }))
      .toBe('Showing first 100 rows. The full file is larger than the preview.');
    expect(csvPreviewNotice({ shownRows: 1, totalRows: null, truncated: true }))
      .toBe('Showing first 1 row. The full file is larger than the preview.');
  });

  it('falls back to the generic text when no data row is shown', () => {
    expect(csvPreviewNotice({ shownRows: 0, totalRows: 20_000, truncated: true })).toBe('Preview is truncated.');
  });

  it('falls back to the generic text without a CSV table that leaves rows out', () => {
    expect(csvPreviewNotice(null)).toBe('Preview is truncated.');
    expect(csvPreviewNotice({ shownRows: 30, totalRows: 30, truncated: false })).toBe('Preview is truncated.');
  });
});
