/*
 * The account's terminal tabs and Terminal settings, kept in
 * user-terminals.json in the account's data folder. Desktop main is the one
 * writer: a save replaces the file atomically. A missing file reads as no tabs
 * and the default settings; a file that isn't the expected JSON reads the
 * same, with a diagnostic, and the next save replaces it. Any other read
 * error throws, so a failed read never lets a save wipe the saved tabs.
 */

import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { diagnostic } from '../../shared/diagnostics';
import { USER_TERMINAL_NAME_MAX_CHARS } from '../../shared/user-terminal';

export const USER_TERMINAL_FILE = 'user-terminals.json';

export interface SavedUserTerminal {
  readonly id: string;
  readonly folder: string;
  readonly shell: string;
  readonly name: string | null;
}

export interface SavedUserTerminals {
  readonly tabs: readonly SavedUserTerminal[];
  readonly defaultShell: string | null;
  readonly screenReaderMode: boolean;
}

export const NO_SAVED_USER_TERMINALS: SavedUserTerminals = Object.freeze({ tabs: [], defaultShell: null, screenReaderMode: false });

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/* A UTF-16 surrogate with no partner. JSON.parse turns a "\\ud83d" escape
   into one, and a slice can cut an emoji in half. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

function wellFormed(value: string): boolean {
  return !new RegExp(LONE_SURROGATE.source).test(value);
}

function absolutePath(value: unknown): value is string {
  return typeof value === 'string' && value !== '' && path.isAbsolute(value) && wellFormed(value);
}

/* A rename's name: trimmed, well-formed, at most USER_TERMINAL_NAME_MAX_CHARS
   characters counted by code point, so the cut never splits an emoji; an
   empty name is no name. */
export function userTerminalName(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value !== 'string') return undefined;
  const name = Array.from(value.trim()).slice(0, USER_TERMINAL_NAME_MAX_CHARS).join('').replace(LONE_SURROGATE, '\uFFFD').trim();
  return name === '' ? null : name;
}

function savedTab(value: unknown): SavedUserTerminal | null {
  if (!record(value)) return null;
  const { id, folder, shell } = value;
  const name = userTerminalName(value.name ?? null);
  if (typeof id !== 'string' || id === '' || !absolutePath(folder) || !absolutePath(shell) || name === undefined) return null;
  return { id, folder, shell, name };
}

export function parseSavedUserTerminals(raw: unknown): SavedUserTerminals | null {
  if (!record(raw) || !Array.isArray(raw.tabs)) return null;
  const tabs: SavedUserTerminal[] = [];
  const ids = new Set<string>();
  for (const value of raw.tabs) {
    const tab = savedTab(value);
    if (!tab || ids.has(tab.id)) continue;
    ids.add(tab.id);
    tabs.push(tab);
  }
  return {
    tabs,
    defaultShell: absolutePath(raw.defaultShell) ? raw.defaultShell : null,
    screenReaderMode: raw.screenReaderMode === true,
  };
}

export function readSavedUserTerminals(root: string): SavedUserTerminals {
  let text: string;
  try {
    text = readFileSync(path.join(root, USER_TERMINAL_FILE), 'utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return NO_SAVED_USER_TERMINALS;
    throw error;
  }
  let parsed: SavedUserTerminals | null = null;
  try {
    parsed = parseSavedUserTerminals(JSON.parse(text));
  } catch {
    /* Not JSON: read as nothing saved, below. */
  }
  if (!parsed) {
    diagnostic('main.factory.user_terminal', 'WARNING', 'user_terminal_file_unreadable');
    return NO_SAVED_USER_TERMINALS;
  }
  return parsed;
}

export function writeSavedUserTerminals(root: string, saved: SavedUserTerminals): void {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const file = path.join(root, USER_TERMINAL_FILE);
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(saved) + '\n', { mode: 0o600, flag: 'wx' });
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}
