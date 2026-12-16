import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';
import { EventEmitter } from 'events';
import { readFileSync } from 'fs';
import { join } from 'path';
import { renderScreen } from '../../tests/helpers/claudeScreens';
import { dialogShows, screenMessage } from './factory/claude-screen';
import { OUT_SETTLE_MS, RESTORE_SETTLE_MS } from './factory/restore-watch';
import { promptHead } from './factory/screen-skeleton';

const spawnMock = vi.hoisted(() => vi.fn());
vi.mock('node-pty', () => ({ spawn: spawnMock }));
/* The host's reads of its mirror's input box, counted around the real
   reader (restore-watch.ts's liveBoxReader). */
const boxReads = vi.hoisted(() => ({ count: 0 }));
vi.mock('./factory/restore-watch', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./factory/restore-watch')>();
  return {
    ...actual,
    liveBoxReader: (...args: Parameters<typeof actual.liveBoxReader>) => {
      const read = actual.liveBoxReader(...args);
      return () => {
        boxReads.count += 1;
        return read();
      };
    },
  };
});
/* The close check's ps: answers each call with the next queued result. */
const ps = vi.hoisted(() => ({
  answers: [] as Array<{ error: Error | null; stdout: string }>,
  execFile: vi.fn(),
}));

function fakePty() {
  // Real node-pty's onData supports multiple independent listeners, each
  // call adding one and returning its own disposable.
  const dataListeners: Array<(d: string) => void> = [];
  let exitListener: ((e: { exitCode: number; signal?: number }) => void) | undefined;
  return {
    pid: 4242,
    process: 'zsh',
    onData: (cb: (d: string) => void) => {
      dataListeners.push(cb);
      return { dispose: () => {
        const i = dataListeners.indexOf(cb);
        if (i >= 0) dataListeners.splice(i, 1);
      } };
    },
    onExit: (cb: (e: { exitCode: number; signal?: number }) => void) => { exitListener = cb; },
    write: vi.fn(),
    resize: vi.fn(),
    kill: vi.fn(),
    emitData: (d: string) => dataListeners.forEach((l) => l(d)),
    emitExit: (e: { exitCode: number; signal?: number }) => exitListener?.(e),
  };
}

class FakeParentPort extends EventEmitter {
  postMessage = vi.fn();
  on(event: 'message', listener: (e: { data: any }) => void) {
    return super.on(event, listener);
  }
  send(data: any) {
    this.emit('message', { data });
  }
}

describe('coding-pty-host', () => {
  let parentPort: FakeParentPort;

  beforeEach(async () => {
    vi.resetModules();
    vi.doMock('node-pty', () => ({ spawn: spawnMock }));
    ps.answers = [];
    ps.execFile.mockReset();
    ps.execFile.mockImplementation((_file: string, _args: string[], _options: unknown, callback: (error: Error | null, stdout: string) => void) => {
      const answer = ps.answers.shift() ?? { error: new Error('no answer queued'), stdout: '' };
      callback(answer.error, answer.stdout);
    });
    vi.doMock('child_process', () => ({ execFile: ps.execFile }));
    spawnMock.mockReset();
    parentPort = new FakeParentPort();
    (process as any).parentPort = parentPort;
    await import('./coding-pty-host');
  });

  it('spawns via node-pty and acks started, forwarding data/exit', async () => {
    const proc = fakePty();
    spawnMock.mockReturnValue(proc);

    parentPort.send({ type: 'start', cliPath: '/bin/claude', args: ['--model', 'kimi'], cwd: '/proj', cols: 80, rows: 24, env: { FOO: 'bar' } });
    await vi.waitFor(() => expect(parentPort.postMessage).toHaveBeenCalledWith({ type: 'started', pid: 4242 }));

    expect(spawnMock).toHaveBeenCalledWith('/bin/claude', ['--model', 'kimi'], expect.objectContaining({
      cwd: '/proj', cols: 80, rows: 24, env: { FOO: 'bar' },
    }));

    proc.emitData('hello');
    expect(parentPort.postMessage).toHaveBeenCalledWith({ type: 'data', data: 'hello', cols: 80, rows: 24 });

    /* Each chunk carries the pty's size when claude wrote it. */
    parentPort.send({ type: 'resize', cols: 60, rows: 20 });
    proc.emitData('narrow');
    expect(parentPort.postMessage).toHaveBeenLastCalledWith({ type: 'data', data: 'narrow', cols: 60, rows: 20 });

    proc.emitExit({ exitCode: 0 });
    expect(parentPort.postMessage).toHaveBeenCalledWith({ type: 'exit', exitCode: 0 });
  });

  it('posts an error message instead of crashing when node-pty fails to load', async () => {
    vi.doMock('node-pty', () => { throw new Error('native module missing'); });
    vi.resetModules();
    parentPort = new FakeParentPort();
    (process as any).parentPort = parentPort;
    await import('./coding-pty-host');

    parentPort.send({ type: 'start', cliPath: '/bin/claude', args: [], cwd: '/proj', cols: 80, rows: 24, env: {} });
    await vi.waitFor(() => expect(parentPort.postMessage).toHaveBeenCalled());

    expect(parentPort.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
  });

  it('receipts a successful key only after writing and declines expired or exited writes', async () => {
    const proc = fakePty();
    spawnMock.mockReturnValue(proc);
    const sendKey = (expiresAt = Date.now() + 10_000) => parentPort.send({ type: 'write', data: '\x1b', receiptId: 'stop-1', expiresAt });
    const receipt = (writtenAt: unknown) => ({ type: 'write-receipt', receiptId: 'stop-1', writtenAt });
    sendKey();
    expect(parentPort.postMessage).toHaveBeenLastCalledWith(receipt(false));
    parentPort.send({ type: 'start', cliPath: '/bin/claude', args: [], cwd: '/proj', cols: 80, rows: 24, env: {} });
    await vi.waitFor(() => expect(spawnMock).toHaveBeenCalled());
    proc.write.mockImplementationOnce(() => expect(parentPort.postMessage).not.toHaveBeenCalledWith(receipt(expect.any(String))));
    sendKey();
    expect(parentPort.postMessage).toHaveBeenLastCalledWith(receipt(expect.any(String)));
    proc.write.mockImplementationOnce(() => { throw new Error('PTY write failed'); });
    sendKey();
    expect(parentPort.postMessage).toHaveBeenLastCalledWith(receipt(null));
    sendKey(Date.now() - 1);
    expect(parentPort.postMessage).toHaveBeenLastCalledWith(receipt(false));
    proc.emitExit({ exitCode: 0 });
    sendKey();
    expect(parentPort.postMessage).toHaveBeenLastCalledWith(receipt(false));
    expect(proc.write).toHaveBeenCalledTimes(2);
  });

  describe('the screen mirror', () => {
    const START = { type: 'start', cliPath: '/bin/claude', args: [], cwd: '/proj', cols: 20, rows: 4, env: {} };
    /* The text of each row a screen answer holds, with trailing blanks dropped. */
    const rowsOf = (screen: { rows: Array<Array<{ text: string }>> }) =>
      screen.rows.map((row) => row.map((run) => run.text).join('').trimEnd());
    async function readScreen(requestId: string) {
      parentPort.send({ type: 'screen', requestId });
      await vi.waitFor(() => expect(parentPort.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'screen', requestId })));
      return parentPort.postMessage.mock.calls.map(([message]) => message).find((message) => message.requestId === requestId);
    }

    it('answers with every chunk it got so far parsed, dim cells marked, and at the size of the last resize', async () => {
      const proc = fakePty();
      spawnMock.mockReturnValue(proc);
      parentPort.send({ ...START, screen: 'claude_code' });
      await vi.waitFor(() => expect(parentPort.postMessage).toHaveBeenCalledWith({ type: 'started', pid: 4242 }));
      proc.emitData('one\r\n\x1b[2mdim\x1b[22m two');
      const first = await readScreen('r1');
      expect(rowsOf(first.screen)).toEqual(['one', 'dim two', '', '']);
      expect(first.screen.rows[1].slice(0, 2)).toEqual([{ text: 'dim', dim: true }, { text: ' two'.padEnd(17), dim: false }]);
      parentPort.send({ type: 'resize', cols: 30, rows: 3 });
      proc.emitData('\x1b[2J\x1b[Hthree');
      const second = await readScreen('r2');
      expect(second.unread).toBeNull();
      expect(second.screen.cols).toBe(30);
      expect(rowsOf(second.screen)).toEqual(['three', '', '']);
    });

    it('answers a read that comes while a frame is open once the chunk that closes the frame parsed', async () => {
      const proc = fakePty();
      spawnMock.mockReturnValue(proc);
      parentPort.send({ ...START, screen: 'claude_code' });
      await vi.waitFor(() => expect(parentPort.postMessage).toHaveBeenCalledWith({ type: 'started', pid: 4242 }));
      proc.emitData('\x1b[?2026hone\x1b[?2026l');
      expect(rowsOf((await readScreen('r1')).screen)).toEqual(['one', '', '', '']);
      proc.emitData('\x1b[?2026h\x1b[H\x1b[2Ktwo');
      parentPort.send({ type: 'screen', requestId: 'r2' });
      await new Promise((resolve) => { setTimeout(resolve, 20); });
      expect(parentPort.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'screen', requestId: 'r2' }));
      proc.emitData(' three');
      await new Promise((resolve) => { setTimeout(resolve, 20); });
      expect(parentPort.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'screen', requestId: 'r2' }));
      proc.emitData('\x1b[?2026l');
      expect(rowsOf((await readScreen('r2')).screen)).toEqual(['two three', '', '', '']);
    });

    /* A lone Enter that reaches a permission dialog approves it, and Claude
       Code 2.1.337 makes the dialog live before it draws, so the host checks
       its mirror once it parsed every chunk so far and no frame is open,
       right before it writes. */
    describe("Cowork's Enter", () => {
      const COLS = 40;
      const rule = '─'.repeat(COLS);
      const boxChunk = `\x1b[2J\x1b[H${rule}\r\n❯ fix the intro\r\n${rule}`;
      const dialogChunk = `\x1b[2J\x1b[H${rule}\r\n Bash command\r\n touch q4-ran.txt\r\n Do you want to proceed?\r\n ❯ 1. Yes`;
      const enter = (receiptId: string, flagged = true) => ({
        type: 'write', data: '\r', receiptId, expiresAt: Date.now() + 10_000, ...(flagged && { enter: true }),
      });
      const receiptOf = (receiptId: string) => parentPort.postMessage.mock.calls.map(([message]) => message)
        .find((message) => message.type === 'write-receipt' && message.receiptId === receiptId);

      async function started(screen: boolean) {
        const proc = fakePty();
        spawnMock.mockReturnValue(proc);
        parentPort.send({ ...START, cols: COLS, rows: 8, ...(screen && { screen: 'claude_code' }) });
        await vi.waitFor(() => expect(parentPort.postMessage).toHaveBeenCalledWith({ type: 'started', pid: 4242 }));
        return proc;
      }

      it('refuses a flagged Enter while its mirror shows a dialog, writing nothing, and writes an unflagged one', async () => {
        const proc = await started(true);
        proc.emitData(dialogChunk);
        parentPort.send(enter('e1'));
        await vi.waitFor(() => expect(receiptOf('e1')).toBeDefined());
        expect(receiptOf('e1').writtenAt).toBe(false);
        expect(proc.write).not.toHaveBeenCalled();
        parentPort.send(enter('e2', false));
        expect(receiptOf('e2').writtenAt).toEqual(expect.any(String));
        expect(proc.write.mock.calls).toEqual([['\r']]);
      });

      /* Claude Code 2.1.348 draws a permission dialog over a box that holds
         text, and an Enter there sends the box's text to the dialog. */
      it("refuses a flagged Enter while its mirror shows Claude Code 2.1.348's dialog over a box that holds text", async () => {
        const proc = await started(true);
        proc.emitData(`\x1b[2J\x1b[H Do you want to proceed?\r\n   1. Yes\r\n   2. No\r\n  Send or clear your message to answer\r\n${rule}\r\n❯ fix the intro\r\n${rule}`);
        parentPort.send(enter('e1'));
        await vi.waitFor(() => expect(receiptOf('e1')).toBeDefined());
        expect(receiptOf('e1').writtenAt).toBe(false);
        expect(proc.write).not.toHaveBeenCalled();
      });

      it('writes a flagged Enter on a box nothing blocks, reading the chunk that came right before it, and keeps later writes after it', async () => {
        const proc = await started(true);
        proc.emitData(dialogChunk);
        proc.emitData(boxChunk);
        parentPort.send(enter('e1'));
        parentPort.send({ type: 'write', data: 'a' });
        parentPort.send({ type: 'write', data: 'b', receiptId: 'w1', expiresAt: Date.now() + 10_000 });
        await vi.waitFor(() => expect(receiptOf('w1')).toBeDefined());
        expect(receiptOf('e1').writtenAt).toEqual(expect.any(String));
        expect(proc.write.mock.calls).toEqual([['\r'], ['a'], ['b']]);
      });

      /* main-120x40.ansi, Codex 0.178.0's own output (codex-screens.json),
         cut at a recorded state's offset. Claude Code's check finds no input
         box on any Codex screen, so it refused Cowork's Enter on each. */
      describe('in a Codex tab', () => {
        const manifest = JSON.parse(readFileSync(join(__dirname, 'factory', '__fixtures__', 'codex-screens.json'), 'utf8')) as {
          sessions: Array<{ file: string; states: Array<{ label: string; offset: number }> }>;
        };
        const main = manifest.sessions.find((session) => session.file === 'main-120x40.ansi')!;
        const raw = readFileSync(join(__dirname, 'factory', '__fixtures__', 'codex-screens', main.file));
        const upTo = (label: string) => raw.subarray(0, main.states.find((state) => state.label === label)!.offset).toString('utf8');

        async function codexStarted() {
          const proc = fakePty();
          spawnMock.mockReturnValue(proc);
          parentPort.send({ ...START, cliPath: '/bin/codex', cols: 120, rows: 40, screen: 'codex_tab' });
          await vi.waitFor(() => expect(parentPort.postMessage).toHaveBeenCalledWith({ type: 'started', pid: 4242 }));
          return proc;
        }

        it("writes Cowork's Enter once the recorded composer shows the pasted words", async () => {
          const proc = await codexStarted();
          proc.emitData(upTo('idle-empty'));
          parentPort.send({ type: 'write', data: '\x1b[200~hello there\x1b[201~' });
          proc.emitData(upTo('draft').slice(upTo('idle-empty').length));
          parentPort.send(enter('e1'));
          await vi.waitFor(() => expect(receiptOf('e1')).toBeDefined());
          expect(receiptOf('e1').writtenAt).toEqual(expect.any(String));
          expect(proc.write.mock.calls).toEqual([['\x1b[200~hello there\x1b[201~'], ['\r']]);
        });

        it.each([
          ['an empty composer', 'idle-empty'],
          ["a command's approval", 'exec-approval'],
          ["an MCP tool's approval", 'mcp-approval'],
          ['the model menu', 'model-menu'],
          ['the slash command list', 'slash-popup'],
        ])("refuses Cowork's Enter on %s, writing nothing", async (_name, label) => {
          const proc = await codexStarted();
          proc.emitData(upTo(label));
          parentPort.send(enter('e1'));
          await vi.waitFor(() => expect(receiptOf('e1')).toBeDefined());
          expect(receiptOf('e1').writtenAt).toBe(false);
          expect(proc.write).not.toHaveBeenCalled();
        });

        it("gives Codex's status and the cursor with each read", async () => {
          const proc = await codexStarted();
          proc.emitData(upTo('exec-approval'));
          const read = await readScreen('r1');
          expect(read.screen.status).toEqual({ state: 'blocked', kind: 'permission' });
          expect(read.screen.cursor.shown).toBe(false);
        });
      });

      /* dialogs.ansi's Bash dialog over Cowork's typed words, its one render
         pass framed as Claude Code 2.1.337 frames it under the tab's
         CLAUDE_CODE_FORCE_SYNC_OUTPUT (launch-env.ts), and cut where the
         dialog's top rule, title and description show over the box it
         replaces, which still reads as that box. */
      it('checks a flagged Enter at the end of the frame that draws a permission dialog, not between two of its chunks', async () => {
        const raw = readFileSync(join(__dirname, 'factory', '__fixtures__', 'claude-screens', 'dialogs.ansi'));
        const [start, cut, end] = [9728, 10178, 11506];
        expect(dialogShows(await renderScreen(100, 30, raw.subarray(0, cut)))).toBe(false);
        expect(dialogShows(await renderScreen(100, 30, raw.subarray(0, end)))).toBe(true);
        const proc = fakePty();
        spawnMock.mockReturnValue(proc);
        parentPort.send({ ...START, cols: 100, rows: 30, screen: 'claude_code' });
        await vi.waitFor(() => expect(parentPort.postMessage).toHaveBeenCalledWith({ type: 'started', pid: 4242 }));
        proc.emitData(raw.subarray(0, start).toString('utf8'));
        proc.emitData(`\x1b[?2026h${raw.subarray(start, cut).toString('utf8')}`);
        parentPort.send(enter('e1'));
        await new Promise((resolve) => { setTimeout(resolve, 20); });
        expect(receiptOf('e1')).toBeUndefined();
        proc.emitData(`${raw.subarray(cut, end).toString('utf8')}\x1b[?2026l`);
        await vi.waitFor(() => expect(receiptOf('e1')).toBeDefined());
        expect(receiptOf('e1').writtenAt).toBe(false);
        expect(proc.write).not.toHaveBeenCalled();
      });

      it('refuses a flagged Enter at its deadline while a frame stays open, with nothing written', async () => {
        const proc = await started(true);
        proc.emitData(`\x1b[?2026h${boxChunk}`);
        parentPort.send({ ...enter('e1'), expiresAt: Date.now() + 30 });
        await vi.waitFor(() => expect(receiptOf('e1')).toBeDefined());
        expect(receiptOf('e1').writtenAt).toBe(false);
        expect(proc.write).not.toHaveBeenCalled();
      });

      it('writes a flagged Enter with no mirror, where the screen check before it held the send', async () => {
        const proc = await started(false);
        proc.emitData(dialogChunk);
        parentPort.send(enter('e1'));
        await vi.waitFor(() => expect(receiptOf('e1')).toBeDefined());
        expect(receiptOf('e1').writtenAt).toEqual(expect.any(String));
        expect(proc.write.mock.calls).toEqual([['\r']]);
      });

      describe('while its check waits', () => {
        afterEach(() => {
          vi.doUnmock('@xterm/headless');
        });

        /* A host whose mirror holds each check's parse until the test lets
           it go, and throws on the chunk 'too much', as a mirror past its
           limit does. */
        async function startedHeld() {
          const held: Array<() => void> = [];
          vi.doMock('@xterm/headless', async (importOriginal) => {
            const actual = await importOriginal<typeof import('@xterm/headless')>();
            class HeldTerminal extends actual.Terminal {
              override write(data: string | Uint8Array, parsed?: () => void): void {
                if (data === 'too much') throw new Error('write data discarded');
                if (data === '' && parsed) held.push(() => super.write(data, parsed));
                else super.write(data, parsed);
              }
            }
            return { ...actual, Terminal: HeldTerminal };
          });
          vi.resetModules();
          parentPort = new FakeParentPort();
          Object.assign(process, { parentPort });
          await import('./coding-pty-host');
          const proc = await started(true);
          proc.emitData(boxChunk);
          return { proc, held };
        }

        /* The relay answers a PreToolUse that waits for the Enter's receipt
           after a bound, and the launcher gives the Enter a deadline inside
           it, so the host never writes the Enter after the relay let the
           tool's permission check start. */
        it('refuses the Enter at its deadline, with nothing written, writes the keys behind it in order, and writes nothing when the check answers late', async () => {
          const { proc, held } = await startedHeld();
          parentPort.send({ ...enter('e1'), expiresAt: Date.now() + 30 });
          parentPort.send({ type: 'write', data: 'a' });
          parentPort.send({ type: 'write', data: 'b', receiptId: 'w1', expiresAt: Date.now() + 10_000 });
          expect(held).toHaveLength(1);
          expect(proc.write).not.toHaveBeenCalled();
          await vi.waitFor(() => expect(receiptOf('e1')).toBeDefined());
          expect(receiptOf('e1').writtenAt).toBe(false);
          expect(receiptOf('w1').writtenAt).toEqual(expect.any(String));
          expect(proc.write.mock.calls).toEqual([['a'], ['b']]);
          held[0]();
          await new Promise((resolve) => { setTimeout(resolve, 20); });
          expect(proc.write.mock.calls).toEqual([['a'], ['b']]);
        });

        it('refuses the Enter at once when its mirror goes, writes the keys that came meanwhile in order, and refuses a later Enter with no mirror to check', async () => {
          const { proc, held } = await startedHeld();
          parentPort.send(enter('e1'));
          parentPort.send({ type: 'write', data: 'a' });
          parentPort.send({ type: 'write', data: 'b', receiptId: 'w1', expiresAt: Date.now() + 10_000 });
          expect(held).toHaveLength(1);
          proc.emitData('too much');
          expect(receiptOf('e1')?.writtenAt).toBe(false);
          expect(receiptOf('w1')?.writtenAt).toEqual(expect.any(String));
          expect(proc.write.mock.calls).toEqual([['a'], ['b']]);
          expect(parentPort.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'error', where: 'screen' }));
          parentPort.send(enter('e2'));
          expect(receiptOf('e2')?.writtenAt).toBe(false);
          expect(proc.write.mock.calls).toEqual([['a'], ['b']]);
        });

        it('keeps a second Enter behind the first, checks it once the keys before it went, and writes the keys after it last', async () => {
          const { proc, held } = await startedHeld();
          parentPort.send(enter('e1'));
          parentPort.send({ type: 'write', data: 'a' });
          parentPort.send(enter('e2'));
          parentPort.send({ type: 'write', data: 'b' });
          expect(held).toHaveLength(1);
          held[0]();
          await vi.waitFor(() => expect(receiptOf('e1')).toBeDefined());
          expect(proc.write.mock.calls).toEqual([['\r'], ['a']]);
          expect(held).toHaveLength(2);
          expect(receiptOf('e2')).toBeUndefined();
          held[1]();
          await vi.waitFor(() => expect(receiptOf('e2')).toBeDefined());
          expect(receiptOf('e2').writtenAt).toEqual(expect.any(String));
          expect(proc.write.mock.calls).toEqual([['\r'], ['a'], ['\r'], ['b']]);
        });
      });
    });

    it('answers null, named no_mirror, when the start did not ask for it', async () => {
      const proc = fakePty();
      spawnMock.mockReturnValue(proc);
      parentPort.send(START);
      await vi.waitFor(() => expect(spawnMock).toHaveBeenCalled());
      proc.emitData('one');
      expect(await readScreen('r1')).toEqual({ type: 'screen', requestId: 'r1', screen: null, unread: 'no_mirror' });
    });

    it('drops a mirror whose write failed, keeps passing the output on, and answers null named mirror_dropped from then on', async () => {
      const disposed = vi.fn();
      vi.doMock('@xterm/headless', () => ({
        Terminal: class {
          parser = { registerCsiHandler: () => ({ dispose() {} }), registerOscHandler: () => ({ dispose() {} }) };
          write(data: string) { if (data === 'too much') throw new Error('write data discarded'); }
          resize() {}
          dispose() { disposed(); }
        },
      }));
      try {
        vi.resetModules();
        parentPort = new FakeParentPort();
        Object.assign(process, { parentPort });
        await import('./coding-pty-host');
        const proc = fakePty();
        spawnMock.mockReturnValue(proc);
        parentPort.send({ ...START, screen: 'claude_code' });
        await vi.waitFor(() => expect(parentPort.postMessage).toHaveBeenCalledWith({ type: 'started', pid: 4242 }));
        proc.emitData('too much');
        proc.emitData('after');
        const posted = parentPort.postMessage.mock.calls.map(([message]) => message);
        expect(posted.filter((message) => message.type === 'data')).toEqual([
          { type: 'data', data: 'too much', cols: 20, rows: 4 }, { type: 'data', data: 'after', cols: 20, rows: 4 },
        ]);
        expect(posted).toContainEqual(expect.objectContaining({ type: 'error', where: 'screen' }));
        expect(disposed).toHaveBeenCalledOnce();
        expect(await readScreen('r1')).toEqual({ type: 'screen', requestId: 'r1', screen: null, unread: 'mirror_dropped' });
      } finally {
        vi.doUnmock('@xterm/headless');
      }
    });

    it("keeps the mirror's size when the pty's resize throws, and drops a mirror whose resize throws", async () => {
      const proc = fakePty();
      spawnMock.mockReturnValue(proc);
      parentPort.send({ ...START, screen: 'claude_code' });
      await vi.waitFor(() => expect(parentPort.postMessage).toHaveBeenCalledWith({ type: 'started', pid: 4242 }));
      proc.resize.mockImplementationOnce(() => { throw new Error('ioctl(2) failed, EBADF'); });
      parentPort.send({ type: 'resize', cols: 30, rows: 3 });
      proc.emitData('one');
      expect((await readScreen('r1')).screen.cols).toBe(20);

      const disposed = vi.fn();
      vi.doMock('@xterm/headless', () => ({
        Terminal: class {
          parser = { registerCsiHandler: () => ({ dispose() {} }), registerOscHandler: () => ({ dispose() {} }) };
          write(_data: string, parsed?: () => void) { parsed?.(); }
          resize() { throw new Error('resize failed'); }
          dispose() { disposed(); }
        },
      }));
      try {
        vi.resetModules();
        parentPort = new FakeParentPort();
        Object.assign(process, { parentPort });
        await import('./coding-pty-host');
        const next = fakePty();
        spawnMock.mockReturnValue(next);
        parentPort.send({ ...START, screen: 'claude_code' });
        await vi.waitFor(() => expect(parentPort.postMessage).toHaveBeenCalledWith({ type: 'started', pid: 4242 }));
        parentPort.send({ type: 'resize', cols: 30, rows: 3 });
        expect(next.resize).toHaveBeenCalledWith(30, 3);
        expect(disposed).toHaveBeenCalledOnce();
        expect(parentPort.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'error', where: 'screen' }));
        expect(await readScreen('r2')).toEqual({ type: 'screen', requestId: 'r2', screen: null, unread: 'mirror_dropped' });
      } finally {
        vi.doUnmock('@xterm/headless');
      }
    });

    describe("the restore watch on a tray message's input box", () => {
      const BOX_START = { ...START, cols: 40, rows: 8 };
      const RULE = '─'.repeat(40);
      const TEXT = 'snd_a: notes on page.md.\nMy note: ok.';
      const ARM = { id: 'ts_1', message: screenMessage([{ kind: 'typed', text: TEXT }]) };
      /* Draws the screen with streamed text over an input box that holds
         `lines`. */
      const draw = (lines: string[]) => `\x1b[2J\x1b[Hstreamed\r\n${RULE}\r\n${lines.map((line, i) => `${i === 0 ? '❯ ' : '  '}${line}`).join('\r\n')}\r\n${RULE}\r\n  footer`;
      const HELD = draw(['snd_a: notes on page.md.', 'My note: ok.']);
      const EMPTY = draw(['']);
      const restored = () => parentPort.postMessage.mock.calls.map(([message]) => message).filter((message) => message.type === 'restored');
      /* Lets the mirror parse every chunk so far. */
      const parsed = () => readScreen(`p${Math.random()}`);

      async function typedAt(proc: ReturnType<typeof fakePty>, restore: unknown = ARM, expiresAt = Date.now() + 10_000) {
        parentPort.send({ ...BOX_START, screen: 'claude_code' });
        await vi.waitFor(() => expect(parentPort.postMessage).toHaveBeenCalledWith({ type: 'started', pid: 4242 }));
        proc.emitData(EMPTY);
        parentPort.send({ type: 'write', data: 'snd_a', receiptId: 'w1', expiresAt, restore });
        proc.emitData(HELD);
        await parsed();
        parentPort.send({ type: 'write', data: '\r', receiptId: 'w2', expiresAt: Date.now() + 10_000 });
      }

      it("posts restored at the chunk that drew the message back after one showed the box empty, and nothing once unwatched", async () => {
        const proc = fakePty();
        spawnMock.mockReturnValue(proc);
        await typedAt(proc);
        proc.emitData(EMPTY);
        await parsed();
        expect(restored()).toEqual([]);
        await new Promise((resolve) => setTimeout(resolve, OUT_SETTLE_MS + 5));
        const before = Date.now();
        proc.emitData(HELD);
        await parsed();
        expect(restored()).toEqual([{ type: 'restored', id: 'ts_1', kind: 'restored', at: expect.any(Number) }]);
        expect(restored()[0].at).toBeGreaterThanOrEqual(before);
        parentPort.send({ type: 'restore-unwatch', id: 'ts_1' });
        proc.emitData(EMPTY);
        proc.emitData(HELD);
        await parsed();
        expect(restored()).toHaveLength(1);
      });

      it("posts restored for a box that never drew empty once the message's own prompt hook started before a frame that drew the box again, from its read again", async () => {
        const proc = fakePty();
        spawnMock.mockReturnValue(proc);
        await typedAt(proc);
        const startedAt = Date.now();
        /* Claude Code draws the box again, its cells changed, still holding the message. */
        proc.emitData(draw(['snd_a: notes on page.md.', '', 'My note: ok.']));
        await parsed();
        expect(restored()).toEqual([]);
        parentPort.send({ type: 'restore-hook', startedAt, head: promptHead('other prompt') });
        expect(restored()).toEqual([]);
        parentPort.send({ type: 'restore-hook', startedAt, head: promptHead(TEXT) });
        /* One frame from the hook's start waits for a later one, and no chunk
           comes: the host reads the box again. */
        expect(restored()).toEqual([]);
        await vi.waitFor(() => expect(restored()).toEqual([{ type: 'restored', id: 'ts_1', kind: 'restored', at: expect.any(Number) }]), { timeout: 1_000 });
      });

      it('reads a box a dialog hides once when its read is due, then waits for the next chunk rather than reading again and again', async () => {
        vi.useFakeTimers();
        try {
          const proc = fakePty();
          spawnMock.mockReturnValue(proc);
          await typedAt(proc);
          const startedAt = Date.now();
          proc.emitData(draw(['snd_a: notes on page.md.', '', 'My note: ok.']));
          await parsed();
          /* A dialog takes the box's place before the hook's start comes. */
          proc.emitData('\x1b[2J\x1b[Ha dialog\r\n  1. Yes\r\n  2. No');
          await parsed();
          const beforeHook = boxReads.count;
          parentPort.send({ type: 'restore-hook', startedAt, head: promptHead(TEXT) });
          await vi.advanceTimersByTimeAsync(RESTORE_SETTLE_MS);
          expect(boxReads.count).toBeGreaterThan(beforeHook);
          /* No chunk comes for a second: the host reads nothing in it. */
          const reads = boxReads.count;
          await vi.advanceTimersByTimeAsync(1_000);
          expect(boxReads.count - reads).toBe(0);
          expect(restored()).toEqual([]);
          /* The dialog closes and the box draws again: the read comes back. */
          proc.emitData(draw(['snd_a: notes on page.md.', 'My note: ok.']));
          await vi.waitFor(() => expect(restored()).toEqual([{ type: 'restored', id: 'ts_1', kind: 'restored', at: expect.any(Number) }]));
        } finally {
          vi.useRealTimers();
        }
      });

      it.each<[string, unknown, number]>([
        ['a malformed arm', { id: 'ts_1' }, 10_000],
        ['the arm of a write the host declined as expired', ARM, -1],
      ])('watches nothing for %s', async (_name, restore, expiresIn) => {
        const proc = fakePty();
        spawnMock.mockReturnValue(proc);
        await typedAt(proc, restore, Date.now() + expiresIn);
        proc.emitData(EMPTY);
        proc.emitData(HELD);
        await parsed();
        expect(restored()).toEqual([]);
      });
    });

    it('answers null, and still starts claude, when @xterm/headless fails to load', async () => {
      vi.doMock('@xterm/headless', () => { throw new Error('module missing'); });
      try {
        vi.resetModules();
        parentPort = new FakeParentPort();
        Object.assign(process, { parentPort });
        await import('./coding-pty-host');
        const proc = fakePty();
        spawnMock.mockReturnValue(proc);
        parentPort.send({ ...START, screen: 'claude_code' });
        await vi.waitFor(() => expect(parentPort.postMessage).toHaveBeenCalledWith({ type: 'started', pid: 4242 }));
        proc.emitData('one');
        expect(parentPort.postMessage).toHaveBeenCalledWith({ type: 'data', data: 'one', cols: 20, rows: 4 });
        expect(await readScreen('r1')).toEqual({ type: 'screen', requestId: 'r1', screen: null, unread: 'no_mirror' });
      } finally {
        vi.doUnmock('@xterm/headless');
      }
    });
  });

  it('routes write/resize/kill to the spawned pty', async () => {
    const proc = fakePty();
    spawnMock.mockReturnValue(proc);
    parentPort.send({ type: 'start', cliPath: '/bin/claude', args: [], cwd: '/proj', cols: 80, rows: 24, env: {} });
    await vi.waitFor(() => expect(spawnMock).toHaveBeenCalled());

    parentPort.send({ type: 'write', data: 'ls\n' });
    parentPort.send({ type: 'resize', cols: 100, rows: 40 });
    parentPort.send({ type: 'kill' });

    expect(proc.write).toHaveBeenCalledWith('ls\n');
    expect(proc.resize).toHaveBeenCalledWith(100, 40);
    expect(proc.kill).toHaveBeenCalled();
  });

  it("carries the signal in 'exit' only when a signal ended the program", async () => {
    const proc = fakePty();
    spawnMock.mockReturnValue(proc);
    parentPort.send({ type: 'start', cliPath: '/bin/zsh', args: ['-l'], cwd: '/proj', cols: 80, rows: 24, env: {} });
    await vi.waitFor(() => expect(parentPort.postMessage).toHaveBeenCalledWith({ type: 'started', pid: 4242 }));
    const lastMessage = () => parentPort.postMessage.mock.calls.at(-1)?.[0];

    // `kill -9 $$`: node-pty reports code 0 and the signal apart.
    proc.emitExit({ exitCode: 0, signal: 9 });
    expect(lastMessage()).toStrictEqual({ type: 'exit', exitCode: 0, signal: 9 });
    proc.emitExit({ exitCode: 1, signal: 0 });
    expect(lastMessage()).toStrictEqual({ type: 'exit', exitCode: 1 });
    proc.emitExit({ exitCode: 2 });
    expect(lastMessage()).toStrictEqual({ type: 'exit', exitCode: 2 });
  });

  it('resizes only a live pty, and reports a resize that throws instead of failing the message', async () => {
    const proc = fakePty();
    spawnMock.mockReturnValue(proc);
    parentPort.send({ type: 'resize', cols: 100, rows: 40 });
    expect(proc.resize).not.toHaveBeenCalled();

    parentPort.send({ type: 'start', cliPath: '/bin/zsh', args: ['-l'], cwd: '/proj', cols: 80, rows: 24, env: {} });
    await vi.waitFor(() => expect(parentPort.postMessage).toHaveBeenCalledWith({ type: 'started', pid: 4242 }));
    proc.resize.mockImplementationOnce(() => { throw new Error('ioctl(2) failed, EBADF'); });
    parentPort.send({ type: 'resize', cols: 100, rows: 40 });
    expect(parentPort.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'error', where: 'resize', reason: 'ioctl(2) failed, EBADF' }));
    expect(parentPort.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ where: 'unhandledRejection' }));

    proc.emitExit({ exitCode: 0 });
    parentPort.send({ type: 'resize', cols: 120, rows: 40 });
    expect(proc.resize).toHaveBeenCalledTimes(1);
  });

  it("on a kill, stops claude and posts 'exit' only once claude has exited", async () => {
    const proc = fakePty();
    spawnMock.mockReturnValue(proc);
    parentPort.send({ type: 'start', cliPath: '/bin/claude', args: [], cwd: '/proj', cols: 80, rows: 24, env: {} });
    await vi.waitFor(() => expect(parentPort.postMessage).toHaveBeenCalledWith({ type: 'started', pid: 4242 }));

    parentPort.send({ type: 'kill' });

    expect(proc.kill).toHaveBeenCalled();
    expect(parentPort.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'exit' }));
    proc.emitExit({ exitCode: 129 });
    expect(parentPort.postMessage).toHaveBeenCalledWith({ type: 'exit', exitCode: 129 });
  });

  it('starts no claude when the kill arrives while node-pty is still loading', async () => {
    const proc = fakePty();
    spawnMock.mockReturnValue(proc);

    parentPort.send({ type: 'start', cliPath: '/bin/claude', args: [], cwd: '/proj', cols: 80, rows: 24, env: {} });
    parentPort.send({ type: 'kill' });
    // Long enough for the mocked import to resolve, as the first test shows.
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(spawnMock).not.toHaveBeenCalled();
    expect(parentPort.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'started' }));
  });

  it('never types into the CLI on its own, so a relaunch never sends a message the user did not type', async () => {
    vi.useFakeTimers();
    try {
      const proc = fakePty();
      spawnMock.mockReturnValue(proc);

      parentPort.send({ type: 'start', cliPath: '/bin/claude', args: [], cwd: '/proj', cols: 80, rows: 24, env: {}, initialInput: 'hi\r' });
      await vi.advanceTimersByTimeAsync(0);
      proc.emitData('output');
      await vi.advanceTimersByTimeAsync(5000);

      expect(proc.write).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  describe("a terminal tab's close check", () => {
    const answer = (requestId: string) => vi.waitFor(() => {
      const reply = parentPort.postMessage.mock.calls.map(([message]) => message).find((message) => message.type === 'process' && message.requestId === requestId);
      expect(reply).toBeDefined();
      return reply.foreground;
    });

    async function startShell() {
      const proc = fakePty();
      spawnMock.mockReturnValue(proc);
      parentPort.send({ type: 'start', cliPath: '/bin/zsh', args: ['-l'], cwd: '/proj', cols: 80, rows: 24, env: {} });
      await vi.waitFor(() => expect(parentPort.postMessage).toHaveBeenCalledWith({ type: 'started', pid: 4242 }));
      return proc;
    }

    it("answers from the pty's foreground process group, naming a job by its command line", async () => {
      parentPort.send({ type: 'process', requestId: 'r0' });
      await expect(answer('r0')).resolves.toEqual({ kind: 'idle' });
      expect(ps.execFile).not.toHaveBeenCalled();

      const proc = await startShell();

      // The shell at its prompt holds the pty's foreground group.
      ps.answers.push({ error: null, stdout: ' 4242\n' }, { error: null, stdout: '-zsh\n' });
      proc.process = '-zsh';
      parentPort.send({ type: 'process', requestId: 'r1' });
      await expect(answer('r1')).resolves.toEqual({ kind: 'leader', name: 'zsh', command: '-zsh' });
      expect(ps.execFile).toHaveBeenNthCalledWith(1, '/bin/ps', ['-o', 'tpgid=', '-p', '4242'], expect.objectContaining({ timeout: expect.any(Number) }), expect.any(Function));
      expect(ps.execFile).toHaveBeenNthCalledWith(2, '/bin/ps', ['-o', 'args=', '-p', '4242'], expect.objectContaining({ timeout: expect.any(Number) }), expect.any(Function));

      // `zsh ./long-migration.sh` runs in a group of its own under the same name.
      ps.answers.push({ error: null, stdout: '5150\n' }, { error: null, stdout: 'zsh ./long-migration.sh\n' });
      parentPort.send({ type: 'process', requestId: 'r2' });
      await expect(answer('r2')).resolves.toEqual({ kind: 'program', name: 'zsh ./long-migration.sh' });
      expect(ps.execFile).toHaveBeenLastCalledWith('/bin/ps', ['-o', 'args=', '-p', '5150'], expect.objectContaining({ timeout: expect.any(Number) }), expect.any(Function));

      // A command line ps can't read falls back to the process name.
      ps.answers.push({ error: null, stdout: '5151\n' }, { error: Object.assign(new Error('exit 1'), { code: 1 }), stdout: '' });
      proc.process = 'sleep';
      parentPort.send({ type: 'process', requestId: 'r3' });
      await expect(answer('r3')).resolves.toEqual({ kind: 'program', name: 'sleep' });

      // ps failing, timing out or printing no group can't tell.
      ps.answers.push({ error: Object.assign(new Error('timed out'), { killed: true }), stdout: '' });
      parentPort.send({ type: 'process', requestId: 'r4' });
      await expect(answer('r4')).resolves.toEqual({ kind: 'unknown' });
      ps.answers.push({ error: null, stdout: '-1\n' });
      parentPort.send({ type: 'process', requestId: 'r5' });
      await expect(answer('r5')).resolves.toEqual({ kind: 'unknown' });

      proc.emitExit({ exitCode: 0 });
      parentPort.send({ type: 'process', requestId: 'r6' });
      await expect(answer('r6')).resolves.toEqual({ kind: 'idle' });
    });

    it('answers leader with the program a shell `exec`ed into, which keeps the shell pid', async () => {
      const proc = await startShell();
      ps.answers.push({ error: null, stdout: '4242\n' }, { error: null, stdout: 'ssh bastion\n' });
      proc.process = 'ssh';
      parentPort.send({ type: 'process', requestId: 'exec' });
      await expect(answer('exec')).resolves.toEqual({ kind: 'leader', name: 'ssh', command: 'ssh bastion' });

      // A leader whose name can't be read can't tell the shell from a program.
      ps.answers.push({ error: null, stdout: '4242\n' });
      Object.defineProperty(proc, 'process', { get: () => { throw new Error('ioctl(2) failed, EBADF'); } });
      parentPort.send({ type: 'process', requestId: 'closing' });
      await expect(answer('closing')).resolves.toEqual({ kind: 'unknown' });
    });

    it('cuts a long command line to 40 characters, the last an ellipsis, without splitting an emoji', async () => {
      const proc = await startShell();
      proc.process = 'node';
      const long = 'node ./scripts/migrate.js --env staging --dry-run=false';
      ps.answers.push({ error: null, stdout: '5150\n' }, { error: null, stdout: `${long}\n` });
      parentPort.send({ type: 'process', requestId: 'long' });
      const cut = await answer('long');
      expect(cut).toEqual({ kind: 'program', name: `${long.slice(0, 39)}…` });
      expect(Array.from(cut.name)).toHaveLength(40);

      // 38 letters and two emoji are 40 code points but 42 UTF-16 units: no cut.
      const fits = `${'x'.repeat(38)}😀😀`;
      ps.answers.push({ error: null, stdout: '5151\n' }, { error: null, stdout: `${fits}\n` });
      parentPort.send({ type: 'process', requestId: 'fits' });
      await expect(answer('fits')).resolves.toEqual({ kind: 'program', name: fits });

      const over = `${'x'.repeat(38)}😀😀😀`;
      ps.answers.push({ error: null, stdout: '5152\n' }, { error: null, stdout: `${over}\n` });
      parentPort.send({ type: 'process', requestId: 'over' });
      await expect(answer('over')).resolves.toEqual({ kind: 'program', name: `${'x'.repeat(38)}😀…` });
    });

    it("shortens each absolute path in the command line to its last part before the cut, so an interpreter's install path doesn't hide the command", async () => {
      await startShell();
      // pnpm through corepack keeps node's argv, so ps prints both install paths.
      const nvm = '/Users/me/.nvm/versions/node/v22.12.0';
      ps.answers.push({ error: null, stdout: '5150\n' }, { error: null, stdout: `${nvm}/bin/node ${nvm}/lib/node_modules/corepack/dist/pnpm.js dev --filter web\n` });
      parentPort.send({ type: 'process', requestId: 'pnpm' });
      await expect(answer('pnpm')).resolves.toEqual({ kind: 'program', name: 'node pnpm.js dev --filter web' });

      ps.answers.push({ error: null, stdout: '5151\n' }, { error: null, stdout: `node ${nvm}/bin/tsc --watch --project ./packages/desktop/tsconfig.json\n` });
      parentPort.send({ type: 'process', requestId: 'tsc' });
      await expect(answer('tsc')).resolves.toEqual({ kind: 'program', name: 'node tsc --watch --project ./packages/d…' });
    });

    it('gives both ps reads one deadline, and names the process when the group read spends it', async () => {
      const proc = await startShell();
      proc.process = 'sleep';
      let now = 0;
      const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
      try {
        // The group read takes 400 ms, so the command line read gets the 600 ms left.
        ps.execFile.mockImplementationOnce((_file: string, _args: string[], _options: unknown, callback: (error: Error | null, stdout: string) => void) => {
          now += 400;
          callback(null, '5150\n');
        });
        ps.answers.push({ error: null, stdout: 'sleep 30\n' });
        parentPort.send({ type: 'process', requestId: 'slow' });
        await expect(answer('slow')).resolves.toEqual({ kind: 'program', name: 'sleep 30' });
        expect(ps.execFile).toHaveBeenNthCalledWith(1, '/bin/ps', ['-o', 'tpgid=', '-p', '4242'], { timeout: 1_000 }, expect.any(Function));
        expect(ps.execFile).toHaveBeenNthCalledWith(2, '/bin/ps', ['-o', 'args=', '-p', '5150'], { timeout: 600 }, expect.any(Function));

        // A group read that takes the whole second leaves no time for the command line.
        ps.execFile.mockImplementationOnce((_file: string, _args: string[], _options: unknown, callback: (error: Error | null, stdout: string) => void) => {
          now += 1_000;
          callback(null, '5151\n');
        });
        parentPort.send({ type: 'process', requestId: 'spent' });
        await expect(answer('spent')).resolves.toEqual({ kind: 'program', name: 'sleep' });
        expect(ps.execFile).toHaveBeenCalledTimes(3);
      } finally {
        clock.mockRestore();
      }
    });
  });
});
