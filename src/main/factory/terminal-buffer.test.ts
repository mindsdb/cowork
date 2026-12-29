import { describe, expect, it } from 'vitest';

import { TerminalBuffer } from './terminal-buffer';

describe('TerminalBuffer', () => {
  it('reports only output still available for replay', () => {
    const buffer = new TerminalBuffer();
    buffer.append('');
    expect(buffer.hasOutput).toBe(false);
    buffer.append('stopped');
    buffer.finish(1);
    expect(buffer.hasOutput).toBe(true);
    buffer.clear();
    expect(buffer.hasOutput).toBe(false);
  });

  it('numbers chunks from 1 and pages after a seq', () => {
    const buffer = new TerminalBuffer();
    buffer.append('a');
    buffer.append('b');
    buffer.append('c');
    expect(buffer.page(1)).toEqual({
      items: [{ seq: 2, data: 'b' }, { seq: 3, data: 'c' }],
      firstSeq: 1,
      nextSeq: 3,
      status: 'running',
      exitCode: null,
    });
  });

  it("keeps each chunk's pty size, and leaves it out of a chunk that came without one", () => {
    const buffer = new TerminalBuffer();
    buffer.append('a', { cols: 120, rows: 32 });
    buffer.append('b');
    buffer.append('c', { cols: 60, rows: 32 });
    expect(buffer.page(0).items).toEqual([
      { seq: 1, data: 'a', size: { cols: 120, rows: 32 } },
      { seq: 2, data: 'b' },
      { seq: 3, data: 'c', size: { cols: 60, rows: 32 } },
    ]);
  });

  it('pages nothing new for a view that drew everything', () => {
    const buffer = new TerminalBuffer();
    buffer.append('a');
    expect(buffer.page(1).items).toEqual([]);
    expect(buffer.page(1).nextSeq).toBe(1);
  });

  it('drops the oldest chunks past its bound, keeping the newest even when it alone is larger', () => {
    const buffer = new TerminalBuffer(5);
    buffer.append('aaa');
    buffer.append('bbb');
    expect(buffer.page().items).toEqual([{ seq: 2, data: 'bbb' }]);
    expect(buffer.page().firstSeq).toBe(2);
    buffer.append('cccccccc');
    expect(buffer.page().items).toEqual([{ seq: 3, data: 'cccccccc' }]);
  });

  it('keeps what ran while no view was mounted, and the exit', () => {
    const buffer = new TerminalBuffer();
    buffer.append('before close\r\n');
    const drawn = buffer.page().nextSeq;
    buffer.append('done\r\n');
    buffer.finish(0);
    const page = buffer.page(drawn);
    expect(page.items.map((item) => item.data)).toEqual(['done\r\n']);
    expect(page.status).toBe('exited');
    expect(page.exitCode).toBe(0);
    expect(buffer.page().items.map((item) => item.data)).toEqual(['before close\r\n', 'done\r\n']);
  });

  it('takes nothing after the exit', () => {
    const buffer = new TerminalBuffer();
    buffer.finish(1);
    expect(buffer.append('late')).toBeNull();
    expect(buffer.page().nextSeq).toBe(0);
  });
});
