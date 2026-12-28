import { expect, it } from 'vitest';
import { fixtureScreens, inputScreen } from '../../../tests/helpers/claudeScreens';
import type { ScreenRead, ScreenSnapshot } from './claude-screen';
import { TERMINAL_KEY_QUIET_MS, terminalHold, type CheckedTerminal } from './terminal-hold';

function terminal(screen: ScreenSnapshot | null, fields: { keyAge?: number; typedDuringRead?: boolean } = {}): CheckedTerminal {
  return {
    inputMark: () => 0, keyAgeMs: () => fields.keyAge ?? Infinity,
    screen: async (): Promise<ScreenRead> => (screen ? { kind: 'read', screen } : { kind: 'unread', reason: 'no_mirror' }),
    userKeysSince: () => fields.typedDuringRead ?? false,
  };
}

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
