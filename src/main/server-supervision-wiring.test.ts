import { readFileSync } from 'fs';
import { resolve } from 'path';
import { describe, expect, it } from 'vitest';

/* Main restarts a sidecar that exits unasked. Every way the app or the machine
   goes down has to end that first, or a sidecar the OS kills on the way down
   comes back a second later. app.ts wires these to Electron, which no unit test
   here runs, so this reads the source. */
const app = readFileSync(resolve(__dirname, 'app.ts'), 'utf8');

describe('what ends the sidecar restart supervisor', () => {
  it.each([
    // Before the drain starts, so nothing the drain's stop leaves restarts.
    ['a quit', /function requestQuitDrain\(\)[^{]*\{\s*appQuitting = true;\s*endServerSupervision\(\);\s*quitDrain \?\?=/],
    ['the quit before an update installs', /autoUpdater\.on\('before-quit-for-update',[^\n]*endServerSupervision\(\)/],
    ['a macOS or Linux shutdown', /powerMonitor\.on\('shutdown', endServerSupervision\)/],
    ['a Windows shutdown, restart or sign-out', /mainWindow\.on\('session-end', endServerSupervision\)/],
  ])('%s', (_name, wiring) => {
    expect(app).toMatch(wiring);
  });
});

describe("a person's Stop", () => {
  it('holds the sidecar down against a window start until a person starts it', () => {
    expect(app).toMatch(/ipcMain\.handle\('server:stop',(?:(?!ipcMain\.handle)[\s\S])*?await stopServerForPerson\(\);/);
  });

  it("tells the window that a person's Stop held its start back", () => {
    expect(app).toMatch(/ipcMain\.handle\('server:start',(?:(?!ipcMain\.handle)[\s\S])*?result\.stoppedByPerson \? \{ stoppedByPerson: true \}/);
  });
});
