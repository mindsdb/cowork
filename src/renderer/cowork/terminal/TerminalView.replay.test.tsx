import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Terminal as HeadlessTerminal } from '@xterm/headless';
import type { TerminalChunk, TerminalPage } from '../../../shared/factory-launch';

/*
 * A real Claude Code run, replayed into a real xterm parser (@xterm/headless)
 * the way a Terminal that mounts again draws it: the agent counted n=1..300
 * while its pty went from 120 columns to 60 and back, then m=1..100 while it
 * went to 20 rows and back. A replay at another size than the one claude drew
 * at loses lines and draws two lines on one row (ENG-5311). Claude Code's
 * own redraw on a resize repeats a few lines at the screen's top edge in any
 * terminal, so the replay must match a terminal that took the output live.
 */

const view = vi.hoisted(() => ({ cols: 120, rows: 32, terminal: null as HeadlessTerminal | null }));

vi.mock('@xterm/xterm', async () => {
  const headless = await import('@xterm/headless');
  const Base = (headless.Terminal ?? (headless as unknown as { default: typeof headless }).default.Terminal);
  return {
    Terminal: class extends Base {
      static strings = { promptLabel: '', tooMuchOutput: '' };
      constructor(options: ConstructorParameters<typeof Base>[0]) {
        super(options);
        view.terminal = this;
      }
      open() {}
      focus() {}
      attachCustomKeyEventHandler() {}
      hasSelection() { return false; }
      getSelection() { return ''; }
    },
  };
});
vi.mock('@xterm/addon-fit', () => ({
  /* Fits to the container's size, which the test sets. */
  FitAddon: class {
    term: HeadlessTerminal | undefined;
    activate(term: HeadlessTerminal) { this.term = term; }
    dispose() {}
    fit() { this.term?.resize(view.cols, view.rows); }
  },
}));
/* Headless xterm has no link providers. */
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class { activate() {} dispose() {} } }));
vi.mock('@xterm/xterm/css/xterm.css', () => ({}));

import { TerminalView } from './TerminalView';

interface Fixture {
  readonly counts: Readonly<Record<string, number>>;
  readonly chunks: ReadonlyArray<{ readonly data: string; readonly cols: number; readonly rows: number }>;
}
const fixture = JSON.parse(readFileSync(join(__dirname, '..', '__fixtures__', 'agent-terminal', 'claude-2.1.337-resize.json'), 'utf8')) as Fixture;

function source(items: TerminalChunk[]) {
  const page: TerminalPage = { items, firstSeq: 1, nextSeq: items.length, status: 'running', exitCode: null };
  return { page: vi.fn(async () => page), subscribe: vi.fn(() => () => {}), write: vi.fn(), resize: vi.fn() };
}

/* The screen and scrollback as logical lines: a row xterm wrapped joins the
   row before it. */
function lines(terminal: HeadlessTerminal): string[] {
  const buffer = terminal.buffer.active;
  const out: string[] = [];
  for (let row = 0; row < buffer.length; row += 1) {
    const line = buffer.getLine(row);
    if (!line) continue;
    const text = line.translateToString(true);
    if (line.isWrapped && out.length > 0) out[out.length - 1] += text;
    else out.push(text);
  }
  return out;
}

/* For each counted name, the numbers the screen lost and the lines that
   hold more than one count. */
function damage(text: string[]) {
  const result: Record<string, { missing: number[]; doubled: string[] }> = {};
  for (const [name, count] of Object.entries(fixture.counts)) {
    const token = new RegExp(`\\b${name}=(\\d+)\\b`, 'g');
    const seen = new Set<number>();
    const doubled: string[] = [];
    for (const line of text) {
      const found = [...line.matchAll(token)].map(match => Number(match[1]));
      found.forEach(number => seen.add(number));
      if (found.length > 1) doubled.push(line.trim());
    }
    const missing = Array.from({ length: count }, (_, index) => index + 1).filter(number => !seen.has(number));
    result[name] = { missing, doubled };
  }
  return result;
}

/* A terminal that took the run live, resized as the pty was before each
   chunk, then fitted to the view's size. */
async function live(cols: number, rows: number): Promise<string[]> {
  const headless = await import('@xterm/headless');
  const Base = (headless.Terminal ?? (headless as unknown as { default: typeof headless }).default.Terminal);
  const first = fixture.chunks[0];
  const terminal = new Base({ cols: first.cols, rows: first.rows, scrollback: 100_000, allowProposedApi: true });
  for (const chunk of fixture.chunks) {
    if (chunk.cols !== terminal.cols || chunk.rows !== terminal.rows) terminal.resize(chunk.cols, chunk.rows);
    await new Promise<void>(resolve => terminal.write(chunk.data, resolve));
  }
  terminal.resize(cols, rows);
  return trimmed(lines(terminal));
}

function trimmed(text: string[]): string[] {
  const out = text.map(line => line.trimEnd());
  while (out.length > 0 && out[out.length - 1] === '') out.pop();
  return out;
}

beforeEach(() => { view.terminal = null; });

describe('TerminalView replay of a Claude Code run', () => {
  it.each([[60, 32], [120, 32], [100, 24]])('keeps every line, one to a row, as the live terminal shows it, when it mounts again at %ix%i', async (cols, rows) => {
    view.cols = cols;
    view.rows = rows;
    const items = fixture.chunks.map((chunk, index) => ({ seq: index + 1, data: chunk.data, size: { cols: chunk.cols, rows: chunk.rows } }));
    const terminal = source(items);
    render(<TerminalView source={terminal} label="Claude Code" className="screen" />);
    await waitFor(() => expect(terminal.resize).toHaveBeenCalled());
    expect(terminal.resize).toHaveBeenLastCalledWith(cols, rows);
    expect(damage(lines(view.terminal!))).toEqual({ n: { missing: [], doubled: [] }, m: { missing: [], doubled: [] } });
    expect(trimmed(lines(view.terminal!))).toEqual(await live(cols, rows));
  });
});
