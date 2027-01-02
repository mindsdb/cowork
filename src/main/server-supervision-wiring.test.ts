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
    // Electron sends it only once the session really ends, so it can't fail to follow.
    ['a Windows shutdown, restart or sign-out', /mainWindow\.on\('session-end', endServerSupervision\)/],
  ])('%s', (_name, wiring) => {
    expect(app).toMatch(wiring);
  });
});

/* Each of these can fail to follow, as when another app cancels the logout or
   the installer fails, so each holds restarts back rather than ends them. */
describe('what holds the sidecar restart supervisor', () => {
  it.each([
    ['the quit before an update installs', /autoUpdater\.on\('before-quit-for-update',[^\n]*holdServerSupervision\(\)/],
    ['a macOS or Linux shutdown', /powerMonitor\.on\('shutdown', holdServerSupervision\)/],
  ])('%s', (_name, wiring) => {
    expect(app).toMatch(wiring);
  });

  it('ends neither of them for good', () => {
    expect(app).not.toMatch(/on\('(?:before-quit-for-update|shutdown)',[^\n]*endServerSupervision/);
  });
});

describe('an update install that fails after its quit began', () => {
  it('marks the quit as the update\'s', () => {
    expect(app).toMatch(/autoUpdater\.on\('before-quit-for-update', \(\) => \{[^\n]*quittingForUpdate = true;/);
  });

  it('stops counting the app as quitting once the install leaves installing, unless a quit drain runs', () => {
    expect(app).toMatch(/onShellAutoUpdateSnapshot\(\(snapshot\) => \{\s*if \(!quittingForUpdate \|\| snapshot\.phase === 'installing'\) return;\s*quittingForUpdate = false;\s*if \(quitDrain === null\) appQuitting = false;/);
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
