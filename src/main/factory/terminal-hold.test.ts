import { expect, it } from 'vitest';
import { fixtureScreens, inputScreen } from '../../../tests/helpers/claudeScreens';
import type { ScreenRead, ScreenSnapshot } from './claude-screen';
import type { EditorMode } from './redirects';
import { TERMINAL_KEY_QUIET_MS, terminalHold, type CheckedTerminal } from './terminal-hold';

function terminal(screen: ScreenSnapshot | null, fields: { keyAge?: number; typedDuringRead?: boolean; editorMode?: EditorMode } = {}): CheckedTerminal {
  return {
    editorMode: async () => fields.editorMode ?? 'normal', inputMark: () => 0, keyAgeMs: () => fields.keyAge ?? Infinity,
    screen: async (): Promise<ScreenRead> => (screen ? { kind: 'read', screen } : { kind: 'unread', reason: 'no_mirror' }),
    userKeysSince: () => fields.typedDuringRead ?? false,
  };
}

it('holds nothing at an empty box, and holds for unsent text', async () => {
  expect(await terminalHold(terminal(inputScreen('')))).toBeNull();
  expect(await terminalHold(terminal(inputScreen('ask the build agent')))).toBe('unsent_text');
});

it('holds for a key just typed, a key typed during the read and a screen it cannot read', async () => {
  expect(await terminalHold(terminal(inputScreen(''), { keyAge: TERMINAL_KEY_QUIET_MS - 1 }))).toBe('terminal_busy');
  expect(await terminalHold(terminal(inputScreen(''), { typedDuringRead: true }))).toBe('terminal_busy');
  expect(await terminalHold(terminal(null))).toBe('terminal_busy');
});

it('holds at every recorded screen whose box is not clear, such as a dialog, a menu or a draft', async () => {
  const taken = (await fixtureScreens()).filter(fixture => !fixture.check.clear);
  expect(taken.length).toBeGreaterThan(0);
  for (const { label, screen, editorMode } of taken) expect(await terminalHold(terminal(screen, { editorMode })), label).not.toBeNull();
});
