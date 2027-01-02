import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { diagnostic, setDiagnosticSink } from '../shared/diagnostics';
import { DESKTOP_LOG_NAME, startDesktopLog } from './desktop-log';

/* writeSync stays the real one unless a test makes it fail. */
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return { ...actual, writeSync: vi.fn(actual.writeSync) };
});

let folder: string;

beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-log-'));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  setDiagnosticSink(null);
  vi.restoreAllMocks();
  fs.rmSync(folder, { recursive: true, force: true });
});

const lines = (file: string) => fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line).event);

describe('startDesktopLog', () => {
  it('writes each diagnostic line from INFO up as it is logged, while the console keeps WARNING and up', () => {
    const logPath = startDesktopLog(path.join(folder, 'logs'));
    expect(logPath).toBe(path.join(folder, 'logs', DESKTOP_LOG_NAME));
    const consoleInfo = vi.spyOn(console, 'log').mockImplementation(() => {});
    diagnostic('test', 'INFO', 'first_step');
    diagnostic('test', 'DEBUG', 'detail_step');
    diagnostic('test', 'WARNING', 'second_step');
    expect(lines(logPath!)).toEqual(['first_step', 'second_step']);
    expect(consoleInfo).not.toHaveBeenCalled();
  });

  it("keeps the previous launch's file as desktop.log.1 and starts a fresh one", () => {
    startDesktopLog(folder);
    diagnostic('test', 'WARNING', 'earlier_launch');
    const logPath = startDesktopLog(folder)!;
    diagnostic('test', 'WARNING', 'this_launch');
    expect(lines(`${logPath}.1`)).toEqual(['earlier_launch']);
    expect(lines(logPath)).toEqual(['this_launch']);
  });

  it('leaves logging to the console, and never throws, when the folder cannot be made', () => {
    const blocker = path.join(folder, 'not-a-folder');
    fs.writeFileSync(blocker, '');
    expect(startDesktopLog(path.join(blocker, 'logs'))).toBeNull();
    expect(() => diagnostic('test', 'WARNING', 'still_logs')).not.toThrow();
    expect(console.warn).toHaveBeenCalledOnce();
  });

  it('stops the file, and never throws, once a write fails', () => {
    const logPath = startDesktopLog(folder)!;
    vi.mocked(fs.writeSync).mockImplementationOnce(() => { throw new Error('EIO'); });
    expect(() => diagnostic('test', 'WARNING', 'lost_line')).not.toThrow();
    diagnostic('test', 'WARNING', 'after_failure');
    expect(fs.readFileSync(logPath, 'utf8')).toBe('');
  });
});
