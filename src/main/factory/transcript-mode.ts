/*
 * The permission mode a hosted agent's conversation was last in, read from
 * its Claude Code transcript. Claude Code appends
 * `{"type":"permission-mode","permissionMode":"<mode>","sessionId":"<id>"}`
 * to the conversation's `<config folder>/projects/<folder>/<id>.jsonl` when
 * the mode changes, Shift+Tab included, which fires no hook. A relaunch reads
 * it so the user's own ask-first mode comes back (resume-args.ts,
 * resumePermissionMode).
 *
 * The transcript's folder is named after the working folder, which a restore
 * can move, so every folder under `projects` is searched for the
 * conversation's file. Only its last TRANSCRIPT_TAIL_BYTES are read. A
 * missing file reads as no mode, and the last hook's value is the fallback.
 * Any other failure is logged and reads as unreadable, since the transcript
 * may hold a mode the hook never saw.
 */

import { constants as fsConstants, type Stats } from 'node:fs';
import { lstat, open, readdir } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { CODEX_CONVERSATION_ID_PATTERN, SESSION_ID_PATTERN } from '../../shared/factory-contract';
import { diagnostic } from '../../shared/diagnostics';

export const TRANSCRIPT_TAIL_BYTES = 4 * 1024 * 1024;

const PERMISSION_MODE_ENTRY = 'permission-mode';
/* A mode name as Claude Code writes one, such as acceptEdits. */
const MODE_NAME = /^[A-Za-z]{1,64}$/;

/* What the transcript says of the conversation's last mode. `none`: no
   transcript, or no permission-mode entry in its tail. `unreadable`: the read
   failed another way, so the last mode is unknown. */
export type TranscriptMode =
  | { readonly kind: 'mode'; readonly mode: string }
  | { readonly kind: 'none' }
  | { readonly kind: 'unreadable' };

export interface TranscriptModeQuery {
  /* The conversation's id (HostedTab.harness_session_id). */
  readonly harnessSessionId: string;
  /* The tab environment's CLAUDE_CONFIG_DIR, else `$HOME/.claude`
     (claudeConfigLocations in permission-keys.ts). */
  readonly configDir: string;
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';
}

async function lstatIfPresent(path: string): Promise<Stats | null> {
  try {
    return await lstat(path);
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

/* The conversation's transcript under any folder of `projects`, the most
   recently changed one when more than one folder holds it. */
async function transcriptPath(configDir: string, harnessSessionId: string, checkAbsence = false): Promise<string | null> {
  const projects = join(configDir, 'projects');
  const folders = await readdir(projects, { withFileTypes: true });
  if (checkAbsence && folders.some(entry => entry.isSymbolicLink())) throw new Error('A project folder is linked');
  const file = `${harnessSessionId}.jsonl`;
  const found = await Promise.all(folders.filter((entry) => entry.isDirectory()).map(async (entry) => {
    const path = join(projects, entry.name, file);
    const stat = await lstatIfPresent(path);
    if (checkAbsence && stat && !stat.isFile()) throw new Error('The conversation entry is not a file');
    return stat?.isFile() ? { path, modifiedMs: stat.mtimeMs } : null;
  }));
  let newest: { readonly path: string; readonly modifiedMs: number } | null = null;
  for (const transcript of found) {
    if (transcript && (!newest || transcript.modifiedMs > newest.modifiedMs)) newest = transcript;
  }
  return newest?.path ?? null;
}

/* Missing is positive evidence for offering a new conversation. An unreadable
   path or an existing conversation without a permission-mode entry is not. */
export async function missingClaudeTranscript(target: { claude_config_dir?: string | null; harness_session_id?: string | null }): Promise<boolean> {
  // Before desktop recorded the profile, a miss in today's profile could retire a valid conversation.
  return !!target.claude_config_dir && !!target.harness_session_id && missingResumeTranscript({
    configDir: target.claude_config_dir, harnessSessionId: target.harness_session_id,
  });
}

/* Whether `folder`, or a folder below it at most `depth` levels down, holds
   `named`. Throws on a link or on a named entry that isn't a file, since
   neither can show that the file is absent, and on any failed read. */
async function holdsFile(folder: string, named: (name: string) => boolean, depth: number): Promise<boolean> {
  const entries = await readdir(folder, { withFileTypes: true });
  if (entries.some(entry => entry.isSymbolicLink())) throw new Error('A rollout folder holds a link');
  const match = entries.find(entry => named(entry.name));
  if (match) {
    if (!match.isFile()) throw new Error('The rollout entry is not a file');
    return true;
  }
  if (depth === 0) return false;
  const below = await Promise.all(entries.filter(entry => entry.isDirectory())
    .map(entry => holdsFile(join(folder, entry.name), named, depth - 1)));
  return below.includes(true);
}

/* Whether a Codex tab's conversation has no rollout under its Codex home.
   Codex writes `rollout-<time>-<id>.jsonl` under `sessions/<YYYY>/<MM>/<DD>/`
   and moves an archived one under `archived_sessions`, and either counts as
   present. As for Claude Code, missing is positive evidence: it answers true
   only when every folder read cleanly and none holds the file. A home that
   isn't absolute, an id out of shape, a missing `sessions` folder, a link
   or any failed read answers false. */
export async function missingCodexRollout(target: { codex_home?: string | null; harness_session_id?: string | null }): Promise<boolean> {
  const { codex_home: home, harness_session_id: id } = target;
  if (!home || !isAbsolute(home) || !id || !CODEX_CONVERSATION_ID_PATTERN.test(id)) return false;
  const named = (name: string) => name.startsWith('rollout-') && name.endsWith(`-${id}.jsonl`);
  try {
    if (!(await lstat(home)).isDirectory()) return false;
    const sessions = await lstat(join(home, 'sessions'));
    if (!sessions.isDirectory() || await holdsFile(join(home, 'sessions'), named, 3)) return false;
    const archived = await lstatIfPresent(join(home, 'archived_sessions'));
    return !archived || (archived.isDirectory() && !await holdsFile(join(home, 'archived_sessions'), named, 3));
  } catch {
    return false;
  }
}

export async function missingResumeTranscript(query: TranscriptModeQuery): Promise<boolean> {
  if (!SESSION_ID_PATTERN.test(query.harnessSessionId) || !isAbsolute(query.configDir)) return false;
  try {
    return await transcriptPath(query.configDir, query.harnessSessionId, true) === null;
  } catch {
    /* A missing projects directory, an unreadable store or a moved config
       folder also fails here. None establishes that this transcript was deleted. */
    return false;
  }
}

/* The file's last TRANSCRIPT_TAIL_BYTES as whole lines. The open never
   follows a link and never waits on a pipe planted in the file's place. */
async function tailLines(path: string): Promise<string[]> {
  const handle = await open(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) return [];
    const start = Math.max(0, stat.size - TRANSCRIPT_TAIL_BYTES);
    const buffer = Buffer.alloc(stat.size - start);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
    const lines = buffer.subarray(0, bytesRead).toString('utf8').split('\n');
    /* A read that starts inside the file starts inside a line. */
    return start > 0 ? lines.slice(1) : lines;
  } finally {
    await handle.close();
  }
}

/* The newest permission-mode entry of this conversation in the lines, or null. */
function newestMode(lines: readonly string[], harnessSessionId: string): string | null {
  for (let at = lines.length - 1; at >= 0; at--) {
    const line = lines[at];
    if (!line.includes(PERMISSION_MODE_ENTRY)) continue;
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      /* The last line can be half written. */
      continue;
    }
    if (typeof entry !== 'object' || entry === null) continue;
    const { type, permissionMode, sessionId } = entry as Record<string, unknown>;
    if (type !== PERMISSION_MODE_ENTRY || sessionId !== harnessSessionId) continue;
    if (typeof permissionMode === 'string' && MODE_NAME.test(permissionMode)) return permissionMode;
  }
  return null;
}

/* The mode the conversation's transcript last recorded. A query that names
   no conversation file reads as unreadable, since no file was looked at. */
export async function lastPermissionMode(query: TranscriptModeQuery): Promise<TranscriptMode> {
  if (!SESSION_ID_PATTERN.test(query.harnessSessionId) || !isAbsolute(query.configDir)) return { kind: 'unreadable' };
  try {
    const path = await transcriptPath(query.configDir, query.harnessSessionId);
    const mode = path ? newestMode(await tailLines(path), query.harnessSessionId) : null;
    return mode === null ? { kind: 'none' } : { kind: 'mode', mode };
  } catch (error) {
    if (isMissing(error)) return { kind: 'none' };
    diagnostic('main.factory.transcript', 'WARNING', 'factory_transcript_mode_unreadable', error);
    return { kind: 'unreadable' };
  }
}
