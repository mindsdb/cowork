import { describe, it, expect } from 'vitest';
import {
  SERVER_START_CAP_MS,
  backendFailureCopy,
  classifyStartFailure,
  dataStoreReason,
  exitCodeLabel,
  lastStartFailed,
} from './server-status';
import { DATA_STORE_REFUSALS } from './server-launch';

describe('start cap', () => {
  it('is one number, big enough for the slowest case any build can hit', () => {
    // Deliberately not split by build kind: a dev-only allowance means a start
    // that passes locally can still be killed in a packaged build, so the
    // failure only ever reproduces on a customer's machine. A dev boot may
    // build a whole .venv on a cold cache, so that is the case it is sized for.
    expect(SERVER_START_CAP_MS).toBeGreaterThanOrEqual(180_000);
  });
});

describe('exitCodeLabel', () => {
  it('shows the real exit code whenever there is one', () => {
    expect(exitCodeLabel({ kind: 'exited', exitCode: 1 })).toBe('1');
    expect(exitCodeLabel({ kind: 'exited', exitCode: 0 })).toBe('0');
  });

  it('says "still starting" for a process we stopped waiting for', () => {
    // The regression this exists for: the tile read "never started" for a
    // backend that was importing normally.
    expect(exitCodeLabel({ kind: 'timeout', exitCode: null })).toBe('still starting');
  });

  it('keeps saying "still starting" even though our own reap left an exit code', () => {
    // taskkill /F makes the child exit 1. That code is ours, not the backend's,
    // so reporting it as "the exit code" would be the same lie in a new costume.
    expect(exitCodeLabel({ kind: 'timeout', exitCode: 1 })).toBe('still starting');
  });

  it('says "stopped" for a backend the user deliberately stopped', () => {
    // A signal kill leaves no exit code, so this used to read "never started"
    // for a backend that had been running perfectly.
    expect(exitCodeLabel({ kind: null, exitCode: null, stopIntentional: true })).toBe('stopped');
  });

  it('prefers the real code over the stop attribution', () => {
    expect(exitCodeLabel({ kind: null, exitCode: 0, stopIntentional: true })).toBe('0');
  });

  it('says "unknown" when the process died on its own without reporting a code', () => {
    expect(exitCodeLabel({ kind: 'exited', exitCode: null })).toBe('unknown');
    expect(exitCodeLabel({ kind: null, exitCode: null, stopIntentional: false })).toBe('unknown');
  });

  it('does not call an incompatible backend "never started" when it answered /health', () => {
    // The same file defines `incompatible` as a healthy backend that answered
    // but lacks the Code capability. Any exit code on it is from our reap.
    expect(exitCodeLabel({ kind: 'incompatible', exitCode: null })).toBe('not applicable');
    expect(exitCodeLabel({ kind: 'incompatible', exitCode: 1 })).toBe('not applicable');
  });

  it('says "never started" only when nothing ever ran', () => {
    expect(exitCodeLabel({ kind: 'spawn-error', exitCode: null })).toBe('never started');
    expect(exitCodeLabel({ kind: 'not-installed', exitCode: null })).toBe('never started');
    expect(exitCodeLabel({ kind: null, exitCode: null })).toBe('never started');
    expect(exitCodeLabel({ kind: null, exitCode: null, stopIntentional: null })).toBe('never started');
  });
});

describe('backendFailureCopy', () => {
  const base = { hasLog: false, port: 27903, portHolderPid: null };

  it('says the start stopped on the keys a sign-out left to remove, and that reopening retries it', () => {
    const copy = backendFailureCopy({ ...base, kind: 'credential-clear', hasLog: true });
    expect(copy.headline).toContain('sign-out');
    expect(copy.hints.some((h) => /Quit MindsHub Cowork completely and reopen it/.test(h))).toBe(true);
    expect(copy.hints.some((h) => /copy the log/i.test(h))).toBe(true);
  });

  it('does not ask for a log after a failed credential clear that printed nothing', () => {
    const copy = backendFailureCopy({ ...base, kind: 'credential-clear', hasLog: false });
    expect(copy.hints.some((h) => /copy the log/i.test(h))).toBe(false);
    expect(copy.hints.some((h) => /no log to send/.test(h))).toBe(true);
  });

  it('explains a timeout as a slow first launch and offers the recovery that works', () => {
    const copy = backendFailureCopy({ ...base, kind: 'timeout' });
    expect(copy.headline).toContain('still starting');
    expect(copy.hints.some((h) => /Quit the app/.test(h))).toBe(true);
  });

  it('never asks for a log when there is no log', () => {
    // The original panel told users to "copy the log and share it" in exactly
    // the state where the process died before printing anything.
    const copy = backendFailureCopy({ ...base, kind: 'timeout', hasLog: false });
    expect(copy.hints.some((h) => /copy the log/i.test(h))).toBe(false);
    expect(copy.hints.some((h) => /no log to send/.test(h))).toBe(true);
  });

  it('does not tell the user the backend died when it is still alive', () => {
    // One "it died before printing anything" sentence for every kind
    // contradicted the headline directly above it: a timed-out backend is
    // alive and still importing, and nothing ran at all in the other two.
    for (const kind of ['timeout', 'spawn-error', 'not-installed'] as const) {
      const copy = backendFailureCopy({ ...base, kind, hasLog: false });
      expect(copy.hints.some((h) => /died/.test(h))).toBe(false);
      expect(copy.hints.some((h) => /no log to send/.test(h))).toBe(true);
    }
    // Only the one kind where it is true says it.
    const exited = backendFailureCopy({ ...base, kind: 'exited', hasLog: false });
    expect(exited.hints.some((h) => /died before it printed anything/.test(h))).toBe(true);
  });

  it('says nothing has been captured yet when there is no failure at all', () => {
    const copy = backendFailureCopy({ ...base, kind: null, hasLog: false });
    expect(copy.hints.some((h) => /No log has been captured yet/.test(h))).toBe(true);
  });

  it('asks for the log when one exists', () => {
    const copy = backendFailureCopy({ ...base, kind: 'exited', hasLog: true });
    expect(copy.hints.some((h) => /copy the log below/.test(h))).toBe(true);
  });

  it('points at antivirus for a spawn error', () => {
    const copy = backendFailureCopy({ ...base, kind: 'spawn-error' });
    expect(copy.headline).toContain("couldn't be launched");
    expect(copy.hints.some((h) => /Antivirus/.test(h))).toBe(true);
  });

  it('sends an uninstalled backend to the installer', () => {
    const copy = backendFailureCopy({ ...base, kind: 'not-installed' });
    expect(copy.hints.some((h) => /Re-run the installer/.test(h))).toBe(true);
  });

  it('explains how to replace an older incompatible backend', () => {
    const copy = backendFailureCopy({ ...base, kind: 'incompatible' });
    expect(copy.headline).toContain('needs to be updated');
    expect(copy.hints.some((h) => /Quit MindsHub Cowork completely/.test(h))).toBe(true);
    expect(copy.hints.some((h) => /older incompatible version/.test(h))).toBe(true);
  });

  it('describes a boot-time death without guessing at a cause', () => {
    const copy = backendFailureCopy({ ...base, kind: 'exited' });
    expect(copy.headline).toContain('exited before it finished booting');
  });

  it('falls back to a plain not-running message when the kind is unknown', () => {
    const copy = backendFailureCopy({ ...base, kind: null });
    expect(copy.headline).toBe('The backend is not running.');
    expect(copy.hints).toContain('Start it below.');
  });

  it('names the process holding the port instead of guessing that one might be', () => {
    const copy = backendFailureCopy({ ...base, kind: 'timeout', portHolderPid: 4242 });
    expect(copy.hints.some((h) => h.includes('Process 4242') && h.includes('27903'))).toBe(true);
  });

  it('falls back to the legacy port in the copy when the port is unknown', () => {
    const copy = backendFailureCopy({ ...base, kind: 'timeout', port: null, portHolderPid: 7 });
    expect(copy.hints.some((h) => h.includes('port 26866'))).toBe(true);
  });

  it.each([
    [DATA_STORE_REFUSALS.UNSTAMPED, 'has no version record'],
    [DATA_STORE_REFUSALS.NEWER, 'A newer version of Cowork wrote the data'],
    [DATA_STORE_REFUSALS.MIGRATION_FAILED, 'An update of the data on this computer failed'],
  ])('says the local data could not be opened, and why, for %s', (dataStoreRefusal, reason) => {
    const copy = backendFailureCopy({ ...base, kind: 'data-store', dataStoreRefusal, hasLog: true });

    expect(copy.headline).toBe("Cowork couldn't open your local data.");
    expect(copy.hints[0]).toContain(reason);
    expect(copy.hints[0]).toBe(dataStoreReason(dataStoreRefusal));
    // Starting it again fails the same way, so the copy does not say to.
    expect(copy.hints).not.toContain('Start it below.');
  });

  it('keeps the headline and invents no reason for a data-store kind handed over without its code', () => {
    const copy = backendFailureCopy({ ...base, kind: 'data-store', hasLog: true });

    expect(copy.headline).toBe("Cowork couldn't open your local data.");
    const reasons = Object.values(DATA_STORE_REFUSALS).map((refusal) => dataStoreReason(refusal));
    expect(copy.hints.filter((hint) => reasons.includes(hint))).toEqual([]);
  });

  it('gives each data-store refusal its own reason', () => {
    const reasons = Object.values(DATA_STORE_REFUSALS).map((refusal) => dataStoreReason(refusal));

    expect(new Set(reasons).size).toBe(3);
  });
});

describe('classifyStartFailure', () => {
  const line = (code: string) => `The backend exited while starting up (code 3) after 0.4s. cowork-server: [${code}] the store could not be opened`;

  it.each(Object.values(DATA_STORE_REFUSALS))('reads %s from the error of a shell that reports a plain exit', (code) => {
    // A shell that predates the kind: `exited`, and no dataStoreRefusal field.
    expect(classifyStartFailure({ lastErrorKind: 'exited', lastError: line(code) }))
      .toEqual({ kind: 'data-store', dataStoreRefusal: code });
  });

  it('takes the code main read over the text of the error', () => {
    expect(classifyStartFailure({
      lastErrorKind: 'data-store',
      lastError: line('data_store_newer'),
      dataStoreRefusal: 'data_store_unstamped',
    })).toEqual({ kind: 'data-store', dataStoreRefusal: 'data_store_unstamped' });
  });

  it('keeps an exit with no code, or with a code it does not know, a plain exit', () => {
    const plain = { kind: 'exited', dataStoreRefusal: null };

    expect(classifyStartFailure({ lastErrorKind: 'exited', lastError: 'The backend exited while starting up (code 1) after 2.0s.' })).toEqual(plain);
    expect(classifyStartFailure({ lastErrorKind: 'exited', lastError: line('data_store_locked') })).toEqual(plain);
    expect(classifyStartFailure({ lastErrorKind: 'exited', lastError: null })).toEqual(plain);
  });

  it('calls a data-store kind with no readable code a plain exit, since no screen could explain it', () => {
    expect(classifyStartFailure({ lastErrorKind: 'data-store', lastError: 'The backend exited while starting up (code 3).', dataStoreRefusal: null }))
      .toEqual({ kind: 'exited', dataStoreRefusal: null });
  });

  it.each(['timeout', 'spawn-error', 'incompatible', 'not-installed', 'credential-clear', null] as const)(
    'leaves %s alone, even when its error quotes a data-store line',
    (kind) => {
      expect(classifyStartFailure({ lastErrorKind: kind, lastError: line('data_store_newer') }))
        .toEqual({ kind, dataStoreRefusal: null });
    },
  );
});

describe('lastStartFailed', () => {
  const failed = { running: false, starting: false, lastError: 'The backend exited while starting up (code 3).' };

  it('is true when no server is up and the last start left an error', () => {
    expect(lastStartFailed(failed)).toBe(true);
  });

  it('is false while a server runs or is starting', () => {
    expect(lastStartFailed({ ...failed, running: true })).toBe(false);
    expect(lastStartFailed({ ...failed, starting: true })).toBe(false);
  });

  it('is false when no start has failed: a stopped server, or one that died after it came up', () => {
    expect(lastStartFailed({ ...failed, lastError: null })).toBe(false);
    expect(lastStartFailed({ ...failed, lastError: '' })).toBe(false);
  });
});
