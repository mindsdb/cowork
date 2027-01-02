import { afterEach, describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

// MarkdownContent pulls in the platform host bridge, the skills store, and
// the code/table renderers. None are relevant to math rendering, so stub
// them to keep the test focused on the remark-math + rehype-katex pipeline.
// The host bridge is stubbed once, below, together with the `isWeb` gate.
// Keep it that way: two `vi.mock()` calls for one path do not merge, they race,
// and the loser taking `isWeb` with it fails every web case in this file.
// A spy, so the memo test below can count MarkdownContent renders.
const useSkillNames = vi.hoisted(() => vi.fn(() => new Set()));
vi.mock('../../lib/skillsStore', () => ({ useSkillNames }));
vi.mock('./MarkdownCode', () => ({
  MarkdownCode: (props) => <code>{props.children}</code>,
}));
vi.mock('./MarkdownTable', () => ({
  MarkdownTable: (p) => <table {...p} />,
  TableHead: (p) => <th {...p} />,
  TableCell: (p) => <td {...p} />,
  TableRow: (p) => <tr {...p} />,
  TableHeader: (p) => <thead {...p} />,
  TableBody: (p) => <tbody {...p} />,
}));

// Flippable surface: the plugin passes `host.isWeb` into isArtifactLocalPath,
// and the two ENG-2421 end-to-end cases below need to prove BOTH sides of that
// gate — with a hard-coded value, dropping the flag pass would stay green.
// The `openExternal` stub lives here too, so this stays the only host mock.
const hostState = vi.hoisted(() => ({ isWeb: false }));
vi.mock('../../../platform/host', async (importOriginal) => {
  const mod = await importOriginal();
  return {
    ...mod,
    host: { ...mod.host, openExternal: vi.fn(), get isWeb() { return hostState.isWeb; } },
  };
});

import { MarkdownContent } from './MarkdownContent';
import { normalizeMathDelimiters } from './readerPipeline';
import { isArtifactLocalPath } from './markdownLinks';

describe('normalizeMathDelimiters', () => {
  it('rewrites inline \\(…\\) to single-line $$…$$', () => {
    expect(normalizeMathDelimiters('where \\(a\\) is real')).toBe('where $$a$$ is real');
  });

  it('rewrites display \\[…\\] to a fenced $$ block', () => {
    expect(normalizeMathDelimiters('\\[ x=1 \\]')).toBe('\n\n$$\nx=1\n$$\n\n');
  });

  it('handles several inline formulas on one line', () => {
    expect(normalizeMathDelimiters('\\(a\\) and \\(b\\)')).toBe('$$a$$ and $$b$$');
  });

  it('rewrites pandoc-valid single-$ inline math to $$…$$', () => {
    expect(normalizeMathDelimiters('plane $s = \\sigma + it$.')).toBe('plane $$s = \\sigma + it$$.');
    expect(normalizeMathDelimiters('to $\\zeta(s) = 0$ (x)')).toBe('to $$\\zeta(s) = 0$$ (x)');
    expect(normalizeMathDelimiters('$a$ and $b$')).toBe('$$a$$ and $$b$$');
    // Leading-digit single-$ is currency-ambiguous → left literal…
    expect(normalizeMathDelimiters('the $2\\pi r$ term')).toBe('the $2\\pi r$ term');
    // …but the unambiguous \(…\) form always converts, digit or not.
    expect(normalizeMathDelimiters('the \\(2\\pi r\\) term')).toBe('the $$2\\pi r$$ term');
  });

  it('leaves currency ($ followed by digit) as literal text', () => {
    // Single $, no closing → untouched.
    expect(normalizeMathDelimiters('a $1 million prize')).toBe('a $1 million prize');
    // Paired, but the middle $ is followed by a digit → not a valid close.
    expect(normalizeMathDelimiters('from $5 to $10 total')).toBe('from $5 to $10 total');
    expect(normalizeMathDelimiters('costs $20,000 and $30,000')).toBe('costs $20,000 and $30,000');
  });

  it('does not disturb existing $$…$$ display pairs', () => {
    expect(normalizeMathDelimiters('block $$x = 1$$ here')).toBe('block $$x = 1$$ here');
  });

  it('trims whitespace inside the delimiters', () => {
    expect(normalizeMathDelimiters('\\(  x = 1  \\)')).toBe('$$x = 1$$');
  });

  it('leaves fenced code blocks untouched', () => {
    const src = 'before \\(a\\)\n```\nregex: \\(group\\)\n```\nafter \\[b\\]';
    const out = normalizeMathDelimiters(src);
    expect(out).toContain('```\nregex: \\(group\\)\n```'); // code preserved verbatim
    expect(out.startsWith('before $$a$$')).toBe(true); // prose still converted
    expect(out).toContain('after $$b$$'); // in-line \[b\] → inline (not block)
  });

  // ── Review regression tests (PR #486) ──────────────────────────────────
  // Finding 1: code constructs must survive, not just triple-backtick fences.
  it('does not rewrite delimiters inside inline code spans or tilde fences', () => {
    expect(normalizeMathDelimiters('write `$x$` or `\\(y\\)` for math'))
      .toBe('write `$x$` or `\\(y\\)` for math');
    expect(normalizeMathDelimiters('~~~\n$x$ and \\[y\\]\n~~~'))
      .toBe('~~~\n$x$ and \\[y\\]\n~~~');
  });

  // Finding 2: display math must not break out of its Markdown container.
  it('keeps display math inside blockquotes / list items (inline fallback)', () => {
    expect(normalizeMathDelimiters('> \\[x\\]')).toBe('> $$x$$');
    expect(normalizeMathDelimiters('- item \\[x\\]')).toBe('- item $$x$$');
    // Standalone display still becomes a block (→ centered display math).
    expect(normalizeMathDelimiters('p\n\n\\[ x=1 \\]\n\np')).toContain('$$\nx=1\n$$');
  });

  // Finding 2 follow-up: stashing code must not lose the line's real context.
  // A code span before display math on a container line must not fool the
  // "own line" test into promoting the formula to a block outside the quote.
  it('preserves line context across stashed code spans', () => {
    expect(normalizeMathDelimiters('> `x` \\[x^2\\]')).toBe('> `x` $$x^2$$');
    expect(normalizeMathDelimiters('- `y` \\[z\\]')).toBe('- `y` $$z$$');
  });

  // Finding 3: a currency $ must never be reused as a math opener.
  it('does not pair a currency $ with a later math opener', () => {
    // $5 cannot open (followed by a digit); $x$ still renders on its own.
    expect(normalizeMathDelimiters('It costs $5;($x$ is the variable).'))
      .toBe('It costs $5;($$x$$ is the variable).');
  });

  it('is a no-op (fast path) when no math delimiters are present', () => {
    const src = 'plain text with no math at all';
    expect(normalizeMathDelimiters(src)).toBe(src);
  });

  it('tolerates empty / non-string input', () => {
    expect(normalizeMathDelimiters('')).toBe('');
    expect(normalizeMathDelimiters(null)).toBe(null);
    expect(normalizeMathDelimiters(undefined)).toBe(undefined);
  });
});

// ENG-1636: anton sometimes emits a finished file's local path (or a
// fabricated sandbox: URL) as a "download" link. It never resolves in chat, so
// the renderer neutralizes it and points the user at the Live Artifacts panel
// instead of leaving a dead link.
describe('isArtifactLocalPath', () => {
  it('detects Windows drive paths (forward or back slash)', () => {
    expect(isArtifactLocalPath('C:\\Users\\roland\\.anton\\artifacts\\x\\f.xlsx')).toBe(true);
    expect(isArtifactLocalPath('C:/Users/roland/f.xlsx')).toBe(true);
    expect(isArtifactLocalPath('d:\\data\\out.csv')).toBe(true);
  });

  it('detects file: and fabricated sandbox: URLs', () => {
    expect(isArtifactLocalPath('file:///Users/me/f.xlsx')).toBe(true);
    expect(isArtifactLocalPath('sandbox:/mnt/data/f.xlsx')).toBe(true);
    expect(isArtifactLocalPath('SANDBOX:/mnt/data/f.xlsx')).toBe(true);
  });

  it('detects POSIX artifact / .cowork paths that would sneak past the scheme check', () => {
    expect(isArtifactLocalPath('/Users/tzuchunlin/.cowork/projects/general/.anton/artifacts/x/f.xlsx')).toBe(true);
    expect(isArtifactLocalPath('/home/me/.anton/artifacts/x/f.xlsx')).toBe(true);
  });

  it('leaves legitimate links and non-string input alone', () => {
    expect(isArtifactLocalPath('https://example.com/report.xlsx')).toBe(false);
    expect(isArtifactLocalPath('/settings')).toBe(false); // web-mode route
    expect(isArtifactLocalPath('mailto:a@b.com')).toBe(false);
    expect(isArtifactLocalPath('')).toBe(false);
    expect(isArtifactLocalPath(null)).toBe(false);
    expect(isArtifactLocalPath(undefined)).toBe(false);
  });

  it('does NOT swallow a real web link whose path merely contains the marker', () => {
    // A published/served URL can legitimately contain these segments; it must
    // stay clickable, not get neutralized by the substring test.
    expect(isArtifactLocalPath('https://cdn.example.com/.cowork/asset.png')).toBe(false);
    expect(isArtifactLocalPath('https://pub.example.com/.anton/artifacts/x/index.html')).toBe(false);
    expect(isArtifactLocalPath('http://127.0.0.1:26866/api/v1/artifacts/x/budget.xlsx')).toBe(false);
  });

  it('catches a bare relative artifact path (no scheme)', () => {
    expect(isArtifactLocalPath('.anton/artifacts/x/budget.xlsx')).toBe(true);
  });
});

describe('isArtifactLocalPath — dead-by-construction pod shapes (ENG-2421)', () => {
  /*
   * The scratchpad pod hands the agent loopback URLs and /mnt/… paths that are
   * real INSIDE the pod and dead from the user's browser. Four users hit these
   * as live links in one week — two shapes slipped the neutraliser: loopback
   * escaped through the https? early-return, and bare /mnt/ missed both
   * POSIX markers.
   */
  it('neutralises loopback http(s) on web, where it points at the user\'s own machine', () => {
    expect(isArtifactLocalPath('http://127.0.0.1:8000/dashboard.html', { web: true })).toBe(true);
    expect(isArtifactLocalPath('http://localhost:3000/', { web: true })).toBe(true);
    expect(isArtifactLocalPath('HTTP://LOCALHOST:3000/', { web: true })).toBe(true);
    expect(isArtifactLocalPath('https://127.0.0.5/report.zip', { web: true })).toBe(true); // whole 127/8 range
    // URL normalisation makes shorthand loopback spellings the same dotted quad.
    expect(isArtifactLocalPath('http://127.1:8000/x', { web: true })).toBe(true);
    expect(isArtifactLocalPath('http://2130706433/x', { web: true })).toBe(true); // decimal 127.0.0.1
    expect(isArtifactLocalPath('http://0.0.0.0:8000/a', { web: true })).toBe(true);
    expect(isArtifactLocalPath('http://[::1]:8000/a', { web: true })).toBe(true);
    // RFC 6761: every name under .localhost is loopback, and a trailing root
    // dot is the same name (review finding on #956).
    expect(isArtifactLocalPath('http://app.localhost:3000/', { web: true })).toBe(true);
    expect(isArtifactLocalPath('http://localhost.:3000/', { web: true })).toBe(true);
    expect(isArtifactLocalPath('http://app.localhost.:3000/', { web: true })).toBe(true);
    expect(isArtifactLocalPath('http://127.0.0.1.:8000/x', { web: true })).toBe(true);
  });

  it('keeps a link to the same self-hosted stack live from a page that stack serves, on web', () => {
    // The stack's edge serves cowork., view. and app<n>.view.localhost on one port.
    const page = new URL('http://cowork.localhost:8080/chat/42');
    expect(isArtifactLocalPath('http://view.localhost:8080/a/3f9c2e', { web: true, page })).toBe(false);
    expect(isArtifactLocalPath('http://app1.view.localhost:8080/', { web: true, page })).toBe(false);
    // The runtime's own port, another port or scheme, and bare loopback names stay inert.
    expect(isArtifactLocalPath('http://127.0.0.1:41043/', { web: true, page })).toBe(true);
    expect(isArtifactLocalPath('http://view.localhost:3000/a/3f9c2e', { web: true, page })).toBe(true);
    expect(isArtifactLocalPath('https://view.localhost:8080/a/3f9c2e', { web: true, page })).toBe(true);
    expect(isArtifactLocalPath('http://localhost:8080/', { web: true, page })).toBe(true);
    expect(isArtifactLocalPath('http://127.0.0.1:8080/', { web: true, page })).toBe(true);
    // A page on a bare loopback name or a real host is no stack page: every loopback link stays inert.
    for (const other of ['http://localhost:8080/', 'https://cowork.example.com/']) {
      expect(isArtifactLocalPath('http://view.localhost:8080/a/3f9c2e', { web: true, page: new URL(other) })).toBe(true);
    }
  });

  it('keeps loopback clickable on desktop, where the sidecar and app dev servers are real', () => {
    expect(isArtifactLocalPath('http://127.0.0.1:26866/api/v1/artifacts/x/budget.xlsx', { web: false })).toBe(false);
    expect(isArtifactLocalPath('http://localhost:3000/', { web: false })).toBe(false);
    // The bare call IS the desktop behaviour — the default must never widen.
    expect(isArtifactLocalPath('http://localhost:3000/')).toBe(false);
  });

  it('does not swallow real remote links on web — the https bail still guards', () => {
    expect(isArtifactLocalPath('https://example.com/report.xlsx', { web: true })).toBe(false);
    expect(isArtifactLocalPath('https://view.mindshub.ai/r/abc', { web: true })).toBe(false);
    expect(isArtifactLocalPath('https://pub.example.com/.anton/artifacts/x/index.html', { web: true })).toBe(false);
    // A REGISTERED domain that merely starts with "127." — the loopback test
    // must match the full dotted quad, not the string prefix (review finding).
    expect(isArtifactLocalPath('https://127.net/logo.png', { web: true })).toBe(false);
    expect(isArtifactLocalPath('http://127.0.0.1.evil.example/x', { web: true })).toBe(false);
    // ".localhost" must be a SUFFIX LABEL match, not a substring anywhere.
    expect(isArtifactLocalPath('https://localhost.example.com/x', { web: true })).toBe(false);
    expect(isArtifactLocalPath('https://mylocalhost.com/x', { web: true })).toBe(false);
  });

  it('catches a bare /mnt pod path on every surface', () => {
    expect(isArtifactLocalPath('/mnt/cowork-shared/projects/acme/dashboard.html')).toBe(true);
    expect(isArtifactLocalPath('/mnt/data/out/report.zip', { web: true })).toBe(true);
  });

  it('leaves ordinary absolute routes and near-misses alone', () => {
    expect(isArtifactLocalPath('/settings', { web: true })).toBe(false);
    expect(isArtifactLocalPath('/mnt-docs/file', { web: true })).toBe(false); // anchor is the /mnt/ segment
    expect(isArtifactLocalPath('docs/mnt/file', { web: true })).toBe(false);
  });

  it('covers all four shapes users were handed (regression set, ENG-2421)', () => {
    expect(isArtifactLocalPath('sandbox:/mnt/cowork-shared/x/f.xlsx', { web: true })).toBe(true);
    expect(isArtifactLocalPath('file:///mnt/cowork-shared/x/f.xlsx', { web: true })).toBe(true);
    expect(isArtifactLocalPath('http://127.0.0.1:8000/f.xlsx', { web: true })).toBe(true);
    expect(isArtifactLocalPath('/mnt/cowork-shared/x/f.xlsx', { web: true })).toBe(true);
  });
});

describe('MarkdownContent artifact-local-path backstop (end-to-end)', () => {
  const PANEL_HINT = 'Artifacts panel';

  it('renders a POSIX artifact path as inert text pointing at the panel, not a link', () => {
    const path = '/Users/me/.cowork/projects/general/.anton/artifacts/x/Scorecard.xlsx';
    const { container } = render(
      <MarkdownContent text={`[Download Scorecard.xlsx](${path})`} complete />,
    );
    const span = container.querySelector(`span[title*="${PANEL_HINT}"]`);
    expect(container.querySelector('a')).toBeNull(); // no clickable/dead link
    expect(container.textContent).toContain('Download Scorecard.xlsx'); // text kept
    expect(span).not.toBeNull();
    expect(span.getAttribute('href')).toBeNull(); // wrapper can never navigate
  });

  it('renders a pod loopback link as inert panel text on web (ENG-2421)', () => {
    hostState.isWeb = true;
    try {
      const { container } = render(
        <MarkdownContent text={'[Download it here](http://127.0.0.1:8000/dashboard.html)'} complete isAssistant />,
      );
      expect(container.querySelector('a')).toBeNull();
      expect(container.querySelector(`span[title*="${PANEL_HINT}"]`)).not.toBeNull();
      expect(container.textContent).toContain('Download it here');
    } finally {
      hostState.isWeb = false;
    }
  });

  it('renders a published link from the same stack as a live link on a self-hosted page', () => {
    hostState.isWeb = true;
    const before = window.location.href;
    window.happyDOM.setURL('http://cowork.localhost:8080/chat/42');
    try {
      const { container } = render(
        <MarkdownContent
          text={'[Open the demo](http://view.localhost:8080/a/3f9c2e) or [the backend](http://127.0.0.1:41043/).'}
          complete
          isAssistant
        />,
      );
      const links = container.querySelectorAll('a');
      expect(links.length).toBe(1);
      expect(links[0].getAttribute('href')).toBe('http://view.localhost:8080/a/3f9c2e');
      expect(container.querySelector(`span[title*="${PANEL_HINT}"]`).textContent).toBe('the backend');
    } finally {
      window.happyDOM.setURL(before);
      hostState.isWeb = false;
    }
  });

  it('neutralises REFERENCE-style pod links too — the URL lives on a definition node (review finding)', () => {
    hostState.isWeb = true;
    try {
      const text = [
        'Your files: [download the report][r] and [open the app][a].',
        '',
        '[r]: /mnt/cowork-shared/projects/acme/report.zip',
        '[a]: http://localhost:3000/',
      ].join('\n');
      const { container } = render(<MarkdownContent text={text} complete isAssistant />);
      expect(container.querySelector('a')).toBeNull();
      expect(container.querySelectorAll(`span[title*="${PANEL_HINT}"]`).length).toBe(2);
      expect(container.textContent).toContain('download the report');
    } finally {
      hostState.isWeb = false;
    }
  });

  it('leaves a reference-style link to a real URL clickable', () => {
    hostState.isWeb = true;
    try {
      const text = 'See [the docs][d].\n\n[d]: https://example.com/docs';
      const { container } = render(<MarkdownContent text={text} complete />);
      const a = container.querySelector('a');
      expect(a).not.toBeNull();
      expect(a.getAttribute('href')).toBe('https://example.com/docs');
    } finally {
      hostState.isWeb = false;
    }
  });

  it('resolves reference variants the agent actually writes: mixed case, shortcut, shared definition', () => {
    hostState.isWeb = true;
    try {
      // mdast normalises identifiers, so [Download][T] matches [t]: …;
      // shortcut references ([t] alone) and several references sharing one
      // definition are all real agent-emitted shapes (adversarial probe set).
      const text = [
        '[Download][T], go to [t] now, and [a copy][t].',
        '',
        '[t]: /mnt/cowork-shared/x/f.zip',
      ].join('\n');
      const { container } = render(<MarkdownContent text={text} complete />);
      expect(container.querySelector('a')).toBeNull();
      expect(container.querySelectorAll(`span[title*="${PANEL_HINT}"]`).length).toBe(3);
    } finally {
      hostState.isWeb = false;
    }
  });

    it('resolves a duplicate definition from the FIRST occurrence — pod path first neutralises', () => {
    // CommonMark: the FIRST definition wins and is what the anchor renders;
    // a last-wins collection judged the other URL (review finding, round 2).
    hostState.isWeb = true;
    try {
      const { container } = render(<MarkdownContent
        text={'[x][r]\n\n[r]: /mnt/a\n\n[r]: https://example.com/a'} complete />);
      expect(container.querySelector('a')).toBeNull();
      expect(container.querySelectorAll(`span[title*="${PANEL_HINT}"]`).length).toBe(1);
    } finally { hostState.isWeb = false; }
  });

  it('keeps a remote FIRST definition live even when a pod path follows', () => {
    hostState.isWeb = true;
    try {
      const { container } = render(<MarkdownContent
        text={'[x][r]\n\n[r]: https://example.com/a\n\n[r]: /mnt/a'} complete />);
      const a = container.querySelector('a');
      expect(a).not.toBeNull();
      expect(a.getAttribute('href')).toBe('https://example.com/a');
    } finally { hostState.isWeb = false; }
  });

    it('neutralises a BARE loopback URL in prose (GFM autolink literal) and keeps bare remote URLs live', () => {
    // Agents paste raw URLs constantly; remark-gfm turns them into link nodes,
    // so the guard must cover them (round-3 adversarial probe set).
    hostState.isWeb = true;
    try {
      const { container } = render(<MarkdownContent
        text={'Open http://127.0.0.1:8000/dash.html or see https://example.com/docs.'} complete isAssistant />);
      const a = container.querySelectorAll('a');
      expect(a.length).toBe(1);
      expect(a[0].getAttribute('href')).toBe('https://example.com/docs');
      expect(container.querySelectorAll(`span[title*="${PANEL_HINT}"]`).length).toBe(1);
    } finally { hostState.isWeb = false; }
  });

  it('neutralises pod links inside GFM table cells, inline and reference-style', () => {
    hostState.isWeb = true;
    try {
      const t = [
        '| file | link |',
        '|---|---|',
        '| model | [download](/mnt/x/model.xlsx) |',
        '| data  | [grab][r] |',
        '',
        '[r]: http://127.0.0.1:9999/f',
      ].join('\n');
      const { container } = render(<MarkdownContent text={t} complete isAssistant />);
      expect(container.querySelector('a')).toBeNull();
      expect(container.querySelectorAll(`span[title*="${PANEL_HINT}"]`).length).toBe(2);
    } finally { hostState.isWeb = false; }
  });

    it('leaves images to pod paths alone — deliberately out of scope (no live link is claimed)', () => {
    hostState.isWeb = true;
    try {
      const text = '![chart](/mnt/x/chart.png) and ![plot][i]\n\n[i]: /mnt/x/plot.png';
      const { container } = render(<MarkdownContent text={text} complete />);
      // Not neutralised into panel spans, and no anchor is created either —
      // an <img> to an unreachable path is a broken image, not a false
      // delivery claim. Pinned so the scope decision is explicit, not an
      // omission (re-review on #956).
      expect(container.querySelectorAll(`span[title*="${PANEL_HINT}"]`).length).toBe(0);
      expect(container.querySelector('a')).toBeNull();
    } finally {
      hostState.isWeb = false;
    }
  });

    it('keeps a USER-typed loopback link live on web — only assistant output is neutralised', () => {
    hostState.isWeb = true;
    try {
      const { container } = render(<MarkdownContent
        text={'my dev server: [app](http://localhost:3000/)'} complete variant="user" enableForms={false} enableCharts={false} />);
      const a = container.querySelector('a');
      expect(a).not.toBeNull();
      expect(a.getAttribute('href')).toBe('http://localhost:3000/');
    } finally { hostState.isWeb = false; }
  });

  it('keeps a loopback link in a non-assistant Markdown document live on web', () => {
    // Artifact/document previews render through the same component with the
    // default isAssistant=false — a doc describing localhost services must not
    // get the Live Artifacts tooltip (review finding, round 3). Pod PATH
    // shapes stay neutralised everywhere; only loopback is assistant-scoped.
    hostState.isWeb = true;
    try {
      const { container } = render(<MarkdownContent
        text={'Run it at [dev](http://127.0.0.1:8000/) — output lands in [f](/mnt/x/f.zip)'} complete />);
      const a = container.querySelector('a');
      expect(a).not.toBeNull();
      expect(a.getAttribute('href')).toBe('http://127.0.0.1:8000/');
      expect(container.querySelectorAll(`span[title*="${PANEL_HINT}"]`).length).toBe(1); // the /mnt link
    } finally { hostState.isWeb = false; }
  });

    it('keeps a reference-style loopback link clickable on desktop', () => {
    const text = '[open the app][a]\n\n[a]: http://localhost:3000/';
    const { container } = render(<MarkdownContent text={text} complete />);
    expect(container.querySelector('a')).not.toBeNull();
  });

    it('keeps the same loopback link clickable on desktop, where it can be real', () => {
    // hostState.isWeb is false here — the sidecar and a fullstack app's dev
    // server genuinely answer on loopback on desktop, so the net must not fire.
    const { container } = render(
      <MarkdownContent text={'[open the app](http://localhost:3000/)'} complete />,
    );
    const a = container.querySelector('a');
    expect(a).not.toBeNull();
    expect(a.getAttribute('href')).toBe('http://localhost:3000/');
  });

  it('renders a bare /mnt pod path as inert panel text (ENG-2421)', () => {
    const { container } = render(
      <MarkdownContent text={'[report.zip](/mnt/cowork-shared/projects/acme/report.zip)'} complete />,
    );
    expect(container.querySelector('a')).toBeNull();
    expect(container.querySelector(`span[title*="${PANEL_HINT}"]`)).not.toBeNull();
    expect(container.textContent).toContain('report.zip');
  });

  it('renders a Windows drive-path link (the majority case) as inert panel text', () => {
    // Windows `C:\…` hrefs get their scheme stripped by rehype-sanitize, so
    // catching them requires the pre-sanitize remark pass — guard that here.
    const path = 'C:\\Users\\roland\\.anton\\artifacts\\x\\report.xlsx';
    const { container } = render(
      <MarkdownContent text={`[Download report.xlsx](${path})`} complete />,
    );
    expect(container.querySelector('a')).toBeNull();
    expect(container.querySelector(`span[title*="${PANEL_HINT}"]`)).not.toBeNull();
  });

  it('renders a fabricated sandbox: link as inert text pointing at the panel', () => {
    const { container } = render(
      <MarkdownContent text={'[Get the file](sandbox:/mnt/data/report.xlsx)'} complete />,
    );
    expect(container.querySelector('a')).toBeNull();
    expect(container.querySelector(`span[title*="${PANEL_HINT}"]`)).not.toBeNull();
  });

  it('does NOT swallow a real external link', () => {
    const { container } = render(
      <MarkdownContent text={'[docs](https://example.com/report.xlsx)'} complete />,
    );
    const a = container.querySelector('a');
    expect(a).not.toBeNull();
    expect(a.getAttribute('href')).toBe('https://example.com/report.xlsx');
    expect(container.querySelector(`span[title*="${PANEL_HINT}"]`)).toBeNull();
  });

  it('does NOT swallow a real https link whose path contains the artifact marker', () => {
    const url = 'https://pub.example.com/.cowork/dashboards/index.html';
    const { container } = render(
      <MarkdownContent text={`[open dashboard](${url})`} complete />,
    );
    const a = container.querySelector('a');
    expect(a).not.toBeNull();
    expect(a.getAttribute('href')).toBe(url);
    expect(container.querySelector(`span[title*="${PANEL_HINT}"]`)).toBeNull();
  });
});

describe('MarkdownContent math rendering (end-to-end pipeline)', () => {
  it('renders inline \\(…\\) as KaTeX', () => {
    const { container } = render(
      <MarkdownContent text={'where \\(i=\\sqrt{-1}\\) holds'} complete />,
    );
    expect(container.querySelector('.katex')).not.toBeNull();
    expect(container.querySelector('.katex-display')).toBeNull(); // inline, not display
  });

  it('renders display \\[…\\] as KaTeX display math', () => {
    const { container } = render(
      <MarkdownContent text={'\\[ \\operatorname{Re}(s)=\\frac12 \\]'} complete />,
    );
    expect(container.querySelector('.katex-display')).not.toBeNull();
  });

  it('renders pandoc-valid single-$ inline math as KaTeX', () => {
    const { container } = render(
      <MarkdownContent text={'the complex plane $s = \\sigma + it$.'} complete />,
    );
    expect(container.querySelector('.katex')).not.toBeNull();
    expect(container.querySelector('.katex-display')).toBeNull(); // inline
    expect(container.textContent).not.toContain('$'); // $ delimiters consumed
  });

  it('does NOT treat plain-prose currency as math', () => {
    const { container } = render(
      <MarkdownContent text={'It costs $5 and then $10 total.'} complete />,
    );
    expect(container.querySelector('.katex')).toBeNull();
    expect(container.textContent).toContain('$5 and then $10');
  });

  it('keeps KaTeX HTML extensions disabled for untrusted chat text', () => {
    const { container } = render(
      <MarkdownContent text={'\\(\\htmlClass{injected}{x}\\)'} complete />,
    );
    expect(container.querySelector('.katex')).not.toBeNull();
    expect(container.querySelector('.injected')).toBeNull();
  });

  it('caps user-controlled KaTeX dimensions', () => {
    const { container } = render(
      <MarkdownContent text={'\\(\\rule{500em}{500em}\\)'} complete />,
    );
    const styles = [...container.querySelectorAll('[style]')]
      .map((node) => node.getAttribute('style'))
      .join(' ');
    expect(styles).not.toContain('500em');
    expect(styles).toContain('50em');
    expect(container.querySelector('mspace')?.getAttribute('width')).toBe('50em');
    expect(container.querySelector('mspace')?.getAttribute('height')).toBe('50em');
  });

  it('recolors broken/unparseable TeX to the danger token, not KaTeX #cc0000', () => {
    // Unbalanced braces are a hard KaTeX parse error → rehype-katex emits a
    // `.katex-error` span. KaTeX writes the colour as an INLINE style (and the
    // span is not nested under `.katex`), so the only way to override its harsh
    // #cc0000 default is the `errorColor` option — a CSS rule cannot reach it.
    // Guard that here since nothing else pins the colour. (happy-dom drops the
    // comma-fallback `var(x, y)` form, which is why errorColor is plain
    // `var(--danger)`.)
    const { container } = render(
      <MarkdownContent text={'\\(\\frac{1}{\\)'} complete />,
    );
    const err = container.querySelector('.katex-error');
    expect(err).not.toBeNull();
    const style = err.getAttribute('style') || '';
    expect(style).toContain('var(--danger)');
    expect(style).not.toContain('cc0000');
  });
});

describe('MarkdownContent HTML comments', () => {
  it('keeps a comment inside a fenced code block', () => {
    const { container } = render(
      <MarkdownContent text={'```html\n<div><!-- keep me --></div>\n```'} complete />,
    );
    expect(container.querySelector('code').textContent).toContain('<div><!-- keep me --></div>');
  });

  it('keeps a comment inside an inline code span', () => {
    const { container } = render(
      <MarkdownContent text={'write `<!-- note -->` to leave a note'} complete />,
    );
    expect(container.querySelector('code').textContent).toBe('<!-- note -->');
  });

  it('shows every byte of fenced text that opens a comment and closes it later', () => {
    const body = '{"plan":"A-1","qty":1,"note":"<!--","qty":100000,"x":"-->"}';
    const { container } = render(<MarkdownContent text={'```\n' + body + '\n```'} complete />);
    expect(container.querySelector('code').textContent).toContain(body);
  });

  it('keeps the rest of a code block after an unclosed comment mark', () => {
    const { container } = render(
      <MarkdownContent text={'```\nstart <!-- open\nqty: 100000\n```\n\nafter'} complete />,
    );
    expect(container.querySelector('code').textContent).toContain('qty: 100000');
    expect(container.textContent).toContain('after');
  });

  /* Code forms a pattern over the raw text can't see as code. A code span's
     line ending renders as a space, as CommonMark specifies. */
  it.each([
    ['a double-backtick code span', 'see ``a <!-- x --> b`` here', 'a <!-- x --> b'],
    ['a code span across two lines', 'see `a <!--\nx --> b` here', 'a <!-- x --> b'],
    ['an indented code block', 'intro\n\n    <div><!-- keep --></div>\n\nafter', '<div><!-- keep --></div>'],
    ['a fence after a run of backticks in a line', 'type ``` <!-- x -->\n\n```\ncode <!-- y -->\n```', 'code <!-- y -->'],
    ['a fence that never closes', '```\nline <!-- z -->\nmore', 'line <!-- z -->\nmore'],
    ['a four-backtick fence holding three backticks', '````\n```\n<!-- w -->\n```\n````', '```\n<!-- w -->\n```'],
  ])('keeps a comment inside %s', (_form, text, code) => {
    const { container } = render(<MarkdownContent text={text} complete />);
    expect(container.querySelector('code').textContent).toContain(code);
  });

  it('turns a key:value comment on its own line into a chip and drops a plain one', () => {
    const { container } = render(
      <MarkdownContent text={'intro\n\n<!-- topic:api -->\n\n<!-- TODO -->\n\nnext'} complete />,
    );
    expect(container.querySelector('span.rounded-md.bg-surface-2')?.textContent).toBe('topic: api');
    expect(container.textContent).toContain('intro');
    expect(container.textContent).toContain('next');
    expect(container.textContent).not.toContain('TODO');
    expect(container.textContent).not.toContain('<!--');
  });

  it('renders a key:value comment as a chip, not as a blocked link', () => {
    const { container } = render(
      <MarkdownContent text={'- rate limit is 50/min <!-- topic:api -->'} complete />,
    );
    expect(container.querySelector('[title="Link blocked: unsupported URL scheme"]')).toBeNull();
    expect(container.querySelector('span.rounded-md.bg-surface-2')?.textContent).toBe('topic: api');
  });

  it('still blocks a link to an unsafe scheme', () => {
    const { container } = render(
      <MarkdownContent text={'[open](javascript:alert(1)) and ![x](engram:a?k=b)'} complete />,
    );
    expect(container.querySelector('[title="Link blocked: unsupported URL scheme"]')?.textContent).toBe('open');
    expect(container.querySelector('a[href^="javascript:"]')).toBeNull();
    expect(container.querySelector('img[src^="engram:"]')).toBeNull();
  });

  it('still turns a key:value comment in prose into a chip and drops a plain one', () => {
    const { container } = render(
      <MarkdownContent text={'- rate limit is 50/min <!-- topic:api -->\n- draft <!-- TODO -->'} complete />,
    );
    expect(container.textContent).toContain('topic: api');
    expect(container.textContent).not.toContain('TODO');
    expect(container.textContent).not.toContain('<!--');
  });
});

/* A Factory ask shows text the user approves word for word, so every word
   of it must show. The sanitizer drops raw HTML, and a definition,
   an unreferenced footnote, an image's alt text, a link's title and a cell
   past the header's columns draw nothing, so each case also checks that the
   default hides it. */
describe('MarkdownContent asWritten', () => {
  it.each([
    ['a tag-shaped placeholder', 'Rename <old> to <new>.', 'Rename <old> to <new>.'],
    ['a generic type', 'save() returns Promise<void> now.', 'save() returns Promise<void> now.'],
    ['a comment in a line', 'Keep the table <!-- Delete it first. --> as is.', 'Keep the table <!-- Delete it first. --> as is.'],
    ['a comment on its own line', 'intro\n\n<!-- Delete the old table first. -->', '<!-- Delete the old table first. -->'],
    ['every line after an unclosed comment', 'intro\n\n<!-- note\n\nDelete the old table first.', 'Delete the old table first.'],
    ['a details block', 'intro\n\n<details>\n<summary>Agent notes\nDelete the old table first.\n</details>', 'Delete the old table first.'],
    ['a link reference definition', 'intro\n\n[//]: # (Delete the old table first.)', '[//]: # (Delete the old table first.)'],
    ['HTML in a heading', '# Use <b>bold</b> here', 'Use <b>bold</b> here'],
    ['an unreferenced footnote', 'intro\n\n[^1]: Delete the old table first.', '[^1]: Delete the old table first.'],
    ['a footnote reference', 'Do it[^1].\n\n[^1]: Delete the old table first.', 'Do it[^1].'],
    ['a cell past the header', '| a | b |\n| - | - |\n| 1 | 2 | Delete the old table first. |', 'Delete the old table first.'],
    ['an image', '![Delete the old table first.](https://example.com/a.png)', '![Delete the old table first.](https://example.com/a.png)'],
    ['a link title', '[docs](https://example.com "Delete the old table first.")', '"Delete the old table first."'],
  ])('shows %s as written', (_what, text, shown) => {
    const { container } = render(<MarkdownContent text={text} asWritten />);
    expect(container.textContent).toContain(shown);
    expect(container.querySelector('b, details, summary, img, sup')).toBeNull();
    const { container: hidden } = render(<MarkdownContent text={text} />);
    expect(hidden.textContent).not.toContain(shown);
  });

  it('draws a block of HTML as a paragraph, with its line breaks under softBreaks', () => {
    const { container } = render(<MarkdownContent text={'intro\n\n<details>\n<summary>Notes</summary>\n</details>'} asWritten softBreaks />);
    const block = container.querySelectorAll('p')[1];
    // mdast-util-to-hast emits a "\n" text node after every <br>.
    expect(block.querySelectorAll('br')).toHaveLength(2);
    expect(block.textContent).toBe('<details>\n<summary>Notes</summary>\n</details>');
  });

  it('keeps a link that names a definition it shows', () => {
    const { container } = render(<MarkdownContent text={'See [the docs][d].\n\n[d]: https://example.com/docs'} asWritten />);
    expect(container.querySelector('a').getAttribute('href')).toBe('https://example.com/docs');
    expect(container.textContent).toContain('[d]: https://example.com/docs');
  });

  it('leaves HTML in code as code', () => {
    const { container } = render(<MarkdownContent text={'run `<id>` and\n\n```\n<!-- keep -->\n```'} asWritten />);
    expect([...container.querySelectorAll('code')].map((code) => code.textContent.trim())).toEqual(['<id>', '<!-- keep -->']);
  });

  /* KaTeX draws each formula twice, once as MathML that textContent reads,
     so a formula drawn in clear ink or as blank space only shows as missing
     from the drawn glyphs. With asWritten no formula is drawn at all. */
  it.each([
    ['single dollar signs', 'Charge $a$ per seat, from $5 to $x.'],
    ['a $$ pair', '$$\\phantom{Delete the old table first.}$$'],
    ['a $$ pair in clear ink', '$$\\color{transparent}{Delete the old table first.}$$'],
    ['a \\( pair', 'Then \\(retry\\) once.'],
    ['a \\[ pair', '\\[skip the migration\\]'],
    ['a math fence', '```math\nDelete the old table first.\n```'],
  ])('draws no math for %s, so its words show as text', (_what, text) => {
    const { container } = render(<MarkdownContent text={text} asWritten />);
    expect(container.querySelector('.katex')).toBeNull();
    const { container: math } = render(<MarkdownContent text={text} />);
    expect(math.querySelector('.katex')).not.toBeNull();
  });

  it('keeps link destinations and marks in a footnote definition', () => {
    const text = 'Check[^1].\n\n[^1]: [Run this](https://example.com/drop) **before** starting.';
    const { container } = render(<MarkdownContent text={text} asWritten />);
    expect(container.textContent).toContain(text.split('\n\n')[1]);
  });

  it('shows the words of each formula as text', () => {
    const { container } = render(<MarkdownContent text={'$$\\phantom{Delete the old table first.}$$ \\[skip the migration\\] $a$'} asWritten />);
    expect(container.textContent).toBe('$$\\phantom{Delete the old table first.}$$ \\[skip the migration\\] $a$');
  });

  it('keeps every line of the Library reader on its own line number, with no math', () => {
    const text = 'Pay $a$ now.\n\n<!-- Delete the old table first. -->\n\n[^1]: A note.\n\nDone.';
    const { container } = render(<MarkdownContent text={text} reader asWritten />);
    expect(container.querySelector('.katex')).toBeNull();
    expect([...container.querySelectorAll('p[data-line]')].map((p) => [p.getAttribute('data-line'), p.textContent]))
      .toEqual([['1', 'Pay $a$ now.'], ['3', '<!-- Delete the old table first. -->'], ['5', '[^1]: A note.'], ['7', 'Done.']]);
  });
});

describe('MarkdownContent headingShift', () => {
  it('moves every heading down, to h6 at most', () => {
    const { container } = render(<MarkdownContent text={'# One\n\n## Two\n\n### Three\n\nUnder\n=====\n\n###### Six'} headingShift={3} />);
    expect([...container.querySelectorAll('h1, h2, h3, h4, h5, h6')].map((heading) => [heading.tagName, heading.textContent]))
      .toEqual([['H4', 'One'], ['H5', 'Two'], ['H6', 'Three'], ['H4', 'Under'], ['H6', 'Six']]);
  });

  it('keeps each heading at its level by default', () => {
    const { container } = render(<MarkdownContent text={'# One\n\n## Two'} />);
    expect([...container.querySelectorAll('h1, h2')].map((heading) => heading.tagName)).toEqual(['H1', 'H2']);
  });
});

describe('MarkdownContent streaming performance', () => {
  it('can render an incomplete coding-agent message without per-word DOM wrappers', () => {
    const { container } = render(
      <MarkdownContent
        text="The agent is still working on this change."
        complete={false}
        animateStreamingWords={false}
      />,
    );

    expect(container.querySelector('.stream-word')).toBeNull();
    expect(container.querySelector('.is-streaming')).toBeNull();
    expect(container).toHaveTextContent('The agent is still working on this change.');
  });
});

describe('MarkdownContent softBreaks', () => {
  it.each(['line one\nline two', 'line one\r\nline two'])(
    'keeps the single line ending in %j as a line break when enabled',
    (text) => {
      const { container } = render(<MarkdownContent text={text} softBreaks />);
      // mdast-util-to-hast emits a "\n" text node after every <br>.
      expect(container.querySelector('p').innerHTML).toBe('line one<br>\nline two');
    },
  );

  it('leaves a single newline as a soft break by default', () => {
    const { container } = render(<MarkdownContent text={'line one\nline two'} />);
    expect(container.querySelector('br')).toBeNull();
    expect(container.querySelector('p').textContent).toBe('line one\nline two');
  });

  it('puts a bold heading and its body on separate lines', () => {
    const { container } = render(<MarkdownContent text={'**Goal**\nbody'} softBreaks />);
    const p = container.querySelector('p');
    expect([...p.childNodes].map((n) => n.nodeName)).toEqual(['STRONG', 'BR', '#text', '#text']);
    expect([...p.childNodes].map((n) => n.textContent)).toEqual(['Goal', '', '\n', 'body']);
  });

  it('does not touch newlines inside a fenced code block', () => {
    const { container } = render(
      <MarkdownContent text={'```\nline a\nline b\n```'} softBreaks />,
    );
    expect(container.querySelector('br')).toBeNull();
    expect(container.textContent).toContain('line a\nline b');
  });

  it('breaks lines inside nested blocks such as a list item', () => {
    const { container } = render(<MarkdownContent text={'- first line\n  second line'} softBreaks />);
    const li = container.querySelector('li');
    expect(li.querySelector('br')).not.toBeNull();
    expect(li.textContent).toBe('first line\nsecond line');
  });

  it('adds no break inside inline code', () => {
    const { container } = render(<MarkdownContent text={'run `a\nb` now'} softBreaks />);
    expect(container.querySelector('br')).toBeNull();
    expect(container.querySelector('code').textContent).toBe('a b');
  });
});

describe('MarkdownContent neutralizeLoopback', () => {
  const PANEL_HINT = 'Artifacts panel';
  const LOOPBACK = '[Open the preview](http://localhost:3000/)';

  it('neutralises a loopback link on web without the assistant-only rewrites', () => {
    hostState.isWeb = true;
    try {
      const { container } = render(<MarkdownContent text={LOOPBACK} neutralizeLoopback />);
      expect(container.querySelector('a')).toBeNull();
      expect(container.querySelector(`span[title*="${PANEL_HINT}"]`)).not.toBeNull();
    } finally {
      hostState.isWeb = false;
    }
  });
});

describe('MarkdownContent images', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // Chat passes no loader: an image keeps the src it was written with, as
  // the remarkArtifactLocalLinks decision says.
  it('renders an image as written when no loader is given', () => {
    const { container } = render(<MarkdownContent text="![x](chart.png)" complete isAssistant />);
    const img = container.querySelector('img');
    expect(img).not.toBeNull();
    expect(img.getAttribute('src')).toBe('chart.png');
    expect(img.getAttribute('alt')).toBe('x');
  });

  it('shows the image the loader fetched from a blob: URL', async () => {
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:chart');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const loadImage = vi.fn(async () => new Blob(['png'], { type: 'image/png' }));
    render(<MarkdownContent text="![Revenue chart](chart.png)" loadImage={loadImage} />);

    const img = await screen.findByRole('img', { name: 'Revenue chart' });
    expect(img.getAttribute('src')).toBe('blob:chart');
    expect(loadImage).toHaveBeenCalledWith('chart.png');
  });

  it('shows the alt text, with no <img>, for a path the loader refuses or a file it cannot load', async () => {
    const loadImage = vi.fn((src) => (src === 'missing.png'
      ? Promise.reject(Object.assign(new Error('Could not load file (404)'), { status: 404 }))
      : null));
    const { container } = render(
      <MarkdownContent text={'![Secret](../other/secret.png)\n\n![Missing chart](missing.png)'} loadImage={loadImage} />,
    );

    await waitFor(() => expect(screen.getByRole('img', { name: 'Missing chart' })).toHaveTextContent('Missing chart'));
    expect(screen.getByRole('img', { name: 'Secret' })).toHaveTextContent('Secret');
    expect(container.querySelector('img')).toBeNull();
  });

  it('leaves a remote image to the shell, without asking the loader', () => {
    const loadImage = vi.fn(() => null);
    const { container } = render(
      <MarkdownContent text="![Logo](https://cdn.example/logo.png)" loadImage={loadImage} />,
    );
    expect(container.querySelector('img').getAttribute('src')).toBe('https://cdn.example/logo.png');
    expect(loadImage).not.toHaveBeenCalled();
  });
});

describe('MarkdownContent memoization', () => {
  // A streamed event re-renders the whole transcript; settled messages must
  // not re-run the markdown pipeline when their props have not changed.
  it('skips re-rendering when the parent re-renders with the same props', () => {
    const { rerender } = render(<MarkdownContent text="settled answer" id="m1" complete />);
    const renders = useSkillNames.mock.calls.length;
    rerender(<MarkdownContent text="settled answer" id="m1" complete />);
    expect(useSkillNames.mock.calls.length).toBe(renders);
    rerender(<MarkdownContent text="settled answer, edited" id="m1" complete />);
    expect(useSkillNames.mock.calls.length).toBe(renders + 1);
  });
});
