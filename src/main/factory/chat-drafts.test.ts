import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { diagnostic } from '../../shared/diagnostics';
import { CHAT_DRAFT_MAX_CHARS } from '../../shared/factory-chat-drafts';
import { CHAT_DRAFTS_DIR, ChatDraftStore, dropAccountChatDrafts, keptDraftText } from './chat-drafts';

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

  it('throws on a read it can’t make, and leaves the file as it was', () => {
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
