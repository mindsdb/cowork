/* build/linux-bin/cowork-open-browser, the opener a sign-in's BROWSER names
   on Linux, run by /bin/sh with stand-ins for setsid and the browsers. */
import { execFileSync } from 'child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const OPENER = path.join(__dirname, '..', '..', '..', 'build', 'linux-bin', 'cowork-open-browser');
const ADDRESS = 'https://login.example.test/authorize?a=1&b=$(touch planted);*&c=%2F';

describe.skipIf(process.platform === 'win32')('the opener a Linux sign-in runs', () => {
  let folder: string;
  beforeEach(() => { folder = mkdtempSync(path.join(tmpdir(), 'cowork opener ')); });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  /* Runs the opener where only `programs` exist, and gives what setsid was
     told to run and the browser variables it ran with. */
  function open(programs: readonly string[], env: Record<string, string> = {}) {
    const bin = path.join(folder, 'bin');
    mkdirSync(bin);
    for (const name of programs) writeFileSync(path.join(bin, name), '#!/bin/sh\nexit 0\n');
    writeFileSync(path.join(bin, 'setsid'),
      '#!/bin/sh\nfor word in "$@"; do printf "%s\\n" "$word"; done > ran\nprintf "%s\\n" "${BROWSER-unset}" "${COWORK_LOGIN_BROWSER-unset}" > browser\n');
    for (const name of [...programs, 'setsid']) chmodSync(path.join(bin, name), 0o755);
    const run = () => execFileSync('/bin/sh', [OPENER, ADDRESS], { cwd: folder, env: { PATH: bin, BROWSER: 'cowork-open-browser', ...env }, stdio: 'ignore' });
    const lines = (file: string) => readFileSync(path.join(folder, file), 'utf8').trimEnd().split('\n');
    return { run, ran: () => lines('ran'), browser: () => lines('browser') };
  }

  it.each([
    ['xdg-open', ['x-www-browser', 'xdg-open']],
    ['x-www-browser', ['x-www-browser']],
  ])('opens the address with %s in a session of its own, and leaves BROWSER unset for it', (opener, programs) => {
    const { run, ran, browser } = open(programs);
    run();
    expect(ran()).toEqual([opener, ADDRESS]);
    expect(browser()).toEqual(['unset', 'unset']);
  });

  it.each([
    ['firefox', ['firefox', ADDRESS]],
    ['firefox --new-window', ['firefox', '--new-window', ADDRESS]],
    ['missing:firefox --url=%s --new-window', ['firefox', '--url=' + ADDRESS, '--new-window']],
    ['missing', ['xdg-open', ADDRESS]],
    ['firefox *', ['firefox', '*', ADDRESS]],
  ])("runs the person's own BROWSER, %s, and hands it back to the browser", (own, words) => {
    const { run, ran, browser } = open(['firefox', 'xdg-open'], { COWORK_LOGIN_BROWSER: own });
    run();
    expect(ran()).toEqual(words);
    expect(browser()).toEqual([own, 'unset']);
  });

  it('fails when there is no browser to open', () => {
    expect(open([]).run).toThrow();
  });
});
