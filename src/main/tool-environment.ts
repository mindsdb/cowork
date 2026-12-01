/* What uv keeps for the sidecar outside a Cowork home: prod's tool
 * environment, with its command, the release installer's contract cache
 * beside it, and uv itself; and the private interpreter each channel's tool
 * environment runs on, beside that channel's tool folder. The home pass
 * covers a non-prod channel's own tool environment, which sits in its home
 * (`coworkUvToolDir` in uv-paths.ts).
 *
 * Its own module, so that cowork-home, installer and server-updater can use it
 * without importing uv-paths, which imports cowork-home. */

import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { diagnostic } from '../shared/diagnostics';
import { PrivateFolderError, closeToOthers, hasOwnMarker, pinPreviouslyPrivateToolDir, recordOwnMarker, removeTreeOnParentMount } from './private-files';

const LOGGER = 'main.tool-environment';

/* What uv writes without a mode of its own then belongs to the user alone. */
const PRIVATE_UMASK = 0o077;

/** Runs `start`, which must start a uv command before it returns, as spawn
 *  and execFile do, under a umask of 077 on macOS and Linux, and puts the
 *  umask back once it returns. The child keeps the umask it started with, so
 *  uv makes each folder and file it writes without a mode of its own for the
 *  user alone, wherever it writes, even under a umask of 002 that would let
 *  the group, which every account shares on macOS, write them. */
export function withPrivateUmask<T>(start: () => T): T {
  if (process.platform === 'win32') return start();
  let previous: number | null;
  try {
    previous = process.umask(PRIVATE_UMASK);
  } catch {
    // A worker thread can't set it.
    previous = null;
  }
  try {
    return start();
  } finally {
    if (previous !== null) process.umask(previous);
  }
}

/* uv's folders on macOS and Linux, as uv itself picks them. */
function dataHome(): string {
  return process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
}

/** Where uv keeps its tool environments when nothing points it elsewhere, as
 *  for prod (`applyChannelUvIsolation` in uv-paths.ts). */
export function uvToolDir(): string {
  return process.env.UV_TOOL_DIR || path.join(dataHome(), 'uv', 'tools');
}

/** Where uv puts a tool's commands, such as prod's `cowork-server`. */
export function uvToolBinDir(): string {
  if (process.env.UV_TOOL_BIN_DIR) return process.env.UV_TOOL_BIN_DIR;
  if (process.env.XDG_BIN_HOME) return process.env.XDG_BIN_HOME;
  if (process.env.XDG_DATA_HOME) return path.join(process.env.XDG_DATA_HOME, '..', 'bin');
  return path.join(os.homedir(), '.local', 'bin');
}

/** A channel's uv tool folders: prod's outside a Cowork home, as uv picks them
 *  from the environment this process started with, or a non-prod channel's in
 *  its home (`channelUvFolders` in uv-paths.ts). */
export interface UvToolFolders {
  /** The tool environments, such as the sidecar's `cowork-server`. */
  tools: string;
  /** Their commands, such as `cowork-server`. */
  bin: string;
}

/** prod's uv folders, read from the environment as it is now. Read them
 *  before `applyChannelUvIsolation` points a non-prod build's uv at its own
 *  home, or they name that home's folders instead. */
export function uvFoldersOutsideHome(): UvToolFolders {
  return { tools: uvToolDir(), bin: uvToolBinDir() };
}

const SERVER_TOOL = 'cowork-server';

/* The folder of the interpreters a channel's tool environment runs on, beside
 * that channel's tool folder: `~/.local/share/uv/.cowork-python` for prod,
 * beside its environment outside the home, and `<home>/uv/.cowork-python` for
 * a non-prod channel, inside its home. Every uv call that builds or updates
 * the environment points uv there (`privateInterpreterEnv` in uv-paths.ts). */
const PRIVATE_INTERPRETERS_DIR = '.cowork-python';

/** The folder of the interpreters the tool environments in `tools` run on
 *  (`PRIVATE_INTERPRETERS_DIR`). It sits beside them, so it goes with them: the
 *  home pass removes a non-prod channel's `uv` whole, and a removed Cowork
 *  home never takes away the interpreter of prod's environment outside it.
 *  Every build can name prod's from prod's folders. */
export function privateInterpretersDir(tools: string = uvToolDir()): string {
  return path.join(path.dirname(tools), PRIVATE_INTERPRETERS_DIR);
}

/**
 * Makes the private interpreters' folder beside `tools` ready for a uv call
 * that builds or updates the sidecar's tool environment, on macOS and Linux,
 * and returns it. It takes the group and other write bits off the folders
 * above it up to the user's home (`closeToOthers`), so no other account can
 * move it aside, then makes it a real folder of the user's at 0700
 * (`pinPrivateDir`), which refuses a link, anything that is not a folder, and
 * a folder another account owns. A folder of the user's that the group or
 * others could enter or write until this run is removed and made again,
 * empty, since another account may have changed an interpreter there; one
 * Cowork can't remove is refused by name. uv then installs the interpreter
 * there itself, and under a umask of 077 (`withPrivateUmask`) what it writes
 * is the user's alone.
 */
export async function makePrivateInterpretersDir(tools: string = uvToolDir()): Promise<string> {
  const dir = privateInterpretersDir(tools);
  await closeToOthers(path.dirname(dir), os.homedir(), { below: false });
  if (pinPreviouslyPrivateToolDir(dir)) return dir;
  try {
    await removeTreeOnParentMount(dir);
  } catch (err) {
    throw new PrivateFolderError('cannot-remove-shared-folder', dir, { cause: err });
  }
  if (!pinPreviouslyPrivateToolDir(dir)) throw new PrivateFolderError('cannot-remove-shared-folder', dir);
  return dir;
}

/* The folder the `pyvenv.cfg` of the tool environment at `environment` names
 * as `home`, which holds the command of the interpreter it runs on. Undefined
 * when that file can't be read or names none. */
function pyvenvHome(environment: string): string | undefined {
  try {
    return /^home\s*=\s*(.+?)\s*$/m.exec(fs.readFileSync(path.join(environment, 'pyvenv.cfg'), 'utf8'))?.[1];
  } catch {
    return undefined;
  }
}

/* Whether the tool environment at `environment` runs on an interpreter in
 * `interpreters`: its `pyvenv.cfg` names, as `home`, a folder whose real path
 * is inside that folder's real path. False for one that names any other
 * folder, or one that is gone, and for an environment whose `pyvenv.cfg` can't
 * be read or names none: nothing then shows that it runs on the private
 * interpreter, so it is built again rather than run. */
function runsOnPrivateInterpreter(environment: string, interpreters: string): boolean {
  const home = pyvenvHome(environment);
  if (home === undefined) return false;
  try {
    const relative = path.relative(fs.realpathSync(interpreters), fs.realpathSync(home));
    return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
  } catch {
    return false;
  }
}

/* Whether another account could have changed the interpreter the tool
 * environment at `environment` runs on, whose folder is the one above the
 * folder its `pyvenv.cfg` names as `home`, by its real path. In the user's
 * home, as uv keeps its shared interpreters there, it could when that folder,
 * an entry below it, or a folder above it up to the home was writable by the
 * group or others, or is another account's. Outside the home it could when
 * that holds from the filesystem's root, except that a folder root owns is a
 * system install, taken as an administrator's, so only the folders down to it
 * count. `closeToOthers` looks, and changes no mode. It could, too, when
 * nothing shows which interpreter that is, or the interpreter is gone, as
 * another account could then make one there. Rejects when it can't look. */
async function interpreterOthersCouldChange(environment: string): Promise<boolean> {
  const home = pyvenvHome(environment);
  if (home === undefined) return true;
  let folder: string;
  try {
    folder = path.dirname(fs.realpathSync(home));
  } catch {
    return true;
  }
  const inHome = path.relative(os.homedir(), folder);
  const top = inHome !== '' && !inHome.startsWith('..') && !path.isAbsolute(inHome) ? os.homedir() : path.parse(folder).root;
  return closeToOthers(folder, top, { below: fs.lstatSync(folder).uid !== 0, change: false });
}

/**
 * At each launch, on macOS and Linux, before the install check looks for
 * cowork-server: remove this channel's tool environment in `folders`, with its
 * command, when it runs off the private interpreter beside them
 * (`runsOffPrivateInterpreter`), as every one an older build made does, and
 * another account could have changed the interpreter it runs on
 * (`interpreterOthersCouldChange`), or that can't be told. The install check
 * then finds no cowork-server, and the installer builds it on the private
 * interpreter; offline there is no sidecar until a launch that can install
 * it. An environment on an interpreter no other account could change stays in
 * service until its rebuild onto the private one
 * (`rebuildEnvironmentOffPrivateInterpreter`). A failed removal blocks the
 * install check and sidecar start until cleanup succeeds.
 */
export async function removeEnvironmentOnAnInterpreterOthersCouldChange(folders: UvToolFolders): Promise<void> {
  if (!runsOffPrivateInterpreter(folders)) return;
  const environment = path.join(folders.tools, SERVER_TOOL);
  try {
    let open: boolean;
    try {
      open = await interpreterOthersCouldChange(environment);
    } catch {
      open = true;
    }
    if (!open) return;
    await removeEnvironment(environment, path.join(folders.bin, SERVER_TOOL));
    diagnostic(LOGGER, 'WARNING', 'tool_environment_removed_a_sidecar_environment_on_an_interpreter_another_account_could_change', '[tool-environment] removed the sidecar’s tool environment, which ran on an interpreter another account could change; the installer builds it again on its private interpreter');
  } catch (err) {
    diagnostic(LOGGER, 'WARNING', 'tool_environment_could_not_remove_a_sidecar_environment_on_an_interpreter_another_account_could_change', '[tool-environment] could not remove the sidecar’s tool environment, which runs on an interpreter another account could change', err);
    throw err;
  }
}

/* Whether a tool environment is at `environment`, a link at its name
 * included. */
function environmentIsThere(environment: string): boolean {
  return fs.lstatSync(environment, { throwIfNoEntry: false }) !== undefined;
}

/* The receipt uv writes into a tool environment last, once the install that
 * made it has finished. */
const UV_RECEIPT = 'uv-receipt.toml';

/* Whether uv finished the tool environment at `environment` on an interpreter
 * in `interpreters`: it runs on one there, and holds uv's receipt. */
function builtOnPrivateInterpreter(environment: string, interpreters: string): boolean {
  return runsOnPrivateInterpreter(environment, interpreters) && fs.lstatSync(path.join(environment, UV_RECEIPT), { throwIfNoEntry: false })?.isFile() === true;
}

/** The marker `checkToolEnvironmentsOnce` records beside uv's tool folder once
 *  it has run, whichever channel's build ran it. */
export const TOOL_ENVIRONMENTS_MARKER = '.cowork-tool-environments-checked';

/* The release installer's cache of contracts, PyPI answers and wheels, beside
 * uv's tool folder. scripts/install_release_server.py names it CACHE_NAME. */
const RELEASE_CONTRACTS_DIR = '.cowork-release-contracts';

/* Whether the command at `shim` is a link of the user's, as uv makes it, or a
 * file of the user's that no other account can write. Absent counts as the
 * user's: the install check then finds no command. */
function shimIsTheUsers(shim: string): boolean {
  const seen = fs.lstatSync(shim, { throwIfNoEntry: false });
  if (seen === undefined) return true;
  if (seen.uid !== process.getuid!()) return false;
  return seen.isSymbolicLink() || (seen.mode & 0o022) === 0;
}

/**
 * Once, on the first launch of any channel's build that finds it unchecked
 * (`TOOL_ENVIRONMENTS_MARKER`, beside prod's tool folder), before the install
 * check looks for cowork-server: on macOS and Linux, take the group and other
 * write bits off what uv keeps for the sidecar outside the home
 * (`closeToOthers`), and remove what another account could have changed.
 *
 * `folders` are prod's (`uvFoldersOutsideHome`), read before the channel's uv
 * isolation, and every path below is taken from them once, at the start, so
 * a non-prod build checks prod's environment, not its own.
 *
 * - The folder that holds the tools' commands (`~/.local/bin`) and the folder
 *   that holds `uv`, the binary every channel runs, lose those bits, with the
 *   folders above them up to the home, but not what else they hold.
 * - Prod's tool environment `<uv tools>/cowork-server` goes when any entry
 *   there, or a folder above it, was writable by the group or others or is
 *   another account's, and so does its command when that is not the user's.
 *   The install check then finds no cowork-server, and the installer builds
 *   it again on the private interpreter beside its tool folder
 *   (`privateInterpretersDir`), under a umask of 077 (`withPrivateUmask`),
 *   without uv's package cache (`--no-cache` in installer.ts). Offline, or
 *   where GitHub's Python downloads are blocked, that install fails, and
 *   there is no sidecar until a launch that can install it.
 * - An environment no other account could write stays, though every one an
 *   older build made runs on an interpreter in uv's shared folder: it stays
 *   in service until a prod build builds it again on the private interpreter
 *   before its boot start, and is put back when that fails
 *   (`rebuildEnvironmentOffPrivateInterpreter`), unless another account could
 *   change that interpreter (`removeEnvironmentOnAnInterpreterOthersCouldChange`).
 * - The release installer's contract cache beside it goes when the
 *   environment went for what another account could have changed, and also
 *   whenever anything in it was writable by others, since it holds the
 *   digests that installer checks a cached wheel against.
 *
 * `uv` is the uv binary the installer and the updater use (`resolveUv`), or
 * null where there is none. The decision to remove a tree is recorded before
 * permissions or contents change. A failed cleanup keeps startup blocked and
 * the next launch resumes it.
 */
export async function checkToolEnvironmentsOnce({ uv, folders }: { uv: string | null; folders: UvToolFolders }): Promise<void> {
  if (process.platform === 'win32') return;
  const home = os.homedir();
  const beside = path.dirname(folders.tools);
  const environment = path.join(folders.tools, SERVER_TOOL);
  const shim = path.join(folders.bin, SERVER_TOOL);
  const contracts = path.join(beside, RELEASE_CONTRACTS_DIR);
  const target = createHash('sha256').update(path.resolve(folders.tools)).digest('hex').slice(0, 24);
  const recovery = path.join(home, `.cowork-tool-cleanup-${target}`);
  const recoveryExists = () => fs.lstatSync(recovery, { throwIfNoEntry: false }) !== undefined;
  const inspect = async () => {
    const removeTool = !shimIsTheUsers(shim)
      || (environmentIsThere(environment) && await closeToOthers(environment, home, { change: false }));
    const removeContracts = removeTool
      || (environmentIsThere(contracts) && await closeToOthers(contracts, home, { change: false }));
    return { removeTool, removeContracts };
  };
  const closeParents = async () => {
    await closeToOthers(folders.bin, home, { below: false });
    if (uv !== null) await closeToOthers(path.dirname(uv), home, { below: false });
    await closeToOthers(folders.tools, home, { below: false });
  };
  const finish = async () => {
    if (fs.lstatSync(beside, { throwIfNoEntry: false })) await recordOwnMarker(beside, TOOL_ENVIRONMENTS_MARKER);
  };
  try {
    if (!recoveryExists()) {
      if (await hasOwnMarker(beside, TOOL_ENVIRONMENTS_MARKER) && !recoveryExists()) return;
      const { removeTool, removeContracts } = await inspect();
      if (!removeTool && !removeContracts && !recoveryExists()) {
        await closeParents();
        // A competing cleanup creates its journal before changing the first
        // permission. Join it if its work made the tree look clean to us.
        if (!recoveryExists()) {
          await finish();
          if (!recoveryExists()) return;
        }
      }
    }
    await withToolRecovery(recovery, async (db) => {
      db.exec('CREATE TABLE IF NOT EXISTS pending (id INTEGER PRIMARY KEY CHECK (id = 1), tool INTEGER NOT NULL, contracts INTEGER NOT NULL)');
      const pending = () => db.prepare('SELECT tool, contracts FROM pending WHERE id = 1').get();
      if (!pending()) {
        if (await hasOwnMarker(beside, TOOL_ENVIRONMENTS_MARKER)) return;
        const { removeTool, removeContracts } = await inspect();
        if (!removeTool && !removeContracts) {
          await closeParents();
          await finish();
          return;
        }
        db.prepare('INSERT INTO pending VALUES (1, ?, ?)').run(Number(removeTool), Number(removeContracts));
        // Commit the decision before any chmod or removal, then regain the
        // writer reservation. Another channel may finish it in this gap.
        db.exec('COMMIT');
        await reserveToolRecovery(db);
      }
      const decision = pending();
      if (!decision) return;
      if ((decision.tool !== 0 && decision.tool !== 1) || decision.contracts !== 1) {
        throw new Error('Invalid tool environment cleanup decision');
      }
      await closeParents();
      if (decision.tool === 1) {
        await removeEnvironment(environment, shim);
        diagnostic(LOGGER, 'WARNING', 'tool_environment_removed_a_sidecar_environment_another_account_could_write', '[tool-environment] removed the sidecar’s tool environment outside the Cowork home, which another account could write under an older build; the installer builds it again');
      }
      if (decision.contracts === 1) await removeTreeOnParentMount(contracts);
      await finish();
      db.exec('DELETE FROM pending WHERE id = 1');
    });
  } catch (err) {
    diagnostic(LOGGER, 'WARNING', 'tool_environment_could_not_check_the_sidecar_environment_outside_the_home', '[tool-environment] could not check the sidecar’s tool environment outside the Cowork home', err);
    throw err;
  }
}

/** SQLite releases a writer reservation on process exit. A second desktop
 * channel waits without blocking Electron's event loop or stealing a live lock. */
async function reserveToolRecovery(db: DatabaseSync): Promise<void> {
  for (;;) {
    try {
      db.exec('BEGIN IMMEDIATE');
      return;
    } catch (err) {
      if ((err as { errcode?: number }).errcode !== 5) throw err; // SQLITE_BUSY
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

/** Recovery state is shared by channels that use the same tool environment.
 * It lives outside uv's potentially writable ancestry. No state is created
 * for an ordinary clean installation. */
async function withToolRecovery(recovery: string, use: (db: DatabaseSync) => Promise<void>): Promise<void> {
  const home = fs.statSync(path.dirname(recovery));
  if (!home.isDirectory() || home.uid !== process.getuid!() || ((home.mode & 0o022) && !(home.mode & 0o1000))) {
    throw new Error(`Cowork could not verify the home directory for tool recovery at ${recovery}`);
  }
  if (!pinPreviouslyPrivateToolDir(recovery)) throw new Error(`Cowork requires a private tool recovery directory at ${recovery}`);
  const parent = fs.openSync(path.dirname(recovery), fs.constants.O_RDONLY | fs.constants.O_DIRECTORY);
  try {
    fs.fsyncSync(parent);
  } finally {
    fs.closeSync(parent);
  }
  const journal = path.join(recovery, 'cleanup.sqlite');
  for (const entry of fs.readdirSync(recovery)) {
    const seen = fs.lstatSync(path.join(recovery, entry), { throwIfNoEntry: false });
    if (seen && (!seen.isFile() || seen.uid !== process.getuid!() || seen.nlink !== 1 || (seen.mode & 0o077))) {
      throw new Error(`Cowork could not verify the owner and permissions of ${path.join(recovery, entry)}`);
    }
  }
  const fd = fs.openSync(journal, fs.constants.O_CREAT | fs.constants.O_NOFOLLOW | fs.constants.O_RDWR, 0o600);
  fs.closeSync(fd);
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(journal);
  try {
    db.exec('PRAGMA synchronous=FULL; PRAGMA fullfsync=ON');
    await reserveToolRecovery(db);
    await use(db);
    db.exec('COMMIT');
  } finally {
    // close() also rolls back a transaction interrupted by an I/O failure.
    db.close();
  }
}

/* The folder beside a channel's tool folder that holds the sidecar's old
 * environment while it is built again on its private interpreter
 * (`rebuildEnvironmentOffPrivateInterpreter`), outside the tool folder, where
 * uv would read it as a tool. */
const REBUILD_ASIDE_DIR = '.cowork-tool-environment-aside';

function rebuildAsideDir(tools: string): string {
  return path.join(path.dirname(tools), REBUILD_ASIDE_DIR);
}

/** Whether the sidecar's tool environment in `folders` is there and runs on
 *  an interpreter outside the private one beside them
 *  (`privateInterpretersDir`), as every environment an older build made runs
 *  on one in uv's shared folder. One whose `pyvenv.cfg` can't be read or names
 *  no interpreter counts too. On macOS and Linux only. */
export function runsOffPrivateInterpreter(folders: UvToolFolders): boolean {
  if (process.platform === 'win32') return false;
  const environment = path.join(folders.tools, SERVER_TOOL);
  return environmentIsThere(environment) && !runsOnPrivateInterpreter(environment, privateInterpretersDir(folders.tools));
}

/** What a reinstall of the sidecar reported: whether uv succeeded, and what
 *  it said on stderr. */
export interface ReinstallResult {
  ok: boolean;
  stderr: string;
}

/**
 * Build the sidecar's tool environment in `folders` again on the private
 * interpreter beside them, when it runs on any other
 * (`runsOffPrivateInterpreter`), and keep the old one in service until that
 * has worked. The folders above the tool folder lose their group and other
 * write bits (`closeToOthers`), so no other account can move what is in them,
 * and the old environment moves, in one rename, into a folder of the user's
 * at 0700 beside the tool folder (`REBUILD_ASIDE_DIR`), where uv lists no
 * tool. `reinstall` then installs the release it held; its command names the
 * same path, so it is left as it is. Once uv has finished the new environment
 * on the private interpreter, the old one is removed. When the reinstall
 * fails, as offline or where GitHub's Python downloads are blocked, or leaves
 * no finished environment there, what it left goes and the old environment
 * moves back, so the sidecar starts on the interpreter it ran on until now,
 * which the boot step found no other account could change
 * (`removeEnvironmentOnAnInterpreterOthersCouldChange`), and the next launch
 * tries again, since nothing records the attempt. A
 * launch that stops while the old one is aside gets it back at the next
 * launch (`putBackInterruptedRebuild`). The caller holds the sidecar's
 * maintenance window, with no sidecar running from the environment. Resolves
 * to whether it built the environment again. Never rejects.
 */
export async function rebuildEnvironmentOffPrivateInterpreter(folders: UvToolFolders, reinstall: () => Promise<ReinstallResult>): Promise<boolean> {
  if (!runsOffPrivateInterpreter(folders)) return false;
  const environment = path.join(folders.tools, SERVER_TOOL);
  const aside = rebuildAsideDir(folders.tools);
  const held = path.join(aside, SERVER_TOOL);
  try {
    await closeToOthers(path.dirname(folders.tools), os.homedir(), { below: false });
    if (!pinPreviouslyPrivateToolDir(aside)) {
      await removeTreeOnParentMount(aside);
      if (!pinPreviouslyPrivateToolDir(aside)) throw new PrivateFolderError('cannot-remove-shared-folder', aside);
    }
    await removeTreeOnParentMount(held);
    await fs.promises.rename(environment, held);
  } catch (err) {
    diagnostic(LOGGER, 'WARNING', 'tool_environment_could_not_move_the_sidecar_environment_aside_to_rebuild_it', '[tool-environment] could not move the sidecar’s tool environment aside to build it again on its private interpreter; it keeps running on the interpreter it used until now, and the next launch tries again', err);
    return false;
  }
  let result: ReinstallResult;
  try {
    result = await reinstall();
  } catch (err) {
    result = { ok: false, stderr: err instanceof Error ? err.message : String(err) };
  }
  if (result.ok && builtOnPrivateInterpreter(environment, privateInterpretersDir(folders.tools))) {
    await removeAsideFolder(aside);
    diagnostic(LOGGER, 'INFO', 'tool_environment_rebuilt_the_sidecar_environment_on_its_private_interpreter', '[tool-environment] built the sidecar’s tool environment again on its private interpreter');
    return true;
  }
  try {
    await putBack(held, environment);
  } catch (err) {
    diagnostic(LOGGER, 'ERROR', 'tool_environment_could_not_put_the_sidecar_environment_back', '[tool-environment] could not move the sidecar’s old tool environment back after its rebuild failed; the next launch tries again', { from: held, to: environment }, err);
    return false;
  }
  await removeAsideFolder(aside);
  diagnostic(LOGGER, 'WARNING', 'tool_environment_kept_the_sidecar_environment_on_its_interpreter_as_its_rebuild_failed', '[tool-environment] could not build the sidecar’s tool environment again on its private interpreter, as when the computer is offline, so it keeps running on the interpreter it used until now, and the next launch tries again', { stderr: result.stderr });
  return false;
}

/* Removes the folder that held the old environment during a rebuild. One that
 * stays is removed at the next launch (`putBackInterruptedRebuild`). */
async function removeAsideFolder(aside: string): Promise<void> {
  try {
    await removeTreeOnParentMount(aside);
  } catch (err) {
    diagnostic(LOGGER, 'WARNING', 'tool_environment_could_not_remove_the_folder_of_the_old_sidecar_environment', '[tool-environment] could not remove the folder that held the sidecar’s old tool environment during its rebuild; the next launch removes it', { entry: aside }, err);
  }
}

/**
 * At each launch, on macOS and Linux, before the install check looks for
 * cowork-server: when a launch stopped while the sidecar's old environment in
 * `folders` was aside for its rebuild (`rebuildEnvironmentOffPrivateInterpreter`),
 * move it back, in place of what a reinstall that did not finish left at its
 * name, so the sidecar starts on it and the next rebuild tries again. A new
 * environment uv finished there stays, and the old one is removed. Nothing is
 * moved back from an aside folder that is a link, another account's, or one
 * the group or others could write until now. If recovery of a partial installation fails, startup waits for a successful retry.
 */
export async function putBackInterruptedRebuild(folders: UvToolFolders): Promise<void> {
  if (process.platform === 'win32') return;
  const aside = rebuildAsideDir(folders.tools);
  const held = path.join(aside, SERVER_TOOL);
  const environment = path.join(folders.tools, SERVER_TOOL);
  try {
    if (fs.lstatSync(aside, { throwIfNoEntry: false }) === undefined) return;
    const trusted = pinPreviouslyPrivateToolDir(aside);
    if (trusted && environmentIsThere(held) && fs.lstatSync(path.join(environment, UV_RECEIPT), { throwIfNoEntry: false })?.isFile() !== true) {
      await putBack(held, environment);
      diagnostic(LOGGER, 'INFO', 'tool_environment_put_back_the_sidecar_environment_a_stopped_rebuild_left_aside', '[tool-environment] moved the sidecar’s old tool environment back, which a launch that stopped during its rebuild left aside');
    }
    await removeAsideFolder(aside);
  } catch (err) {
    diagnostic(LOGGER, 'WARNING', 'tool_environment_could_not_put_back_the_sidecar_environment_a_stopped_rebuild_left_aside', '[tool-environment] could not move back the sidecar’s old tool environment, which a launch that stopped during its rebuild left aside; the next launch tries again', { from: held, to: environment }, err);
    // An unrelated link or foreign directory at the backup name cannot supply a replacement.
    if (!(err instanceof PrivateFolderError && (err.refusal === 'link' || err.refusal === 'another-owner'))) throw err;
  }
}

/* Moves the old environment at `held` back to `environment`, first removing
 * what a reinstall that did not finish left there. */
async function putBack(held: string, environment: string): Promise<void> {
  await removeTreeOnParentMount(environment);
  await fs.promises.rename(held, environment);
}

/* Removes the environment and its command. A link at either name is removed
 * itself, and what it leads to stays. */
async function removeEnvironment(environment: string, shim: string): Promise<void> {
  await fs.promises.rm(shim, { force: true });
  await removeTreeOnParentMount(environment);
}
