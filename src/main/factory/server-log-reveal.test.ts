import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const shell = vi.hoisted(() => ({
  showItemInFolder: vi.fn(),
  openPath: vi.fn(async () => ''),
}));
const logPath = vi.hoisted(() => ({ value: '' }));

vi.mock('electron', () => ({ shell }));
vi.mock('../server-process', () => ({ getServerLogPath: () => logPath.value }));

import { revealServerLog } from './server-log-reveal';

let home: string;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'server-log-reveal-'));
  shell.showItemInFolder.mockClear();
  shell.openPath.mockClear();
});

afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

describe('revealServerLog', () => {
  it('shows the log file when there is one', async () => {
    logPath.value = path.join(home, 'logs', 'cowork-server.log');
    fs.mkdirSync(path.dirname(logPath.value));
    fs.writeFileSync(logPath.value, 'server output');

    await revealServerLog();

    expect(shell.showItemInFolder).toHaveBeenCalledWith(logPath.value);
    expect(shell.openPath).not.toHaveBeenCalled();
  });

  it('opens the logs folder, creating it, before the server has ever logged', async () => {
    logPath.value = path.join(home, 'logs', 'cowork-server.log');

    await revealServerLog();

    expect(fs.statSync(path.join(home, 'logs')).isDirectory()).toBe(true);
    expect(shell.openPath).toHaveBeenCalledWith(path.join(home, 'logs'));
    expect(shell.showItemInFolder).not.toHaveBeenCalled();
  });

  it('never rejects when the folder cannot be made', async () => {
    /* A file where the logs folder should be. */
    fs.writeFileSync(path.join(home, 'logs'), 'not a folder');
    logPath.value = path.join(home, 'logs', 'cowork-server.log');

    await expect(revealServerLog()).resolves.toBeUndefined();
    expect(shell.openPath).not.toHaveBeenCalled();
  });
});
