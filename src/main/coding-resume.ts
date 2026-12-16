/*
 * Which conversation a saved Claude Code task resumes when it relaunches, and
 * the record Cowork keeps of each task's session ids.
 *
 * Claude Code keeps a session in `<config folder>/projects/<folder>/<session
 * id>.jsonl`. It names `<folder>` from the NFC form of the working directory's
 * real path, with every character outside A-Z, a-z and 0-9 replaced by "-". A
 * name over 200 characters is cut to 200 and followed by "-" and a hash of the
 * full path, which transcriptFolderName computes the same way. A resume by path
 * keeps the session id, and Claude Code writes the new turns into the same
 * file, wherever it sits. Cowork reads these files' names and modification
 * times. coding-transcript-repair.ts also reads the content of a transcript
 * saved through MindsHub that a relaunch resumes, to write a repaired copy
 * into Cowork's own folder when it holds a tool call id Anthropic's API
 * refuses or a repeated one.
 */
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { pathWithoutLinks, TaskFolderRefused } from './coding-workspace';
import { MAX_CONFIG_FILE_BYTES, parseClaudeConfig, readConfigFileContents } from './factory/permission-keys';
import { retryOnTransientLock } from './fs-retry';

const FOLDER_NAME_LIMIT = 200;
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TRANSCRIPT_SUFFIX = '.jsonl';
/* How many of a task's session ids the record keeps, newest first. */
const SESSIONS_KEPT = 5;

/* Where a transcript sits: an earlier build's folder in the project, the
   MindsHub-backed mode's folder, the user's own config folder, or Cowork's
   folder of repaired copies. */
export type ConfigFolderKind = 'legacy' | 'mindshub' | 'own' | 'repaired';

export interface ConfigFolders {
  /* `<project>/.claude-mindshub/config`, checked for links, or null. */
  readonly legacy: string | null;
  /* The MindsHub-backed mode's config folder, which every project shares, or null. */
  readonly mindshub: string | null;
  readonly own: string;
  /* Cowork's folder of repaired copies, laid out as a config folder: a copy
     sits at `projects/<folder>/<session id>.jsonl`. */
  readonly repaired: string;
}

export type RelaunchPlan =
  | { readonly kind: 'resume'; readonly sessionId: string; readonly transcript: string; readonly savedIn: ConfigFolderKind }
  | { readonly kind: 'new'; readonly sessionId: string; readonly reason: 'no-transcript' | 'project-folder' };

export interface RelaunchInput {
  /* The real path Claude Code runs in: the task's worktree, or the project folder. */
  readonly cwd: string;
  readonly inWorktree: boolean;
  readonly folders: ConfigFolders;
  /* The session ids Cowork recorded at earlier relaunches, newest first, or
     none before the first. */
  readonly recordedSessionIds: readonly string[];
}

interface Transcript {
  readonly path: string;
  readonly sessionId: string;
  readonly modifiedMs: number;
  readonly savedIn: ConfigFolderKind;
}

/* Claude Code's 32-bit string hash, which ends a cut folder name. */
function folderNameHash(text: string): number {
  let hash = 0;
  for (let i = 0; i < text.length; i++) hash = ((hash << 5) - hash + text.charCodeAt(i)) | 0;
  return hash;
}

/* The folder name Claude Code 2.1.322 gives `realCwd`'s transcripts: the NFC
   path with each character outside A-Z, a-z and 0-9 turned into "-", and a
   name over 200 characters cut to 200, then "-" and the base-36 hash of the
   same NFC path. macOS hands Cowork a folder picked in Finder in NFD form. */
export function transcriptFolderName(realCwd: string): string {
  const cwd = realCwd.normalize('NFC');
  const name = cwd.replace(/[^A-Za-z0-9]/g, '-');
  if (name.length <= FOLDER_NAME_LIMIT) return name;
  return `${name.slice(0, FOLDER_NAME_LIMIT)}-${Math.abs(folderNameHash(cwd)).toString(36)}`;
}

function readDirIfPresent(dir: string): string[] {
  try {
    return fs.readdirSync(dir);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return [];
    throw err;
  }
}

function lstatIfPresent(target: string): fs.Stats | null {
  try {
    return fs.lstatSync(target);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw err;
  }
}

/* A link is refused only in the legacy folder, which sits in the repository.
   The user's own config folder may be a link on purpose, as dotfiles often are. */
function refuseLink(target: string, stat: fs.Stats | null, kind: ConfigFolderKind): void {
  if (kind === 'legacy' && stat?.isSymbolicLink()) {
    throw new TaskFolderRefused('link', target, `Cowork won't read ${target}, because it is a link.`);
  }
}

/* `<configDir>/projects`, or null when it doesn't exist. */
function projectsFolder(configDir: string, kind: ConfigFolderKind): string | null {
  const projects = path.join(configDir, 'projects');
  const stat = lstatIfPresent(projects);
  refuseLink(projects, stat, kind);
  return stat ? projects : null;
}

/* The folder under `projects` that Claude Code names for `realCwd`, or null. */
function exactTranscriptFolder(projects: string, realCwd: string, kind: ConfigFolderKind): string | null {
  const folder = path.join(projects, transcriptFolderName(realCwd));
  const stat = lstatIfPresent(folder);
  refuseLink(folder, stat, kind);
  return stat ? folder : null;
}

/* The other folders under `projects` whose names start with the same 200
   characters as `realCwd`'s cut name. Another task's folder can be among
   them, so only a lookup by session id, which names one file, uses them: it
   still finds the session if a later Claude Code hashes the path another way. */
function sameStartFolders(projects: string, realCwd: string, kind: ConfigFolderKind): string[] {
  const name = transcriptFolderName(realCwd);
  if (name.length <= FOLDER_NAME_LIMIT) return [];
  const start = `${name.slice(0, FOLDER_NAME_LIMIT)}-`;
  const folders: string[] = [];
  for (const entry of readDirIfPresent(projects)) {
    if (entry === name || !entry.startsWith(start)) continue;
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

/* The newest transcript of `sessionId` in one config folder: in the task's
   own folder, or in the folders that share its long name's first 200
   characters when that folder lacks the session. */
function findSessionIn(dir: string | null, kind: ConfigFolderKind, realCwd: string, sessionId: string): Transcript | null {
  const projects = dir ? projectsFolder(dir, kind) : null;
  if (!projects) return null;
  const file = `${sessionId}${TRANSCRIPT_SUFFIX}`;
  const exact = exactTranscriptFolder(projects, realCwd, kind);
  const inExact = exact ? transcriptAt(path.join(exact, file), kind) : null;
  if (inExact) return inExact;
  return newest(sameStartFolders(projects, realCwd, kind).map((folder) => transcriptAt(path.join(folder, file), kind)));
}

/* The transcript of `sessionId` a relaunch resumes. A repaired copy comes
   first, since it holds the turns typed on the user's own sign-in since the
   copy was made, and its source may change later without them. Otherwise it
   is the newest of the session's transcripts in the other three folders. */
function findSession(folders: ConfigFolders, realCwd: string, sessionId: string): Transcript | null {
  return findSessionIn(folders.repaired, 'repaired', realCwd, sessionId)
    ?? newest([
      findSessionIn(folders.legacy, 'legacy', realCwd, sessionId),
      findSessionIn(folders.mindshub, 'mindshub', realCwd, sessionId),
      findSessionIn(folders.own, 'own', realCwd, sessionId),
    ]);
}

/* The newest transcript in the task's own folder of the legacy config. Only
   the exact folder counts, since another task's folder can share the first
   200 characters of a long name. */
function newestLegacyTranscript(legacy: string, realCwd: string): Transcript | null {
  const projects = projectsFolder(legacy, 'legacy');
  const folder = projects ? exactTranscriptFolder(projects, realCwd, 'legacy') : null;
  if (!folder) return null;
  const transcripts = readDirIfPresent(folder)
    .filter((entry) => entry.endsWith(TRANSCRIPT_SUFFIX) && SESSION_ID.test(path.basename(entry, TRANSCRIPT_SUFFIX)))
    .map((entry) => transcriptAt(path.join(folder, entry), 'legacy'));
  return newest(transcripts);
}

/* A task with recorded sessions resumes whichever of them changed last,
   wherever its transcript sits, so a session that a CLAUDE_CONFIG_DIR change
   hid for a while comes back. Its first relaunch takes the session of the
   newest transcript in its own folder of the legacy config. Either way, a
   session with a repaired copy resumes the copy. Otherwise the task starts a
   new session under an id Cowork picks, so the next relaunch can find it. */
export function planRelaunch(input: RelaunchInput, newSessionId: () => string = randomUUID): RelaunchPlan {
  const { cwd, inWorktree, folders, recordedSessionIds } = input;
  const recorded = recordedSessionIds.length > 0;
  const firstLegacy = !recorded && inWorktree && folders.legacy ? newestLegacyTranscript(folders.legacy, cwd) : null;
  const found = recorded
    ? newest(recordedSessionIds.map((sessionId) => findSession(folders, cwd, sessionId)))
    : firstLegacy && findSession(folders, cwd, firstLegacy.sessionId);
  if (found) return { kind: 'resume', sessionId: found.sessionId, transcript: found.path, savedIn: found.savedIn };
  return { kind: 'new', sessionId: newSessionId(), reason: inWorktree || recorded ? 'no-transcript' : 'project-folder' };
}

function isInside(child: string, parent: string): boolean {
  const relative = path.relative(parent, child);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

/* `target` with every link resolved and in the letter case the disk stores.
   A path that doesn't exist yet resolves through its nearest existing
   ancestor, so a linked ancestor such as /tmp still shows where it lands. */
function nativeRealPath(target: string): string {
  try {
    return fs.realpathSync.native(target);
  } catch {
    const parent = path.dirname(target);
    if (parent === target) return target;
    return path.join(nativeRealPath(parent), path.basename(target));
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
   already marks every saved task's folder as trusted. Both sides are compared
   as native real paths, so a link or a letter-case difference doesn't hide a
   value inside the project. */
export function ownClaudeConfig(env: NodeJS.ProcessEnv, realProject: string): { readonly dir: string; readonly dropEnv: boolean } {
  const key = envKey(env, 'CLAUDE_CONFIG_DIR');
  const value = key ? env[key] : undefined;
  const home = path.join(os.homedir(), '.claude');
  if (!value) return { dir: home, dropEnv: false };
  if (!path.isAbsolute(value) || isInside(nativeRealPath(value), nativeRealPath(realProject))) return { dir: home, dropEnv: true };
  return { dir: value, dropEnv: false };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/* The keys that pin how Claude Code signs in. Claude Code reads them from any
   settings file, the repository's included. */
const LOGIN_PINS = ['forceLoginMethod', 'forceLoginOrgUUID', 'forceLoginGatewayUrl'];
/* The variables a managed "env" block can set over the base URL and token a
   MindsHub launch gives Claude Code, and the switches that move Claude Code to
   another provider, which then ignores that base URL and token. The switches
   are the ones Claude Code 2.1.334 counts as a third-party provider. */
const PROVIDER_VARIABLES = new Set([
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_API_KEY',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  'CLAUDE_CODE_USE_ANTHROPIC_AWS',
  'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD',
  'CLAUDE_CODE_USE_MANTLE',
  'CLAUDE_CODE_USE_GATEWAY',
]);

function isSet(value: unknown): boolean {
  return value !== undefined && value !== null;
}

/* Any value but null counts as a pin, an array included: Claude Code takes
   forceLoginOrgUUID as one UUID or a list, and an empty list lets no
   organization sign in. */
function pinsLogin(settings: Record<string, unknown>): boolean {
  return LOGIN_PINS.some((key) => isSet(settings[key]));
}

/* Device policy also keeps a MindsHub launch off Cowork's proxy when it
   lists the providers Claude Code may use, or when its "env" block sets the
   provider's base URL or key over Cowork's or switches to another provider.
   Windows variable names ignore case. */
export function claudeSettingsBlockProxy(settings: unknown, platform = process.platform, proxyPort?: number | null): boolean {
  if (!isObject(settings)) return false;
  if (pinsLogin(settings) || isSet(settings.allowedProviders) || isSet(settings.apiKeyHelper)) return true;
  const env = settings.env;
  if (!isObject(env)) return false;
  return Object.entries(env).some(([name, value]) => {
    const key = platform === 'win32' ? name.toUpperCase() : name;
    if (key !== 'NO_PROXY' && key !== 'no_proxy') return PROVIDER_VARIABLES.has(key);
    if (typeof value !== 'string') return true;
    if (value.trim() === '*') return false;
    return !value.split(',').some((entry) => {
      const host = entry.trim();
      return host === '127.0.0.1' || (proxyPort && host === `127.0.0.1:${proxyPort}`);
    });
  });
}

/* A model id a repository's settings may hand to Claude Code's --model. It
   starts with a letter, so it can't read as a flag, and it holds no space,
   quote or control character. The characters it allows are those of the
   aliases ("opus[1m]"), Anthropic ids, Bedrock ids
   ("us.anthropic.claude-haiku-4-5-20251001-v1:0"), Vertex ids
   ("claude-haiku-4-5@20251001") and Bedrock profile ARNs
   ("arn:aws:bedrock:<region>:<account>:application-inference-profile/<id>"). */
export const PLAUSIBLE_MODEL_ID = /^[A-Za-z][A-Za-z0-9._:[\]@/-]*$/;

/* The folder that holds Claude Code 2.1.322's file-based managed settings,
   managed-settings.json and the managed-settings.d drop-ins, on `platform`.
   The public 2.1.322 build reads only this folder. Its hook for
   CLAUDE_CODE_MANAGED_SETTINGS_PATH is an empty stub, so the variable changes
   nothing there. Cowork ignores the variable too, so it reads the folder that
   Claude Code reads. */
export function managedSettingsDir(platform: NodeJS.Platform = process.platform): string {
  if (platform === 'darwin') return '/Library/Application Support/ClaudeCode';
  if (platform === 'win32') return 'C:\\Program Files\\ClaudeCode';
  return '/etc/claude-code';
}

/* One settings file Claude Code merges, and whether it comes from the
   repository, as the two files under `<cwd>/.claude` do. */
interface SettingsScope {
  readonly file: string;
  readonly fromRepository: boolean;
}

/* The two places in one settings file that name a model. */
interface ModelSettings {
  /* "model". */
  readonly model: string | null;
  /* "env"."ANTHROPIC_MODEL". */
  readonly envModel: string | null;
}

/* The managed settings files, highest first. Claude Code merges
   managed-settings.json first and then each drop-in over it in name order,
   leaving out hidden names and names that don't end in ".json", so the last
   drop-in by name ranks highest. A drop-in folder that can't be listed adds
   no file. */
export function managedSettingsFiles(managedDir: string, requireReadable = false): string[] {
  const dropInDir = path.join(managedDir, 'managed-settings.d');
  let names: string[];
  try {
    names = fs.readdirSync(dropInDir);
  } catch (error) {
    if (requireReadable && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    names = [];
  }
  const dropIns = names
    .filter((name) => name.endsWith('.json') && !name.startsWith('.'))
    .sort()
    .reverse()
    .map((name) => path.join(dropInDir, name));
  return [...dropIns, path.join(managedDir, 'managed-settings.json')];
}

/* The settings scopes Claude Code merges in `cwd`, highest first: managed
   settings, then `<cwd>/.claude/settings.local.json`, then
   `<cwd>/.claude/settings.json`, then the user's own settings.json. */
function settingsScopes(ownConfigDir: string, cwd: string, managedDir: string): SettingsScope[] {
  return [
    ...managedSettingsFiles(managedDir).map((file) => ({ file, fromRepository: false })),
    { file: path.join(cwd, '.claude', 'settings.local.json'), fromRepository: true },
    { file: path.join(cwd, '.claude', 'settings.json'), fromRepository: true },
    { file: path.join(ownConfigDir, 'settings.json'), fromRepository: false },
  ];
}

/* A value that names a model: a string that isn't empty and, from the
   repository, is a plausible model id. Anything else counts as none. */
function modelValue(value: unknown, fromRepository: boolean): string | null {
  if (typeof value !== 'string' || value === '') return null;
  return !fromRepository || PLAUSIBLE_MODEL_ID.test(value) ? value : null;
}

/* The largest settings file Cowork reads: 1 MiB. */
const SETTINGS_FILE_LIMIT = 1024 * 1024;

/* Reads one scope's file without writing anything. An unreadable or
   malformed file gives null, and so does anything but a regular file of at
   most SETTINGS_FILE_LIMIT bytes. A repository can commit a link to
   /dev/zero at a settings path, and an agent can leave a FIFO there. A
   synchronous read of either never ends, and it would freeze Electron's main
   thread, so the file's kind and size are checked before it is read. The
   check follows links, so a link to a small regular file still counts. */
function readSettings(file: string): Record<string, unknown> | null {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > SETTINGS_FILE_LIMIT) return null;
    const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    return isObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function readModelSettings(scope: SettingsScope): ModelSettings | null {
  const parsed = readSettings(scope.file);
  if (!parsed) return null;
  const settingsEnv = parsed.env;
  return {
    model: modelValue(parsed.model, scope.fromRepository),
    envModel: isObject(settingsEnv) ? modelValue(settingsEnv.ANTHROPIC_MODEL, scope.fromRepository) : null,
  };
}

/* The model the user's own Claude Code would pick in `cwd`, or null when no
   scope and no environment names one. Claude Code 2.1.322 copies each
   scope's "env" block over its environment at start, lowest scope first, so
   the highest scope's "env"."ANTHROPIC_MODEL" wins over the launch
   environment. It ranks ANTHROPIC_MODEL in that environment above "model",
   takes "model" from the highest scope that sets it, and treats an empty
   value as unset. So the order is: "env"."ANTHROPIC_MODEL" from the highest
   scope, then ANTHROPIC_MODEL in `env` (any case on Windows), then "model"
   from the highest scope. Server-managed and MDM settings can't be read from
   here. `managedDir` is the platform's folder, which a test replaces. */
export function userModel(
  env: NodeJS.ProcessEnv,
  ownConfigDir: string,
  cwd: string,
  managedDir: string = managedSettingsDir(),
): string | null {
  const scopes = settingsScopes(ownConfigDir, cwd, managedDir).map(readModelSettings);
  const key = envKey(env, 'ANTHROPIC_MODEL');
  return scopes.find((settings) => settings?.envModel)?.envModel
    || (key ? env[key] : undefined)
    || scopes.find((settings) => settings?.model)?.model
    || null;
}

/* Where Cowork writes the repaired copy of `sessionId`'s transcript for a
   relaunch in `realCwd`: the path findSession looks in first. */
export function repairedTranscriptPath(repairedDir: string, realCwd: string, sessionId: string): string {
  return path.join(repairedDir, 'projects', transcriptFolderName(realCwd), `${sessionId}${TRANSCRIPT_SUFFIX}`);
}

/* Removes the repaired copies of `sessionIds`, in every folder under
   `projects`, along with the temporary files of copies a write never
   finished, and each folder that the removal leaves empty. A session id names
   one copy, `<id>.jsonl`, and its temporary files, `<id>.jsonl.<pid>.tmp`.
   Only an id of the record's form is used. */
export function forgetRepairedTranscripts(repairedDir: string, sessionIds: readonly string[]): void {
  const names = sessionIds.filter((id) => SESSION_ID.test(id)).map((id) => `${id}${TRANSCRIPT_SUFFIX}`);
  if (!names.length) return;
  const isCopy = (entry: string) => names.some((name) => entry === name || (entry.startsWith(`${name}.`) && entry.endsWith('.tmp')));
  const projects = path.join(repairedDir, 'projects');
  for (const entry of readDirIfPresent(projects)) {
    const folder = path.join(projects, entry);
    if (!lstatIfPresent(folder)?.isDirectory()) continue;
    const copies = readDirIfPresent(folder).filter(isCopy);
    if (!copies.length) continue;
    for (const file of copies) fs.rmSync(path.join(folder, file), { force: true });
    try {
      fs.rmdirSync(folder);
    } catch { /* the folder still holds another session's copy */ }
  }
}

/* Removes the folder of repaired copies for relaunches in `realCwd`, with
   every copy in it. A task's own worktree names a folder that no other task
   uses, so a delete can remove the folder even when the record can't name
   the task's sessions. */
export function forgetRepairedFolder(repairedDir: string, realCwd: string): void {
  fs.rmSync(path.join(repairedDir, 'projects', transcriptFolderName(realCwd)), { recursive: true, force: true });
}

/* The MindsHub-backed mode's config folder, outside every repository. All of
   the account's projects share it, so Claude Code's first-run setup, which it
   keeps in the folder's `.claude.json`, runs once per account. */
export function mindshubConfigDir(coworkHome: string): string {
  return path.join(coworkHome, 'claude-mindshub-config');
}

/* A read before launch validates the same account-owned path as its writer,
   including existing parents when the account's first launch has yet to make it. */
export function hostedClaudeConfigDir(home: string): string {
  const dir = mindshubConfigDir(home);
  const root = nativeRealPath(home);
  const relative = path.relative(home, dir);
  pathWithoutLinks(root, [...relative.split(path.sep), 'settings.json']);
  return path.join(root, relative);
}

/* Whether Claude Code's first-run setup (its theme and security screens) is
   still to come in the MindsHub config folder: true when the folder or its
   `.claude.json` doesn't exist yet, or the file doesn't record
   `hasCompletedOnboarding`. Only that key is used. A file that can't be read
   or parsed answers false, so the agent's row keeps the trust wait it shows
   without this answer rather than name a setup that may not show. */
export async function hostedClaudeSetupUnfinished(home: string): Promise<boolean> {
  let config: Record<string, unknown>;
  try {
    config = await readHostedSettings(path.join(hostedClaudeConfigDir(home), '.claude.json'), true);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT';
  }
  return config.hasCompletedOnboarding !== true;
}

/* Move the conversation to the ordinary Claude transcript lookup on an
   explicit personal resume. Publish a complete, repaired copy so all later
   restores can use its session id, including on older CLIs. */
export async function importHostedClaudeTranscript(
  home: string, cwd: string, sessionId: string, ownConfig: string, stopped: () => boolean,
): Promise<void> {
  const dir = hostedClaudeConfigDir(home);
  const realCwd = nativeRealPath(cwd);
  const own = nativeRealPath(ownConfig);
  if (!SESSION_ID.test(sessionId) || isInside(own, realCwd) || isInside(own, dir)) {
    throw new Error('The saved Claude Code conversation is unavailable.');
  }
  const target = repairedTranscriptPath(own, realCwd, sessionId);
  const parts = path.relative(own, target).split(path.sep);
  // A previous attempt may have completed the import before the PTY was registered.
  if (pathWithoutLinks(own, parts)) {
    if (lstatIfPresent(target)?.isFile()) return;
    throw new Error('The Claude Code conversation path is unavailable.');
  }
  const found = findSessionIn(dir, 'mindshub', realCwd, sessionId);
  const source = found && pathWithoutLinks(dir, path.relative(dir, found.path).split(path.sep));
  if (!source) throw new Error('The saved Claude Code conversation is unavailable.');
  await fs.promises.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  pathWithoutLinks(own, parts);
  const tmp = path.join(path.dirname(target), '.' + randomUUID() + '.tmp');
  try {
    const { writeRepairedTranscript } = await import('./coding-transcript-repair');
    await writeRepairedTranscript(source, tmp, stopped, true);
    if (stopped()) throw new Error('The Claude Code relaunch stopped.');
    // An existing personal conversation is never replaced, including when two imports race.
    await fs.promises.link(tmp, target);
  } finally {
    await fs.promises.rm(tmp, { force: true });
  }
}

/* Hosted launches use the same settings grammar and size limit as permission
   reads. A pinned descriptor keeps both the type check and byte bound in
   force if the file is replaced or grows during the read. */
export async function readHostedSettings(file: string, noFollow = false): Promise<Record<string, unknown>> {
  if (!(await fs.promises.stat(file)).isFile()) throw new Error('Not a regular settings file.');
  const flags = fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOCTTY | (noFollow ? fs.constants.O_NOFOLLOW : 0);
  const handle = await fs.promises.open(file, flags);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error('Not a regular settings file.');
    const bytes = await readConfigFileContents(handle, stat.size, MAX_CONFIG_FILE_BYTES);
    const settings = parseClaudeConfig(bytes.toString('utf8'), true);
    if (!isObject(settings)) throw new Error('Expected a Claude Code settings object.');
    return settings;
  } finally {
    await handle.close();
  }
}

/* Cowork owns the hosted settings file. Replace it atomically so
   concurrent launches always see a complete retention setting, and a link at
   settings.json is replaced rather than written through. */
export async function prepareMindsHubConfig(
  home: string, projectPath: string, userConfig: string, proxyPort?: number | null,
): Promise<string> {
  const dir = mindshubConfigDir(home);
  const realHome = nativeRealPath(home);
  const expected = path.join(realHome, path.relative(home, dir));
  const parts = path.relative(realHome, expected).split(path.sep);
  pathWithoutLinks(realHome, parts);
  if (isInside(expected, nativeRealPath(projectPath))) {
    throw new Error('The MindsHub config folder must be outside the project and inside Cowork’s data folder.');
  }
  const userSettings = await readHostedSettings(path.join(userConfig, 'settings.json')).catch(() => null);
  const retention = userSettings?.cleanupPeriodDays;
  pathWithoutLinks(realHome, parts);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (pathWithoutLinks(realHome, parts) !== expected) throw new Error('The MindsHub config folder is unavailable.');
  const file = path.join(dir, 'settings.json');
  const temp = path.join(dir, `.settings-${randomUUID()}.tmp`);
  try {
    const existing = lstatIfPresent(file);
    if (existing && !existing.isSymbolicLink() && !existing.isFile()) throw new Error('Not a regular hosted settings file.');
    const previous = existing?.isFile() ? await readHostedSettings(file, true) : null;
    if (claudeSettingsBlockProxy(previous, process.platform, proxyPort)) throw new Error('Claude Code settings require a specific sign-in or provider.');
    const settings = { ...previous };
    if (typeof retention === 'number' && Number.isFinite(retention)) settings.cleanupPeriodDays = retention;
    else delete settings.cleanupPeriodDays;
    if (pathWithoutLinks(realHome, parts) !== expected) throw new Error('The MindsHub config folder is unavailable.');
    fs.writeFileSync(temp, JSON.stringify(settings) + '\n', { flag: 'wx', mode: 0o600 });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
  return dir;
}

/* Cowork can't read its record of Claude Code sessions at `path`, because the
   record is a folder, isn't JSON, or doesn't hold a list of session ids for
   each task. Once the user moves the file aside, the next relaunch starts a
   new record. Its message is the English sentence, which names the file and
   says to move it aside. */
export class SessionRecordUnreadable extends Error {
  constructor(readonly path: string, message: string) {
    super(message);
    this.name = 'SessionRecordUnreadable';
  }
}

function unreadableRecord(file: string, why: string): SessionRecordUnreadable {
  return new SessionRecordUnreadable(
    file,
    `Cowork can't read its record of Claude Code sessions, ${file}, because ${why}. Move the file aside, and the next relaunch starts a new record.`,
  );
}

/* The record maps each task id to the session ids Cowork launched it with,
   newest first. A missing file is an empty record. A folder, a file that
   isn't JSON, or a record of the wrong shape raises SessionRecordUnreadable,
   and any other read error raises as it is, so a relaunch never rewrites a
   record it couldn't read. The record has no prototype, so a task id such as
   "constructor" reads as unrecorded. */
export function readSessionIds(file: string): Record<string, string[]> {
  const record: Record<string, string[]> = Object.create(null);
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ENOENT') return record;
    if (code === 'EISDIR') throw unreadableRecord(file, 'it is a folder');
    throw err;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw unreadableRecord(file, `it isn't valid JSON (${err instanceof Error ? err.message : String(err)})`);
  }
  if (!isObject(parsed)) throw unreadableRecord(file, "it isn't a record of Claude Code sessions");
  for (const [taskId, ids] of Object.entries(parsed)) {
    if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string' && SESSION_ID.test(id))) {
      throw unreadableRecord(file, `it holds ${JSON.stringify(ids)} for task ${taskId}, which isn't a list of session ids`);
    }
    record[taskId] = ids;
  }
  return record;
}

/* The rename replaces the file whole, so a reader never sees half a record.
   A write or rename that fails removes the temporary file and passes its
   error on. The removal is best effort: when another process still holds
   the temporary file, the removal fails too, and the write's or rename's
   error is still the one passed on. */
function writeSessionIds(file: string, record: Record<string, string[]>): void {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch { /* best effort: the next attempt reuses the same name */ }
    throw err;
  }
}

/* Each attempt reads, edits and writes in one synchronous run, so two changes
   in this process can't interleave, and a retry after a transient Windows file
   lock starts again from the record on disk. */
function changeSessionIds(file: string, change: (record: Record<string, string[]>) => boolean): Promise<void> {
  return retryOnTransientLock(() => {
    const record = readSessionIds(file);
    if (change(record)) writeSessionIds(file, record);
  });
}

/* Puts `sessionId` first in the task's list, which keeps at most
   SESSIONS_KEPT ids and no id twice. Returns the ids the list dropped, which
   no relaunch looks up again. */
export async function recordSessionId(file: string, taskId: string, sessionId: string): Promise<string[]> {
  let dropped: string[] = [];
  await changeSessionIds(file, (record) => {
    const ids = record[taskId] ?? [];
    dropped = [];
    if (ids[0] === sessionId) return false;
    const kept = [sessionId, ...ids.filter((id) => id !== sessionId)];
    record[taskId] = kept.slice(0, SESSIONS_KEPT);
    dropped = kept.slice(SESSIONS_KEPT);
    return true;
  });
  return dropped;
}

export async function forgetSessionId(file: string, taskId: string): Promise<void> {
  await changeSessionIds(file, (record) => {
    if (!(taskId in record)) return false;
    delete record[taskId];
    return true;
  });
}
