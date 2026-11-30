/*
 * Which conversation a saved Claude Code task resumes when it relaunches, and
 * the record Cowork keeps of each task's session id.
 *
 * Claude Code keeps a session in `<config folder>/projects/<folder>/<session
 * id>.jsonl`, where `<folder>` is the working directory's real path with every
 * character outside A-Z, a-z and 0-9 replaced by "-". A name over 200
 * characters is cut to 200 and followed by "-" and a hash of the full path,
 * which Cowork doesn't compute, so it matches such a folder by its first 200
 * characters. A resume by path keeps the session id, and Claude Code writes the
 * new turns into the same file, wherever it sits. Cowork reads only the names
 * and modification times of these files, never their content.
 */
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { TaskFolderRefused } from './coding-workspace';

const FOLDER_NAME_LIMIT = 200;
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TRANSCRIPT_SUFFIX = '.jsonl';
const PROJECT_ID = /^[A-Za-z0-9_-]{1,128}$/;

/* Where a transcript sits: an earlier build's folder in the project, the
   MindsHub-backed mode's folder, or the user's own config folder. */
export type ConfigFolderKind = 'legacy' | 'mindshub' | 'own';

export interface ConfigFolders {
  /* `<project>/.claude-mindshub/config`, checked for links, or null. */
  readonly legacy: string | null;
  /* The MindsHub-backed mode's config folder for this project, or null. */
  readonly mindshub: string | null;
  readonly own: string;
}

export type RelaunchPlan =
  | { readonly kind: 'resume'; readonly sessionId: string; readonly transcript: string; readonly savedIn: ConfigFolderKind }
  | { readonly kind: 'new'; readonly sessionId: string; readonly reason: 'no-transcript' | 'project-folder' };

export interface RelaunchInput {
  /* The real path Claude Code runs in: the task's worktree, or the project folder. */
  readonly cwd: string;
  readonly inWorktree: boolean;
  readonly folders: ConfigFolders;
  /* The session id Cowork recorded at an earlier relaunch, or null. */
  readonly recordedSessionId: string | null;
}

interface Transcript {
  readonly path: string;
  readonly sessionId: string;
  readonly modifiedMs: number;
  readonly savedIn: ConfigFolderKind;
}

export function transcriptFolderName(realCwd: string): string {
  return realCwd.replace(/[^A-Za-z0-9]/g, '-');
}

function readDirIfPresent(dir: string): string[] {
  try {
    return fs.readdirSync(dir);
  } catch (err: any) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return [];
    throw err;
  }
}

function lstatIfPresent(target: string): fs.Stats | null {
  try {
    return fs.lstatSync(target);
  } catch (err: any) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return null;
    throw err;
  }
}

/* A link is refused only in the legacy folder, which sits in the repository.
   The user's own config folder may be a link on purpose, as dotfiles often are. */
function refuseLink(target: string, stat: fs.Stats | null, kind: ConfigFolderKind): void {
  if (kind === 'legacy' && stat?.isSymbolicLink()) {
    throw new TaskFolderRefused(`Cowork won't read ${target}, because it is a link.`);
  }
}

/* The folders under `<configDir>/projects` that hold transcripts for `realCwd`. */
function transcriptFolders(configDir: string, realCwd: string, kind: ConfigFolderKind): string[] {
  const projects = path.join(configDir, 'projects');
  const projectsStat = lstatIfPresent(projects);
  refuseLink(projects, projectsStat, kind);
  if (!projectsStat) return [];

  const name = transcriptFolderName(realCwd);
  const names = name.length <= FOLDER_NAME_LIMIT
    ? [name]
    : readDirIfPresent(projects).filter((entry) => entry.startsWith(`${name.slice(0, FOLDER_NAME_LIMIT)}-`));
  const folders: string[] = [];
  for (const entry of names) {
    const folder = path.join(projects, entry);
    const stat = lstatIfPresent(folder);
    refuseLink(folder, stat, kind);
    if (stat) folders.push(folder);
  }
  return folders;
}

function transcriptAt(file: string, kind: ConfigFolderKind): Transcript | null {
  const stat = lstatIfPresent(file);
  refuseLink(file, stat, kind);
  if (!stat?.isFile()) return null;
  return { path: file, sessionId: path.basename(file, TRANSCRIPT_SUFFIX), modifiedMs: stat.mtimeMs, savedIn: kind };
}

function newest(transcripts: readonly (Transcript | null)[]): Transcript | null {
  let best: Transcript | null = null;
  for (const transcript of transcripts) {
    if (transcript && (!best || transcript.modifiedMs > best.modifiedMs)) best = transcript;
  }
  return best;
}

/* The newest transcript of `sessionId` across the three config folders. */
function findSession(folders: ConfigFolders, realCwd: string, sessionId: string): Transcript | null {
  const kinds: [ConfigFolderKind, string | null][] = [['legacy', folders.legacy], ['mindshub', folders.mindshub], ['own', folders.own]];
  const found: (Transcript | null)[] = [];
  for (const [kind, dir] of kinds) {
    if (!dir) continue;
    for (const folder of transcriptFolders(dir, realCwd, kind)) {
      found.push(transcriptAt(path.join(folder, `${sessionId}${TRANSCRIPT_SUFFIX}`), kind));
    }
  }
  return newest(found);
}

/* The newest transcript in the task's own folder of the legacy config. Two
   folders matching one long name could belong to two tasks, so neither is
   taken. */
function newestLegacyTranscript(legacy: string, realCwd: string): Transcript | null {
  const folders = transcriptFolders(legacy, realCwd, 'legacy');
  if (folders.length !== 1) return null;
  const transcripts = readDirIfPresent(folders[0])
    .filter((entry) => entry.endsWith(TRANSCRIPT_SUFFIX) && SESSION_ID.test(path.basename(entry, TRANSCRIPT_SUFFIX)))
    .map((entry) => transcriptAt(path.join(folders[0], entry), 'legacy'));
  return newest(transcripts);
}

/* A task whose session Cowork recorded resumes that session wherever its
   transcript changed last. Its first relaunch takes the newest transcript in
   its own folder of the legacy config. Otherwise it starts a new session under
   an id Cowork picks, so the next relaunch can find it. */
export function planRelaunch(input: RelaunchInput, newSessionId: () => string = randomUUID): RelaunchPlan {
  const { cwd, inWorktree, folders, recordedSessionId } = input;
  const found = recordedSessionId
    ? findSession(folders, cwd, recordedSessionId)
    : inWorktree && folders.legacy
      ? newestLegacyTranscript(folders.legacy, cwd)
      : null;
  if (found) return { kind: 'resume', sessionId: found.sessionId, transcript: found.path, savedIn: found.savedIn };
  return { kind: 'new', sessionId: newSessionId(), reason: inWorktree || recordedSessionId ? 'no-transcript' : 'project-folder' };
}

function isInside(child: string, parent: string): boolean {
  const relative = path.relative(parent, child);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function realIfPresent(target: string): string {
  try {
    return fs.realpathSync(target);
  } catch {
    return path.resolve(target);
  }
}

/* The name of `name` in `env`, in whatever case Windows stored it. */
export function envKey(env: NodeJS.ProcessEnv, name: string): string | undefined {
  if (process.platform !== 'win32') return name in env ? name : undefined;
  return Object.keys(env).find((key) => key.toUpperCase() === name);
}

/* The user's own config folder, and whether Cowork must leave the user's
   CLAUDE_CONFIG_DIR out of the launch: one inside the project would point
   Claude Code at a config the repository controls, such as the legacy one that
   already marks every saved task's folder as trusted. */
export function ownClaudeConfig(env: NodeJS.ProcessEnv, realProject: string): { readonly dir: string; readonly dropEnv: boolean } {
  const key = envKey(env, 'CLAUDE_CONFIG_DIR');
  const value = key ? env[key] : undefined;
  const home = path.join(os.homedir(), '.claude');
  if (!value) return { dir: home, dropEnv: false };
  if (!path.isAbsolute(value) || isInside(realIfPresent(value), realProject)) return { dir: home, dropEnv: true };
  return { dir: value, dropEnv: false };
}

/* The MindsHub-backed mode's config folder for a project, outside the repository. */
export function mindshubConfigDir(coworkHome: string, projectId: string | null | undefined): string | null {
  if (!projectId || !PROJECT_ID.test(projectId)) return null;
  return path.join(coworkHome, 'claude-mindshub', projectId);
}

/* The record maps each task id to the session id Cowork last launched it
   with. A missing file is an empty record. Anything else that can't be read
   raises, so a relaunch never rewrites a record it couldn't read. */
export function readSessionIds(file: string): Record<string, string> {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err: any) {
    if (err?.code === 'ENOENT') return {};
    throw err;
  }
  const parsed: unknown = JSON.parse(text);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${file} isn't a record of Claude Code sessions.`);
  }
  const record: Record<string, string> = {};
  for (const [taskId, sessionId] of Object.entries(parsed)) {
    if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) {
      throw new Error(`${file} holds "${String(sessionId)}" for task ${taskId}, which isn't a session id.`);
    }
    record[taskId] = sessionId;
  }
  return record;
}

/* The rename replaces the file whole, so a reader never sees half a record. */
function writeSessionIds(file: string, record: Record<string, string>): void {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/* Each change reads, edits and writes in one synchronous run, so two
   relaunches in this process can't interleave. */
export function recordSessionId(file: string, taskId: string, sessionId: string): void {
  const record = readSessionIds(file);
  if (record[taskId] === sessionId) return;
  record[taskId] = sessionId;
  writeSessionIds(file, record);
}

export function forgetSessionId(file: string, taskId: string): void {
  const record = readSessionIds(file);
  if (!(taskId in record)) return;
  delete record[taskId];
  writeSessionIds(file, record);
}
