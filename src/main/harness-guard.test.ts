import { describe, expect, it } from 'vitest';
import { harnessAllowsApp, harnessPids } from './harness-guard';

describe('the harness guard on main (live evals only)', () => {
  it('is off unless COWORK_HARNESS_ALLOW_PIDS is set', async () => {
    expect(harnessPids(undefined)).toBeNull();
    expect(harnessPids('  ')).toBeNull();
    expect(await harnessAllowsApp('Notes', null)).toBe(true);
  });
  it('opens only an app the harness started; set but empty allows nothing', async () => {
    const names = async () => new Set(['google chrome', 'textedit']);
    expect([...harnessPids('12, 34')!]).toEqual([12, 34]);
    expect(await harnessAllowsApp('TextEdit', new Set([12]), names)).toBe(true);
    expect(await harnessAllowsApp('Notes', new Set([12]), names)).toBe(false);
    expect(await harnessAllowsApp('TextEdit', harnessPids('x')!, async () => new Set())).toBe(false);
  });
});
