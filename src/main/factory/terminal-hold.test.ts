import { expect, it, vi } from 'vitest';
import { fixtureScreens, inputScreen } from '../../../tests/helpers/claudeScreens';
import { KEY_ECHO_MS } from '../../shared/factory-send-queue';
import type { ScreenRead, ScreenSnapshot } from './claude-screen';
import { TERMINAL_KEY_QUIET_MS, terminalHold, waitOutLastKey, type CheckedTerminal } from './terminal-hold';

function terminal(screen: ScreenSnapshot | null, fields: { keyAge?: number; typedDuringRead?: boolean } = {}): CheckedTerminal {
  return {
    inputMark: () => 0, keyAgeMs: () => fields.keyAge ?? Infinity,
    screen: async (): Promise<ScreenRead> => (screen ? { kind: 'read', screen } : { kind: 'unread', reason: 'no_mirror' }),
    userKeysSince: () => fields.typedDuringRead ?? false,
  };
}

/* A terminal whose last key came `keyAge` ms ago, on a clock only the wait's
   sleeps move. `during` runs at the first sleep's end. */
function waiting(keyAge: number, during: (state: { typed: boolean; running: boolean; current: boolean }) => void = () => undefined) {
  const state = { typed: false, running: true, current: true };
  let age = keyAge;
  const sleep = vi.fn(async (ms: number) => { age += ms; if (sleep.mock.calls.length === 1) during(state); });
  const terminal = { running: () => state.running, typedSince: () => state.typed, keyAgeMs: () => age };
  return { sleep, state, wait: () => waitOutLastKey(terminal, 0, () => state.current, sleep) };
}

it('waits until the last key is KEY_ECHO_MS old, and not at all for an older key or none', async () => {
  const recent = waiting(200);
  await recent.wait();
  expect(recent.sleep.mock.calls).toEqual([[KEY_ECHO_MS - 200]]);
  for (const age of [KEY_ECHO_MS, Infinity]) {
    const old = waiting(age);
    await old.wait();
    expect(old.sleep).not.toHaveBeenCalled();
  }
});

it.each<[string, Parameters<typeof waiting>[1]]>([
  ['a key since the mark', state => { state.typed = true; }],
  ["the terminal's end", state => { state.running = false; }],
  ['a caller that no longer wants it', state => { state.current = false; }],
])('waits no longer after %s', async (_name, during) => {
  /* A clock that never reaches KEY_ECHO_MS leaves the check alone to end the wait. */
  const state = { typed: false, running: true, current: true };
  const sleep = vi.fn(async () => {
    if (sleep.mock.calls.length > 1) throw new Error('waited on');
    during!(state);
  });
  await waitOutLastKey({ running: () => state.running, typedSince: () => state.typed, keyAgeMs: () => 0 }, 0, () => state.current, sleep);
  expect(sleep).toHaveBeenCalledOnce();
});

it('holds nothing at an empty box, and holds for unsent text', async () => {
  expect(await terminalHold(terminal(inputScreen('')))).toBeNull();
  expect(await terminalHold(terminal(inputScreen('ask the build agent')))).toBe('unsent_text');
});

it("holds nothing at one of Cowork's own prompts alone in the box, and holds for the user's words beside it", async () => {
  const own = ['continue', 'Write your resume card, then stop.'];
  for (const text of own) expect(await terminalHold(terminal(inputScreen(text)), own), text).toBeNull();
  expect(await terminalHold(terminal(inputScreen('continue')))).toBe('unsent_text');
  expect(await terminalHold(terminal(inputScreen('continue with the plan')), own)).toBe('unsent_text');
  expect(await terminalHold(terminal(inputScreen('continue'), { keyAge: 0 }), own)).toBe('terminal_busy');
});

it('holds for a key just typed, a key typed during the read and a screen it cannot read', async () => {
  expect(await terminalHold(terminal(inputScreen(''), { keyAge: TERMINAL_KEY_QUIET_MS - 1 }))).toBe('terminal_busy');
  expect(await terminalHold(terminal(inputScreen(''), { typedDuringRead: true }))).toBe('terminal_busy');
  expect(await terminalHold(terminal(null))).toBe('terminal_busy');
});

it('holds at every recorded screen whose box is not clear, such as a dialog, a menu or a draft', async () => {
  /* Vim's normal mode keeps Cowork from typing into an empty box, and the end types nothing. */
  const emptyInVim = ['vim-normal-empty', 'vim-normal-after-submit', 'sv-finished-normal', 'sv-finished-normal-2'];
  const taken = (await fixtureScreens()).filter(fixture => !fixture.check.clear);
  expect(taken.map(({ label }) => label)).toEqual(expect.arrayContaining([...emptyInVim, 'vim-normal-draft']));
  for (const { label, screen } of taken) {
    const hold = await terminalHold(terminal(screen));
    if (emptyInVim.includes(label)) expect(hold, label).toBeNull();
    else if (label === 'vim-normal-draft') expect(hold, label).toBe('unsent_text');
    else expect(hold, label).not.toBeNull();
  }
});
