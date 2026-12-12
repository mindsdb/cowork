import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../shared/diagnostics', () => ({ diagnostic: vi.fn() }));

import { diagnostic } from '../../shared/diagnostics';
import {
  NO_SAVED_USER_TERMINALS, parseSavedUserTerminals, readSavedUserTerminals, USER_TERMINAL_FILE, userTerminalName, writeSavedUserTerminals,
} from './user-terminal-store';

let root: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'user-terminals-'));
  vi.mocked(diagnostic).mockClear();
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('user terminal store', () => {
  it('reads nothing saved from a missing file', () => {
    expect(readSavedUserTerminals(root)).toBe(NO_SAVED_USER_TERMINALS);
    expect(readSavedUserTerminals(path.join(root, 'missing'))).toBe(NO_SAVED_USER_TERMINALS);
  });

  it('writes owner-only, atomically, and reads back what it wrote', () => {
    const accountRoot = path.join(root, 'accounts', 'a1');
    const saved = {
      tabs: [{ id: 'a', folder: '/Users/me/Projects/cowork', shell: '/bin/bash', name: 'auth' }],
      defaultShell: '/bin/zsh',
      screenReaderMode: true,
    };
    writeSavedUserTerminals(accountRoot, saved);
    expect(readSavedUserTerminals(accountRoot)).toEqual(saved);
    expect(statSync(path.join(accountRoot, USER_TERMINAL_FILE)).mode & 0o777).toBe(0o600);
    expect(statSync(accountRoot).mode & 0o777).toBe(0o700);
  });

  it('reads a file that is not the expected JSON as nothing saved, with a diagnostic', () => {
    for (const text of ['{not json', '[]', '{"tabs": "a"}', 'null']) {
      writeFileSync(path.join(root, USER_TERMINAL_FILE), text);
      expect(readSavedUserTerminals(root)).toBe(NO_SAVED_USER_TERMINALS);
    }
    expect(diagnostic).toHaveBeenCalledTimes(4);
  });

  it('throws on a read that fails for any other reason, so a save never replaces tabs it could not read', () => {
    mkdirSync(path.join(root, USER_TERMINAL_FILE));
    expect(() => readSavedUserTerminals(root)).toThrow();
  });

  it('drops saved tabs it cannot use, and duplicate ids', () => {
    expect(parseSavedUserTerminals({
      tabs: [
        { id: 'a', folder: '/tmp', shell: '/bin/zsh', name: null },
        { id: 'a', folder: '/Users/me', shell: '/bin/zsh', name: null },
        { id: 'b', folder: 'relative', shell: '/bin/zsh' },
        { id: 'c', folder: '/tmp', shell: 'zsh' },
        { id: '', folder: '/tmp', shell: '/bin/zsh' },
        { id: 'd', folder: '/tmp/\ud83d', shell: '/bin/zsh' },
        { id: 'e', folder: '/tmp', shell: '/bin/zsh', name: 7 },
        { id: 'f', folder: '/tmp', shell: '/bin/zsh' },
        'g',
      ],
      defaultShell: 'zsh',
      screenReaderMode: 'yes',
    })).toEqual({
      tabs: [{ id: 'a', folder: '/tmp', shell: '/bin/zsh', name: null }, { id: 'f', folder: '/tmp', shell: '/bin/zsh', name: null }],
      defaultShell: null,
      screenReaderMode: false,
    });
  });

  it('counts a name by code point, so the cut keeps an emoji whole, and writes it well-formed', () => {
    expect(userTerminalName('x'.repeat(47) + '😀😀')).toBe('x'.repeat(47) + '😀');
    expect(userTerminalName('😀'.repeat(60))).toBe('😀'.repeat(48));
    expect(userTerminalName('x'.repeat(47) + '\ud83d')).toBe('x'.repeat(47) + '\uFFFD');
    const name = userTerminalName('x'.repeat(47) + '😀') ?? null;
    expect(name).toBe('x'.repeat(47) + '😀');
    writeSavedUserTerminals(root, { tabs: [{ id: 'a', folder: '/tmp', shell: '/bin/zsh', name }], defaultShell: null, screenReaderMode: false });
    expect(readFileSync(path.join(root, USER_TERMINAL_FILE), 'utf8')).not.toMatch(/\\ud8/i);
    expect(readSavedUserTerminals(root).tabs[0].name).toBe(name);
  });
});
