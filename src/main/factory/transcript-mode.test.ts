import { chmod, mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const diagnostic = vi.hoisted(() => vi.fn());
vi.mock('../../shared/diagnostics', () => ({ diagnostic }));

import { TRANSCRIPT_TAIL_BYTES, lastPermissionMode, missingClaudeTranscript, missingCodexRollout, missingResumeTranscript } from './transcript-mode';

const ID = '3b2f6a9e-1c44-4d5e-9e8a-6f0b2a1c7d55';
const OTHER = '0b6c9d1e-2f3a-4b5c-8d6e-7f8091a2b3c4';

const NONE = { kind: 'none' };
const UNREADABLE = { kind: 'unreadable' };
const found = (name: string) => ({ kind: 'mode', mode: name });

function mode(permissionMode: string, sessionId = ID): string {
  return JSON.stringify({ type: 'permission-mode', permissionMode, sessionId });
}

function turn(text: string): string {
  return JSON.stringify({ type: 'user', sessionId: ID, message: { role: 'user', content: text } });
}

describe('lastPermissionMode', () => {
  let configDir: string;

  beforeEach(async () => {
    configDir = await mkdtemp(join(tmpdir(), 'transcript-mode-'));
    diagnostic.mockClear();
  });

  afterEach(async () => {
    await chmod(configDir, 0o700).catch(() => undefined);
    await rm(configDir, { recursive: true, force: true });
  });

  async function transcript(folder: string, lines: readonly string[], id = ID): Promise<string> {
    const dir = join(configDir, 'projects', folder);
    await mkdir(dir, { recursive: true });
    const path = join(dir, `${id}.jsonl`);
    await writeFile(path, lines.join('\n') + '\n');
    return path;
  }

  const read = (harnessSessionId = ID) => lastPermissionMode({ harnessSessionId, configDir });

  it("reads the conversation's newest permission-mode entry from any project folder", async () => {
    await transcript('-Users-me-wt-wi-12', [mode('acceptEdits'), turn('hi'), mode('default'), turn('go on')]);
    expect(await read()).toEqual(found('default'));
  });

  it("skips another conversation's entry, a half-written last line and lines that are not entries", async () => {
    await transcript('-w', [mode('plan'), mode('bypassPermissions', OTHER), 'not json "permission-mode"', '{"type":"permission-mode","permissi']);
    expect(await read()).toEqual(found('plan'));
  });

  it('reads no mode when the transcript has no entry, or there is no transcript or no projects folder', async () => {
    expect(await read()).toEqual(NONE);
    await mkdir(join(configDir, 'projects', '-w'), { recursive: true });
    expect(await read()).toEqual(NONE);
    await transcript('-w', [turn('hi')]);
    expect(await read()).toEqual(NONE);
    expect(diagnostic).not.toHaveBeenCalled();
  });

  it('checks the profile recorded by the launch and preserves conversations with an unknown profile', async () => {
    await transcript('-original', [turn('saved')]);
    const other = join(configDir, 'other-login');
    await mkdir(join(other, 'projects'), { recursive: true });
    expect(await missingClaudeTranscript({ claude_config_dir: configDir, harness_session_id: ID })).toBe(false);
    expect(await missingClaudeTranscript({ claude_config_dir: null, harness_session_id: ID })).toBe(false);
    expect(await missingClaudeTranscript({ claude_config_dir: other, harness_session_id: ID })).toBe(true);
  });

  it('offers replacement only for an absent transcript in a readable projects directory', async () => {
    const missing = () => missingResumeTranscript({ configDir, harnessSessionId: ID });
    expect(await missing()).toBe(false);
    await mkdir(join(configDir, 'projects', '-w'), { recursive: true });
    expect(await missing()).toBe(true);
    const path = await transcript('-w', [turn('no permission-mode entry')]);
    expect(await missing()).toBe(false);
    await rm(path);
    await symlink(join(configDir, 'unknown'), path);
    expect(await missing()).toBe(false);
  });

  it('reads the transcript that changed last when two folders hold the conversation', async () => {
    const old = await transcript('-w-old', [mode('default')]);
    await transcript('-w-new', [mode('acceptEdits')]);
    await utimes(old, new Date(Date.UTC(2026, 0, 1)), new Date(Date.UTC(2026, 0, 1)));
    expect(await read()).toEqual(found('acceptEdits'));
  });

  it('reads only the last 4 MiB, from the first whole line in it', async () => {
    const filler = turn('x'.repeat(1000));
    const fillerLines = Math.ceil(TRANSCRIPT_TAIL_BYTES / filler.length) + 1;
    await transcript('-w', [mode('default'), ...Array.from({ length: fillerLines }, () => filler)]);
    expect(await read()).toEqual(NONE);
    await transcript('-w', [mode('default'), ...Array.from({ length: fillerLines }, () => filler), mode('plan'), turn('hi')]);
    expect(await read()).toEqual(found('plan'));
  });

  it('drops the line the tail starts inside of', async () => {
    const entry = mode('default');
    /* The file is 5 bytes over the tail, so the read starts at this line's
       entry, past junk it never sees: read whole, the rest would parse. */
    const path = await transcript('-w', [`junk ${entry}`, 'y'.repeat(TRANSCRIPT_TAIL_BYTES - entry.length - 2)]);
    expect(await read()).toEqual(NONE);
    await writeFile(path, `${entry}\n${'y'.repeat(100)}\n`);
    expect(await read()).toEqual(found('default'));
  });

  it('never reads a path from an id that is not a session id, and reads that as unreadable', async () => {
    await transcript('-w', [mode('default')], 'escape');
    for (const id of ['escape', '../-w/escape', ID.toUpperCase(), `${ID}/x`]) expect(await read(id)).toEqual(UNREADABLE);
    expect(await lastPermissionMode({ harnessSessionId: ID, configDir: 'relative' })).toEqual(UNREADABLE);
  });

  it('never follows a link in place of the transcript', async () => {
    const real = join(configDir, 'elsewhere.jsonl');
    await writeFile(real, mode('default') + '\n');
    await mkdir(join(configDir, 'projects', '-w'), { recursive: true });
    await symlink(real, join(configDir, 'projects', '-w', `${ID}.jsonl`));
    expect(await read()).toEqual(NONE);
  });

  it.skipIf(process.getuid?.() === 0)('logs a transcript it cannot read and reads it as unreadable, not as no mode', async () => {
    const path = await transcript('-w', [mode('default')]);
    await chmod(path, 0o000);
    expect(await read()).toEqual(UNREADABLE);
    expect(diagnostic).toHaveBeenCalledExactlyOnceWith('main.factory.transcript', 'WARNING', 'factory_transcript_mode_unreadable', expect.any(Error));
  });
});

describe('missingCodexRollout', () => {
  /* A Codex conversation id, which may be any UUID version. */
  const CONVERSATION = '019b2f6a-9e1c-7d44-9e8a-6f0b2a1c7d55';
  const ROLLOUT = `rollout-2026-12-14T09-30-00-${CONVERSATION}.jsonl`;
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'codex-rollout-'));
    await mkdir(join(home, 'sessions', '2026', '12', '13'), { recursive: true });
  });

  afterEach(async () => {
    await chmod(join(home, 'sessions', '2026'), 0o700).catch(() => undefined);
    await rm(home, { recursive: true, force: true });
  });

  const missing = (harness_session_id: string | null = CONVERSATION, codex_home: string | null = home) => missingCodexRollout({ codex_home, harness_session_id });

  it("finds the conversation's rollout in its dated folder, and reads it as present", async () => {
    await mkdir(join(home, 'sessions', '2026', '12', '14'), { recursive: true });
    await writeFile(join(home, 'sessions', '2026', '12', '14', ROLLOUT), '{}\n');
    expect(await missing()).toBe(false);
  });

  it("answers missing only when every dated folder read cleanly and none holds the conversation's rollout", async () => {
    await writeFile(join(home, 'sessions', '2026', '12', '13', `rollout-2026-12-13T08-00-00-${ID}.jsonl`), '{}\n');
    expect(await missing()).toBe(true);
  });

  it('treats a rollout renamed in place as missing', async () => {
    await writeFile(join(home, 'sessions', '2026', '12', '13', `${ROLLOUT}.bak`), '{}\n');
    expect(await missing()).toBe(true);
  });

  it('treats a linked home as unknown', async () => {
    const linked = join(home, 'linked');
    await symlink(home, linked);
    expect(await missing(CONVERSATION, linked)).toBe(false);
  });

  it('reads an archived rollout as present', async () => {
    await mkdir(join(home, 'archived_sessions'), { recursive: true });
    await writeFile(join(home, 'archived_sessions', ROLLOUT), '{}\n');
    expect(await missing()).toBe(false);
  });

  it.skipIf(process.getuid?.() === 0)('reads an unreadable folder as no evidence', async () => {
    await chmod(join(home, 'sessions', '2026'), 0o000);
    expect(await missing()).toBe(false);
  });

  it('follows no link, and reads one as no evidence', async () => {
    const elsewhere = join(home, 'elsewhere');
    await mkdir(elsewhere);
    await writeFile(join(elsewhere, ROLLOUT), '{}\n');
    await symlink(elsewhere, join(home, 'sessions', '2026', '12', '14'));
    expect(await missing()).toBe(false);
  });

  it('reads no folder for a home that is not absolute, an id out of shape, or a home with no sessions folder', async () => {
    expect(await missing(CONVERSATION, 'relative')).toBe(false);
    expect(await missing(CONVERSATION, null)).toBe(false);
    for (const id of [null, '../x', CONVERSATION.toUpperCase()]) expect(await missing(id)).toBe(false);
    await rm(join(home, 'sessions'), { recursive: true });
    expect(await missing()).toBe(false);
  });
});
