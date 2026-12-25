import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { diagnostic } from '../../shared/diagnostics';
import { CHAT_DRAFT_MAX_CHARS } from '../../shared/factory-chat-drafts';
import { CHAT_DRAFTS_DIR, ChatDraftStore, dropAccountChatDrafts, dropStoreChatDrafts, keptDraftText } from './chat-drafts';

vi.mock('../../shared/diagnostics', () => ({ diagnostic: vi.fn() }));

const SESSION = '3b2f6a9e-1c44-4d5e-9e8a-6f0b2a1c7d55';
const OTHER = '7c1d2e3f-4a5b-4c6d-8e7f-901a2b3c4d5e';

let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-drafts-'));
  vi.mocked(diagnostic).mockClear();
});
afterEach(() => {
  fs.chmodSync(root, 0o700);
  fs.rmSync(root, { recursive: true, force: true });
});

const fileOf = (store: string, sessionId: string) => path.join(store, CHAT_DRAFTS_DIR, sessionId + '.json');

describe("desktop main's unsent Chat text", () => {
  it('keeps a session’s text across a new store, in a 0600 file written whole', () => {
    new ChatDraftStore(() => root).write(SESSION, 'Run the billing tests again.');
    const again = new ChatDraftStore(() => root);
    expect(again.read(SESSION)).toBe('Run the billing tests again.');
    expect(again.read(OTHER)).toBe('');
    expect(fs.statSync(fileOf(root, SESSION)).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(path.join(root, CHAT_DRAFTS_DIR))).toEqual([SESSION + '.json']);
  });

  /* A crash between a write and its rename leaves the temp file, which holds
     the user's words. */
  it('drops the temp files a stopped write left with the session’s text, and leaves other sessions’ files', () => {
    const store = new ChatDraftStore(() => root);
    store.write(SESSION, 'kept');
    store.write(OTHER, 'theirs');
    const folder = path.join(root, CHAT_DRAFTS_DIR);
    const leftover = SESSION + '.json.0b6c1f2e-3d4a-4b5c-8d6e-7f8a9b0c1d2e.tmp';
    const theirs = OTHER + '.json.1c7d2e3f-4a5b-4c6d-9e7f-8a9b0c1d2e3f.tmp';
    fs.writeFileSync(path.join(folder, leftover), '{"version":1,"text":"half written"}');
    fs.writeFileSync(path.join(folder, theirs), '{"version":1,"text":"theirs"}');
    fs.writeFileSync(path.join(folder, 'notes.txt'), 'not a draft');
    store.drop(SESSION);
    expect(fs.readdirSync(folder).sort()).toEqual([OTHER + '.json', theirs, 'notes.txt'].sort());
    fs.writeFileSync(path.join(folder, leftover), '{"version":1,"text":"half written"}');
    store.write(SESSION, '');
    expect(fs.existsSync(path.join(folder, leftover))).toBe(false);
    expect(() => store.drop('../' + SESSION)).toThrow('not a session id');
    fs.rmSync(folder, { recursive: true });
    store.drop(SESSION);
  });

  it('drops the text and temp files of the sessions it names in one store, and nothing else', () => {
    const third = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
    const store = new ChatDraftStore(() => root);
    store.write(SESSION, 'done agent');
    store.write(OTHER, 'running agent');
    const folder = path.join(root, CHAT_DRAFTS_DIR);
    const leftover = SESSION + '.json.0b6c1f2e-3d4a-4b5c-8d6e-7f8a9b0c1d2e.tmp';
    fs.writeFileSync(path.join(folder, leftover), '{"version":1,"text":"half written"}');
    dropStoreChatDrafts(root, new Set([SESSION, third]));
    expect(fs.readdirSync(folder)).toEqual([OTHER + '.json']);
    expect(store.read(OTHER)).toBe('running agent');
    dropStoreChatDrafts(path.join(root, 'no-store'), new Set([OTHER]));
  });

  it('drops the text on an empty write and on drop, and leaves other sessions’ text', () => {
    const store = new ChatDraftStore(() => root);
    store.write(SESSION, 'one');
    store.write(OTHER, 'two');
    store.write(SESSION, '');
    expect(fs.existsSync(fileOf(root, SESSION))).toBe(false);
    store.write(SESSION, 'three');
    store.drop(SESSION);
    expect(store.read(SESSION)).toBe('');
    expect(store.read(OTHER)).toBe('two');
    store.drop(SESSION);
  });

  it('keeps the first CHAT_DRAFT_MAX_CHARS code points, never half an emoji', () => {
    const store = new ChatDraftStore(() => root);
    const long = 'a'.repeat(CHAT_DRAFT_MAX_CHARS - 1) + '😀😀';
    store.write(SESSION, long);
    const kept = store.read(SESSION);
    expect(Array.from(kept)).toHaveLength(CHAT_DRAFT_MAX_CHARS);
    expect(kept.endsWith('a😀')).toBe(true);
    expect(keptDraftText('short 😀')).toBe('short 😀');
  });

  /* A paste of emoji alone needs two UTF-16 units per code point, the most
     any code point takes, and a cut at twice the cap splits the last pair. */
  it('keeps the same first CHAT_DRAFT_MAX_CHARS code points of a paste many times the cap', () => {
    const emoji = '😀'.repeat(CHAT_DRAFT_MAX_CHARS * 3);
    expect(keptDraftText(emoji)).toBe('😀'.repeat(CHAT_DRAFT_MAX_CHARS));
    const mixed = 'a' + '😀'.repeat(CHAT_DRAFT_MAX_CHARS) + 'tail';
    expect(keptDraftText(mixed)).toBe('a' + '😀'.repeat(CHAT_DRAFT_MAX_CHARS - 1));
    expect(keptDraftText('b'.repeat(CHAT_DRAFT_MAX_CHARS * 5))).toBe('b'.repeat(CHAT_DRAFT_MAX_CHARS));
  });

  it('reads a file that isn’t its JSON as no text, with a diagnostic, and the next write replaces it', () => {
    const store = new ChatDraftStore(() => root);
    store.write(SESSION, 'kept');
    for (const body of ['not json', '[]', '{"version":2,"text":"x"}', '{"version":1,"text":7}']) {
      fs.writeFileSync(fileOf(root, SESSION), body);
      expect(store.read(SESSION)).toBe('');
    }
    expect(diagnostic).toHaveBeenCalledWith('main.factory.chat_drafts', 'WARNING', 'chat_draft_file_unreadable');
    store.write(SESSION, 'fresh');
    expect(store.read(SESSION)).toBe('fresh');
  });

  /* Root reads a mode-000 file anyway. */
  it.skipIf(process.getuid?.() === 0)('throws on a read it can’t make, and leaves the file as it was', () => {
    const store = new ChatDraftStore(() => root);
    store.write(SESSION, 'the words main kept');
    const file = fileOf(root, SESSION);
    const before = fs.readFileSync(file, 'utf8');
    fs.chmodSync(file, 0o000);
    try {
      expect(() => store.read(SESSION)).toThrow();
    } finally {
      fs.chmodSync(file, 0o600);
    }
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
    fs.rmSync(file);
    fs.mkdirSync(file);
    expect(() => store.read(SESSION)).toThrow();
  });

  it('refuses a session id that isn’t one, and every call while signed out', () => {
    const store = new ChatDraftStore(() => root);
    for (const id of ['../escape', 'notes', SESSION.toUpperCase(), '']) {
      expect(() => store.write(id, 'x')).toThrow('not a session id');
      expect(() => store.read(id)).toThrow('not a session id');
    }
    const signedOut = new ChatDraftStore(() => null);
    expect(() => signedOut.read(SESSION)).toThrow('no signed-in store');
    expect(() => signedOut.write(SESSION, 'x')).toThrow('no signed-in store');
    expect(fs.readdirSync(root)).toEqual([]);
  });

  it("drops every session's text in each of the account's stores at Delete all, and nothing else", () => {
    const org = path.join(root, 'orgs', 'org-1');
    fs.mkdirSync(org, { recursive: true });
    new ChatDraftStore(() => root).write(SESSION, 'personal');
    new ChatDraftStore(() => org).write(OTHER, 'org');
    fs.writeFileSync(path.join(org, 'cowork.db'), 'records');
    dropAccountChatDrafts(root);
    expect(fs.existsSync(path.join(root, CHAT_DRAFTS_DIR))).toBe(false);
    expect(fs.existsSync(path.join(org, CHAT_DRAFTS_DIR))).toBe(false);
    expect(fs.readFileSync(path.join(org, 'cowork.db'), 'utf8')).toBe('records');
    dropAccountChatDrafts(root);
  });
});
