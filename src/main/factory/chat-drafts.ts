/*
 * The unsent text of each hosted agent's Chat composer, kept in the store's
 * factory-chat-drafts folder, one file per session, so it outlives a window
 * reload and a quit and relaunch. Desktop main is the one writer: a write
 * replaces the session's file atomically, and an empty text removes it. A
 * missing file reads as no text; a file that isn't the expected JSON reads
 * the same, with a diagnostic, and the next write replaces it. Any other
 * read error throws, and the window, which reads a session's text before it
 * writes any, then writes nothing over the file.
 *
 * The text goes when the agent ends for good, at its records delete, at
 * Delete all, which takes every session's text in every store of the
 * account, running agents' included, and when its row is Done as the store
 * opens. A drop also takes the temp files a write left when it stopped
 * between its write and its rename.
 */

import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { diagnostic } from '../../shared/diagnostics';
import { CHAT_DRAFT_MAX_CHARS } from '../../shared/factory-chat-drafts';
import { SESSION_ID_PATTERN } from '../../shared/factory-contract';
import { accountStores } from '../pending-credential-clear';

export const CHAT_DRAFTS_DIR = 'factory-chat-drafts';
const CHAT_DRAFT_FILE_VERSION = 1;
const LOGGER = 'main.factory.chat_drafts';

/* Throws unless `sessionId` is a uuid4, so it is one plain path segment. */
function checkSessionId(sessionId: string): void {
  if (!SESSION_ID_PATTERN.test(sessionId)) throw new Error('not a session id');
}

/* The file a session's text lives in. */
function draftFile(storeRoot: string, sessionId: string): string {
  checkSessionId(sessionId);
  return path.join(storeRoot, CHAT_DRAFTS_DIR, sessionId + '.json');
}

/* `text` cut to CHAT_DRAFT_MAX_CHARS code points, so the cut never splits an
   emoji. Those code points lie within the first CHAT_DRAFT_MAX_CHARS * 2
   UTF-16 units, so only that much of a very large paste is split into code
   points. */
export function keptDraftText(text: string): string {
  if (text.length <= CHAT_DRAFT_MAX_CHARS) return text;
  return Array.from(text.slice(0, CHAT_DRAFT_MAX_CHARS * 2)).slice(0, CHAT_DRAFT_MAX_CHARS).join('');
}

/* The session a file in the drafts folder belongs to: its text,
   `<id>.json`, or a write's temp file, `<id>.json.<uuid>.tmp`. null for any
   other name. */
function draftFileSession(name: string): string | null {
  const match = /^(.+)\.json(?:\.[0-9a-f-]+\.tmp)?$/.exec(name);
  return match && SESSION_ID_PATTERN.test(match[1]) ? match[1] : null;
}

/* Removes each file in the store's drafts folder whose session `drops`
   names. A missing folder holds none; any other read error throws. */
function dropSessionFiles(storeRoot: string, drops: (sessionId: string) => boolean): void {
  const folder = path.join(storeRoot, CHAT_DRAFTS_DIR);
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return;
    throw error;
  }
  for (const name of names) {
    const sessionId = draftFileSession(name);
    if (sessionId !== null && drops(sessionId)) rmSync(path.join(folder, name), { force: true });
  }
}

function parseDraftFile(raw: string): string | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    const { version, text } = parsed as Record<string, unknown>;
    return version === CHAT_DRAFT_FILE_VERSION && typeof text === 'string' ? text : null;
  } catch {
    return null;
  }
}

/* One store's unsent Chat text, for the store `storeRoot` names at each
   call: the signed-in store (factoryEditScope().storeRoot), or null while
   signed out, when a read or write throws. */
export class ChatDraftStore {
  constructor(private readonly storeRoot: () => string | null) {}

  private root(): string {
    const root = this.storeRoot();
    if (root === null) throw new Error('no signed-in store');
    return root;
  }

  /* The session's text, or '' when it has none. Throws when the file is
     there but can't be read. */
  read(sessionId: string): string {
    let raw: string;
    try {
      raw = readFileSync(draftFile(this.root(), sessionId), 'utf8');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return '';
      throw error;
    }
    const text = parseDraftFile(raw);
    if (text === null) {
      diagnostic(LOGGER, 'WARNING', 'chat_draft_file_unreadable');
      return '';
    }
    return text;
  }

  /* Keeps `text` as the session's text, cut to CHAT_DRAFT_MAX_CHARS; an
     empty text drops it. */
  write(sessionId: string, text: string): void {
    if (text === '') {
      this.drop(sessionId);
      return;
    }
    const file = draftFile(this.root(), sessionId);
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const temp = `${file}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temp, JSON.stringify({ version: CHAT_DRAFT_FILE_VERSION, text: keptDraftText(text) }) + '\n', { mode: 0o600, flag: 'wx' });
      renameSync(temp, file);
    } finally {
      rmSync(temp, { force: true });
    }
  }

  /* Removes the session's text, and the temp files of its writes. */
  drop(sessionId: string): void {
    const root = this.root();
    checkSessionId(sessionId);
    dropSessionFiles(root, (id) => id === sessionId);
  }
}

/* Removes the text, and the temp files of its writes, of each session in
   `sessionIds` from the store at `storeRoot`. */
export function dropStoreChatDrafts(storeRoot: string, sessionIds: ReadonlySet<string>): void {
  dropSessionFiles(storeRoot, (sessionId) => sessionIds.has(sessionId));
}

/* Removes every session's text in every store of the account, after Delete
   all. A store whose folder can't be removed keeps it, with a diagnostic,
   and the others still go. */
export function dropAccountChatDrafts(accountRoot: string): void {
  for (const store of accountStores(accountRoot)) {
    try {
      rmSync(path.join(store, CHAT_DRAFTS_DIR), { recursive: true, force: true });
    } catch (error) {
      diagnostic(LOGGER, 'WARNING', 'chat_drafts_drop_failed', error);
    }
  }
}
