import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Terminal } from '@xterm/headless';
import { describe, expect, it } from 'vitest';
import type { IBuffer } from '@xterm/xterm';
import { blendColor, promptJumpFrom, promptJumpTarget, promptRows, terminalFindKey, terminalFindShortcut } from './terminalFind';

const key = (init: Partial<KeyboardEvent> & { key: string }) => ({ code: '', metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...init });

describe('terminalFindKey', () => {
  it.each([
    [key({ key: 'f', metaKey: true }), 'find'],
    [key({ key: 'F', metaKey: true }), 'find'],
    [key({ key: 'ArrowUp', metaKey: true }), 'previousPrompt'],
    [key({ key: 'ArrowDown', metaKey: true }), 'nextPrompt'],
    [key({ key: 'f', ctrlKey: true }), null],
    [key({ key: 'f', metaKey: true, shiftKey: true }), null],
    [key({ key: 'f', metaKey: true, altKey: true }), null],
    [key({ key: 'g', metaKey: true }), null],
  ] as const)('reads %j on a Mac as %s', (event, action) => {
    expect(terminalFindKey(event, true)).toBe(action);
  });

  it.each([
    [key({ key: 'F', ctrlKey: true, shiftKey: true }), 'find'],
    [key({ key: 'ArrowUp', ctrlKey: true, shiftKey: true }), 'previousPrompt'],
    [key({ key: 'ArrowDown', ctrlKey: true, shiftKey: true }), 'nextPrompt'],
    [key({ key: 'А', code: 'KeyF', ctrlKey: true, shiftKey: true }), 'find'],
    [key({ key: 'f', ctrlKey: true }), null],
    [key({ key: 'ArrowUp', ctrlKey: true }), null],
    [key({ key: 'f', metaKey: true }), null],
  ] as const)('leaves Ctrl+F and Ctrl+arrows to the program elsewhere: reads %j as %s', (event, action) => {
    expect(terminalFindKey(event, false)).toBe(action);
  });

  it('names the keys for each platform', () => {
    expect(terminalFindShortcut('↑', true)).toBe('⌘↑');
    expect(terminalFindShortcut('↑', false)).toBe('Ctrl+Shift+↑');
  });
});

/* A real Claude Code run (TerminalView.replay.test.tsx), drawn at the
   sizes the pty had. */
async function drawnRun(): Promise<Terminal> {
  const fixture = JSON.parse(readFileSync(join(__dirname, '..', '__fixtures__', 'agent-terminal', 'claude-2.1.337-resize.json'), 'utf8')) as {
    chunks: Array<{ data: string; cols: number; rows: number }>;
  };
  const term = new Terminal({ cols: 120, rows: 32, scrollback: 10_000, allowProposedApi: true });
  for (const chunk of fixture.chunks) {
    if (chunk.cols !== term.cols || chunk.rows !== term.rows) term.resize(chunk.cols, chunk.rows);
    await new Promise<void>(resolve => term.write(chunk.data, resolve));
  }
  return term;
}

describe('promptRows', () => {
  it("finds each prompt Claude Code took, and not its input box", async () => {
    const term = await drawnRun();
    const buffer = term.buffer.active as unknown as IBuffer;
    const text = promptRows(buffer).map(row => buffer.getLine(row)!.translateToString(true).trimEnd());
    expect(text).toEqual([
      expect.stringMatching(/^❯ Count from 1 to 300, writing each number as n=<number>/),
      expect.stringMatching(/^❯ Count from 1 to 100, writing each number as m=<number>/),
      '❯ Say done.',
    ]);
  });
});

describe('promptJumpFrom and promptJumpTarget', () => {
  const rows = [10, 40, 90];
  it('steps from the prompt at the top of the view, or from the row under the context row', () => {
    expect(promptJumpTarget(rows, promptJumpFrom(rows, 100, false, null), -1)).toBe(90);
    expect(promptJumpTarget(rows, promptJumpFrom(rows, 89, false, null), -1)).toBe(40);
    expect(promptJumpTarget(rows, promptJumpFrom(rows, 9, false, null), -1)).toBeNull();
    expect(promptJumpTarget(rows, promptJumpFrom(rows, 0, false, null), 1)).toBe(10);
    expect(promptJumpTarget(rows, promptJumpFrom(rows, 9, false, null), 1)).toBe(40);
    expect(promptJumpTarget(rows, promptJumpFrom(rows, 89, false, null), 1)).toBeNull();
  });

  it('steps up from the bottom to the latest prompt, even when it shows', () => {
    expect(promptJumpTarget(rows, promptJumpFrom(rows, 80, true, null), -1)).toBe(90);
    expect(promptJumpTarget(rows, promptJumpFrom(rows, 80, true, null), 1)).toBeNull();
  });

  it('steps from a prompt that already sits at the top of the view at the bottom', () => {
    expect(promptJumpTarget(rows, promptJumpFrom(rows, 89, true, null), -1)).toBe(40);
  });

  it('steps from the last jump\'s prompt while the view stays where that jump left it', () => {
    expect(promptJumpFrom(rows, 85, true, { prompt: 90, viewportTop: 85 })).toBe(90);
    expect(promptJumpFrom(rows, 84, false, { prompt: 90, viewportTop: 85 })).toBe(85);
  });
});

describe('blendColor', () => {
  it('blends a hex or rgb() color over a background into #RRGGBB', () => {
    expect(blendColor('#FBBF24', '#000000', 0.5)).toBe('#7e6012');
    expect(blendColor('#FBBF24', 'rgb(255, 255, 255)', 0)).toBe('#ffffff');
    expect(blendColor('#FBBF24', 'var(--surface)', 0.5)).toBeNull();
  });
});
