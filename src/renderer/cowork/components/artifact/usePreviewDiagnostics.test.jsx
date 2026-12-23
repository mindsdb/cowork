import { useRef } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { addPreviewDiagnostic, normalizePreviewDiagnostic, usePreviewDiagnostics } from './usePreviewDiagnostics';

function Harness({ resetKey = 'a' }) {
  const iframeRef = useRef(null);
  const diagnostics = usePreviewDiagnostics(iframeRef, { enabled: true, resetKey });
  return (
    <>
      <iframe ref={iframeRef} title="Draft preview" srcDoc="<html></html>" />
      <output data-testid="count">{diagnostics.errors.length}</output>
      <output data-testid="first">{diagnostics.errors[0]?.message || ''}</output>
      <output data-testid="dismissed">{String(diagnostics.dismissed)}</output>
      <button type="button" onClick={diagnostics.dismiss}>Dismiss</button>
    </>
  );
}

function send(frame, data) {
  fireEvent(window, new MessageEvent('message', {
    source: frame.contentWindow,
    data: { source: 'anton-preview', ...data },
  }));
}

describe('usePreviewDiagnostics', () => {
  it('keeps an error that arrives before the frame load event', () => {
    // The failure this exists for happens during parse: the reset must key on
    // the shim's document-start, never on the iframe's load.
    render(<Harness />);
    const frame = screen.getByTitle('Draft preview');

    send(frame, { type: 'document-start' });
    send(frame, { type: 'error', message: 'SecurityError: localStorage', file: 'a.html', line: 44 });
    fireEvent.load(frame);

    expect(screen.getByTestId('count').textContent).toBe('1');
  });

  it('clears the list when a new document announces itself', () => {
    render(<Harness />);
    const frame = screen.getByTitle('Draft preview');

    send(frame, { type: 'error', message: 'old', file: 'a.html', line: 1 });
    send(frame, { type: 'document-start' });

    expect(screen.getByTestId('count').textContent).toBe('0');
  });

  it('clears the list when the previewed document changes', () => {
    const view = render(<Harness resetKey="a" />);
    const frame = screen.getByTitle('Draft preview');
    send(frame, { type: 'error', message: 'old', file: 'a.html', line: 1 });

    view.rerender(<Harness resetKey="b" />);

    expect(screen.getByTestId('count').textContent).toBe('0');
  });

  it('ignores a same-shaped message from another window', () => {
    render(<Harness />);
    fireEvent(window, new MessageEvent('message', {
      source: window,
      data: { source: 'anton-preview', type: 'error', message: 'spoof', file: '', line: 0 },
    }));

    expect(screen.getByTestId('count').textContent).toBe('0');
  });

  it('ignores a message that arrives while the iframe ref is still null', () => {
    // No frame to compare against means no legitimate source for the
    // message, so it must be rejected rather than accepted by default.
    function NoFrameHarness() {
      const iframeRef = useRef(null);
      const diagnostics = usePreviewDiagnostics(iframeRef, { enabled: true, resetKey: 'a' });
      return <output data-testid="count">{diagnostics.errors.length}</output>;
    }
    render(<NoFrameHarness />);

    fireEvent(window, new MessageEvent('message', {
      source: window,
      data: { source: 'anton-preview', type: 'error', message: 'spoof', file: '', line: 0 },
    }));

    expect(screen.getByTestId('count').textContent).toBe('0');
  });

  it('collapses a repeated error and keeps distinct ones', () => {
    render(<Harness />);
    const frame = screen.getByTitle('Draft preview');

    send(frame, { type: 'error', message: 'boom', file: 'a.html', line: 1 });
    send(frame, { type: 'error', message: 'boom', file: 'a.html', line: 1 });
    send(frame, { type: 'error', message: 'boom', file: 'a.html', line: 2 });

    expect(screen.getByTestId('count').textContent).toBe('2');
  });

  it('renders a resource failure as a readable sentence', () => {
    render(<Harness />);
    const frame = screen.getByTitle('Draft preview');

    send(frame, { type: 'resource', tagName: 'SCRIPT', url: 'https://cdn.example/echarts.js' });

    expect(screen.getByTestId('first').textContent)
      .toBe('Failed to load script https://cdn.example/echarts.js');
  });

  it('renders a policy violation as a readable sentence', () => {
    render(<Harness />);
    const frame = screen.getByTitle('Draft preview');

    send(frame, { type: 'csp', violatedDirective: 'script-src', blockedURI: 'https://cdn.example/x.js' });

    expect(screen.getByTestId('first').textContent)
      .toBe('Blocked by the page security policy (script-src): https://cdn.example/x.js');
  });

  it('reports a stylesheet the policy blocked once, not twice', () => {
    /* One blocked <link> fires the policy report and then the element's
       error event. Both are the same failed load. */
    render(<Harness />);
    const frame = screen.getByTitle('Draft preview');
    const url = 'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&display=swap';

    send(frame, { type: 'csp', violatedDirective: 'style-src-elem', blockedURI: url });
    send(frame, { type: 'resource', tagName: 'LINK', url });

    expect(screen.getByTestId('count').textContent).toBe('1');
    expect(screen.getByTestId('first').textContent)
      .toBe(`Blocked by the page security policy (style-src-elem): ${url}`);
  });

  it('replaces a failed script with the policy report that explains it', () => {
    /* A static synchronous <script src> fires in the other order: the
       element's error event first, then the policy report. */
    render(<Harness />);
    const frame = screen.getByTitle('Draft preview');
    const url = 'https://cdn.example/echarts.js';

    send(frame, { type: 'resource', tagName: 'SCRIPT', url });
    send(frame, { type: 'csp', violatedDirective: 'script-src-elem', blockedURI: url });

    expect(screen.getByTestId('count').textContent).toBe('1');
    expect(screen.getByTestId('first').textContent)
      .toBe(`Blocked by the page security policy (script-src-elem): ${url}`);
  });

  it('pairs a policy report with its element when the element URL has a fragment', () => {
    render(<Harness />);
    const frame = screen.getByTitle('Draft preview');

    send(frame, { type: 'csp', violatedDirective: 'img-src', blockedURI: 'https://images.example.com/hero.png' });
    send(frame, { type: 'resource', tagName: 'IMG', url: 'https://images.example.com/hero.png#top' });

    expect(screen.getByTestId('count').textContent).toBe('1');
  });

  it('keeps failures for different loads apart', () => {
    /* Inline violations carry no URL to pair on, and a failed load with no
       policy report behind it (a 404) is its own failure. */
    render(<Harness />);
    const frame = screen.getByTitle('Draft preview');

    send(frame, { type: 'csp', violatedDirective: 'script-src-elem', blockedURI: 'inline' });
    send(frame, { type: 'csp', violatedDirective: 'style-src-attr', blockedURI: 'inline' });
    send(frame, { type: 'csp', violatedDirective: 'script-src-elem', blockedURI: 'https://cdn.example/a.js' });
    send(frame, { type: 'resource', tagName: 'SCRIPT', url: 'https://cdn.example/b.js' });

    expect(screen.getByTestId('count').textContent).toBe('4');
  });

  it('ignores a message type it does not know', () => {
    render(<Harness />);
    const frame = screen.getByTitle('Draft preview');

    send(frame, { type: 'not-a-real-type', message: 'should not show' });

    expect(screen.getByTestId('count').textContent).toBe('0');
  });

  it('drops a resource failure with no url instead of showing a bare sentence', () => {
    render(<Harness />);
    const frame = screen.getByTitle('Draft preview');

    send(frame, { type: 'resource', tagName: 'SCRIPT' });

    expect(screen.getByTestId('count').textContent).toBe('0');
  });

  it('drops a csp violation with no directive and no blocked URI', () => {
    render(<Harness />);
    const frame = screen.getByTitle('Draft preview');

    send(frame, { type: 'csp', violatedDirective: '', blockedURI: '' });

    expect(screen.getByTestId('count').textContent).toBe('0');
  });

  it('caps a message at 300 characters, matching the server cap', () => {
    render(<Harness />);
    const frame = screen.getByTitle('Draft preview');

    send(frame, { type: 'error', message: 'x'.repeat(500), file: 'a.html', line: 1 });

    expect(screen.getByTestId('first').textContent.length).toBe(300);
  });

  it('keeps the same errors array identity for a burst of document-start on an already-empty list', () => {
    // A page looping postMessage({type:'document-start'}) used to call
    // setErrors([]) unconditionally, allocating a fresh array every time and
    // forcing the whole viewer to re-render on every message. Asserting on
    // identity rather than render count sidesteps React's documented "may
    // still render this one component once before bailing out" nuance for
    // the very first no-op update.
    const seenArrays = [];
    function IdentityHarness() {
      const iframeRef = useRef(null);
      const diagnostics = usePreviewDiagnostics(iframeRef, { enabled: true, resetKey: 'a' });
      seenArrays.push(diagnostics.errors);
      return <iframe ref={iframeRef} title="Identity preview" srcDoc="<html></html>" />;
    }
    render(<IdentityHarness />);
    const frame = screen.getByTitle('Identity preview');
    const baselineIndex = seenArrays.length - 1;
    const baselineArray = seenArrays[baselineIndex];

    send(frame, { type: 'document-start' });
    send(frame, { type: 'document-start' });
    send(frame, { type: 'document-start' });

    // Only what got captured from here on is in scope: mount itself already
    // allocates one array (unrelated to this fix), which is exactly why the
    // baseline is taken after mount rather than compared against it.
    seenArrays.slice(baselineIndex + 1).forEach((arr) => expect(arr).toBe(baselineArray));
  });

  it('stays dismissed across a document-start restart, but not for a new error', () => {
    // document-start is the shim re-announcing the same resetKey (no reload,
    // no save) — a dismissal survives that. A save changes resetKey instead,
    // which is covered separately below and does clear the dismissal.
    render(<Harness />);
    const frame = screen.getByTitle('Draft preview');
    send(frame, { type: 'error', message: 'boom', file: 'a.html', line: 1 });

    act(() => { screen.getByText('Dismiss').click(); });
    expect(screen.getByTestId('dismissed').textContent).toBe('true');

    send(frame, { type: 'document-start' });
    send(frame, { type: 'error', message: 'boom', file: 'a.html', line: 1 });
    expect(screen.getByTestId('dismissed').textContent).toBe('true');

    send(frame, { type: 'error', message: 'another', file: 'a.html', line: 9 });
    expect(screen.getByTestId('dismissed').textContent).toBe('false');
  });

  it('clears a dismissal when resetKey changes, even for the same failure', () => {
    // A save bumps the cache-busting nonce, which changes resetKey — unlike
    // document-start, this is not treated as "the same document restarting".
    const view = render(<Harness resetKey="a" />);
    const frame = screen.getByTitle('Draft preview');
    send(frame, { type: 'error', message: 'boom', file: 'a.html', line: 1 });
    act(() => { screen.getByText('Dismiss').click(); });
    expect(screen.getByTestId('dismissed').textContent).toBe('true');

    view.rerender(<Harness resetKey="b" />);
    send(frame, { type: 'error', message: 'boom', file: 'a.html', line: 1 });

    expect(screen.getByTestId('dismissed').textContent).toBe('false');
  });

  it('collects the new shim types alongside script errors', () => {
    render(<Harness />);
    const frame = screen.getByTitle('Draft preview');

    send(frame, { type: 'rejection', message: 'boom' });
    send(frame, { type: 'console', message: 'TypeError: a is undefined', file: 'app.js', line: 4 });
    send(frame, { type: 'http', message: 'GET /api/x → 502: bad gateway', url: '/api/x' });

    expect(screen.getByTestId('count').textContent).toBe('3');
    expect(screen.getByTestId('first').textContent).toBe('Unhandled promise rejection: boom');
  });
});

describe('normalizePreviewDiagnostic: the shim types added for the agent check (ENG-4207)', () => {
  it('says what a rejection was, once', () => {
    expect(normalizePreviewDiagnostic({ type: 'rejection', message: 'Failed to fetch', file: 'a.js', line: '7' }))
      .toEqual({ type: 'rejection', message: 'Unhandled promise rejection: Failed to fetch', file: 'a.js', line: 7, url: '' });
    expect(normalizePreviewDiagnostic({ type: 'rejection', message: 'Unhandled promise rejection: x' }).message)
      .toBe('Unhandled promise rejection: x');
    expect(normalizePreviewDiagnostic({ type: 'rejection', message: '  ' })).toBeNull();
  });

  it('keeps a console error as the page printed it, with its location', () => {
    expect(normalizePreviewDiagnostic({ type: 'console', message: ' RangeError: bad length ', file: 'lib.js', line: 12 }))
      .toEqual({ type: 'console', message: 'RangeError: bad length', file: 'lib.js', line: 12, url: '' });
  });

  it("keeps a failed request's sentence, or builds it from the parts", () => {
    expect(normalizePreviewDiagnostic({ type: 'http', message: 'POST /api/save → 500: oops', url: '/api/save' }))
      .toEqual({ type: 'http', message: 'POST /api/save → 500: oops', file: '', line: 0, url: '/api/save' });
    expect(normalizePreviewDiagnostic({ type: 'http', method: 'post', url: '/api/save', status: 503, body: 'x'.repeat(400) }).message)
      .toBe(`POST /api/save → 503: ${'x'.repeat(300)}`);
    expect(normalizePreviewDiagnostic({ type: 'http', url: '/api/a', status: 500 }).message).toBe('GET /api/a → 500');
    expect(normalizePreviewDiagnostic({ type: 'http', url: '', status: 500 })).toBeNull();
  });

  it('holds console and http entries to five each, so they never crowd out a script error', () => {
    let list = [];
    for (let i = 0; i < 8; i += 1) {
      list = addPreviewDiagnostic(list, normalizePreviewDiagnostic({ type: 'console', message: `Error: ${i}` }));
      list = addPreviewDiagnostic(list, normalizePreviewDiagnostic({ type: 'http', url: `/api/${i}`, status: 500 }));
    }
    list = addPreviewDiagnostic(list, normalizePreviewDiagnostic({ type: 'error', message: 'ReferenceError: x' }));

    expect(list.filter((e) => e.type === 'console')).toHaveLength(5);
    expect(list.filter((e) => e.type === 'http')).toHaveLength(5);
    expect(list[list.length - 1].message).toBe('ReferenceError: x');
  });

  it('collapses a repeated rejection', () => {
    const entry = normalizePreviewDiagnostic({ type: 'rejection', message: 'boom' });
    expect(addPreviewDiagnostic([entry], { ...entry })).toHaveLength(1);
  });
});

describe('preview listener capability in reports', () => {
  const base = 'http://a1.localhost:41000/_t/v1.SECRET.sig';

  it('is redacted from a failed resource before the report is stored', () => {
    render(<Harness />);
    send(screen.getByTitle('Draft preview'), { type: 'resource', tagName: 'img', url: `${base}/pic.png` });

    expect(screen.getByTestId('first').textContent)
      .toBe('Failed to load img http://a1.localhost:41000/_t/…/pic.png');
    expect(normalizePreviewDiagnostic({ type: 'resource', url: `${base}/pic.png` }).url)
      .toBe('http://a1.localhost:41000/_t/…/pic.png');
  });

  it('is redacted from a script error message and file', () => {
    const entry = normalizePreviewDiagnostic({
      type: 'error', message: `boom at ${base}/app.js and ${base}`, file: `${base}/app.js`, line: 3,
    });

    expect(entry.file).toBe('http://a1.localhost:41000/_t/…/app.js');
    expect(entry.message).not.toContain('SECRET');
  });

  it('is redacted before the message is cut', () => {
    render(<Harness />);
    send(screen.getByTitle('Draft preview'), {
      type: 'error', message: `${'x'.repeat(260)} ${base}/app.js`, file: '', line: 1,
    });

    expect(screen.getByTestId('first').textContent).not.toContain('SECRET');
    expect(screen.getByTestId('first').textContent).toContain('/_t/…/app.js');
  });
});
