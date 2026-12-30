/*
 * The user's own terminal tabs. Each tab runs the user's login shell,
 * `<shell> -l`, in a folder the user picked, inside a pty host of its own
 * (coding-pty-host.ts in a utilityProcess), since node-pty's spawn crashes
 * desktop main. The tabs belong to desktop main, so a view change, a reload or
 * a sidecar restart leaves every shell running. Each run's output stays in a
 * bounded TerminalBuffer, which a view reads on mount before the live stream.
 *
 * The shell starts from desktop main's values of shellLaunchNames(), minus
 * Cowork's variables (sanitizedParentEnv), plus COLORTERM and a UTF-8 LANG
 * when the user has none; node-pty sets TERM. The login shell then reads the
 * user's profile, as Terminal.app's does. Nothing main sets on its own
 * environment, such as applyChannelUvIsolation()'s uv folders, reaches a tab.
 *
 * The tab list, each tab's folder, shell and name, and the Terminal settings
 * live in the account's data folder (user-terminal-store.ts). Reading the
 * settings or the restored count loads that list and starts no shell. A list
 * starts each saved tab's shell again, marked restored; its scrollback doesn't
 * come back. A saved tab whose folder is missing or can't be read stays in the
 * file and out of the list. A run whose folder is gone when it starts fails
 * with no shell, and its state says the folder is missing. A run whose folder
 * can't be read, as after the user revokes the app's access to it, fails with
 * no shell and no such mark. The folder checks stat asynchronously, so a
 * folder on an unreachable mount never stalls desktop main, and calls that
 * overlap share one load. A saved shell that /etc/shells doesn't list and
 * that isn't the login shell gives way to the shell a new tab gets. A
 * sign-out keeps the shells, since it keeps the account's data folder. After
 * an account switch, the old account's shells end when the window loads
 * again, or at the first call or shell start that reaches one, which is
 * refused. Quitting ends every shell, and the calls that start one refuse
 * from then on.
 *
 * One kind of tab runs no shell: signIn() runs a vendor's own login, with the
 * file, arguments and environment desktop main gives it. No window call
 * reaches it. The tab keeps the login's last words, never restarts and is
 * never saved.
 */

import path from 'node:path';

import { diagnostic } from '../../shared/diagnostics';
import type { PersonalHarness } from '../../shared/factory-cli';
import type { TerminalChunk, TerminalPage } from '../../shared/factory-launch';
import type {
  PtyHostForeground, UserTerminalForeground, UserTerminalList, UserTerminalSettings, UserTerminalSettingsChange, UserTerminalState,
  UserTerminalTab,
} from '../../shared/user-terminal';
import { sanitizedParentEnv } from '../agent-env';
import type { PtyHostMessage, PtyStartRequest } from './launcher';
import { shellLaunchEnv } from './login-shell-env';
import { TerminalBuffer } from './terminal-buffer';
import { userShell } from './user-shell';
import { userTerminalName, type SavedUserTerminal, type SavedUserTerminals } from './user-terminal-store';

const FALLBACK_LANG = 'en_US.UTF-8';
/* A minimal Linux may lack en_US.UTF-8, while its C library brings C.UTF-8. */
const LINUX_FALLBACK_LANG = 'C.UTF-8';
const DEFAULT_SIZE = { cols: 80, rows: 24 } as const;
const MAX_DIMENSION = 1000;
const LOGGER = 'main.factory.user_terminal';

/* One tab's pty host. */
export interface ShellHost {
  start(request: PtyStartRequest): void;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  /* What runs in the pty's foreground; 'unknown' when the host doesn't
     answer in time or is gone. */
  foreground(): Promise<PtyHostForeground>;
  /* Hangs the shell up, then ends the host process. */
  stop(): void;
  onMessage(listener: (message: PtyHostMessage) => void): void;
  /* The host process ended, with or without an exit message before. */
  onGone(listener: () => void): void;
}

export type UserTerminalEvent =
  | { readonly type: 'data'; readonly id: string; readonly run: number; readonly chunk: TerminalChunk }
  | { readonly type: 'changed'; readonly list: UserTerminalList }
  | { readonly type: 'show'; readonly id: string };

/* A vendor's own login, as personal-harness-sign-in.ts computes it. */
export interface HarnessLogin {
  readonly harness: PersonalHarness;
  readonly file: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  /* The login ends once it has run this long. */
  readonly timeoutMs: number;
}

/* What a folder's stat found: a folder; 'missing' for no such path or a path
   that isn't a folder; 'unreadable' when the stat couldn't tell, as on
   EACCES or EIO. */
export type FolderCheck = 'folder' | 'missing' | 'unreadable';

export interface UserTerminalDeps {
  /* The active account's data folder. A change ends the old account's shells. */
  accountRoot(): string;
  read(root: string): SavedUserTerminals;
  write(root: string, saved: SavedUserTerminals): void;
  forkHost(): ShellHost;
  parentEnv(): NodeJS.ProcessEnv;
  home(): string;
  newId(): string;
  /* Stats asynchronously, so an unreachable mount never stalls desktop main. */
  checkFolder(folder: string): Promise<FolderCheck>;
  /* Null when `shell` can run, else the exit code a shell gives a command it
     can't run: 127 when there is no such file, 126 when it can't execute. */
  shellStartCode(shell: string): number | null;
  /* The shells /etc/shells lists. */
  listedShells(): readonly string[];
  emit(event: UserTerminalEvent): void;
}

/* The shells /etc/shells lists, in order, each once. */
export function parseEtcShells(text: string): string[] {
  const shells: string[] = [];
  for (const line of text.split('\n')) {
    const shell = line.replace(/#.*/, '').trim();
    if (shell && path.isAbsolute(shell) && !shells.includes(shell)) shells.push(shell);
  }
  return shells;
}

/* The environment a tab's shell starts from. */
export function userTerminalEnv(parent: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(sanitizedParentEnv(shellLaunchEnv(parent)))) {
    if (value !== undefined) env[name] = value;
  }
  env.COLORTERM = 'truecolor';
  if (!env.LANG) env.LANG = platform === 'linux' ? LINUX_FALLBACK_LANG : FALLBACK_LANG;
  return env;
}

/* A settings change names one known setting with a value it takes: a Default
   shell pick names a shell /etc/shells lists, or null for the login shell. */
function settingsChange(change: unknown, listed: readonly string[]): UserTerminalSettingsChange | null {
  if (typeof change !== 'object' || change === null || Array.isArray(change)) return null;
  const entries: Array<[string, unknown]> = Object.entries(change);
  if (entries.length !== 1) return null;
  const [key, value] = entries[0];
  if (key === 'screenReaderMode' && typeof value === 'boolean') return { screenReaderMode: value };
  if (key === 'defaultShell' && (value === null || (typeof value === 'string' && listed.includes(value)))) return { defaultShell: value };
  return null;
}

const IDLE: UserTerminalForeground = { kind: 'idle' };

function dimension(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= MAX_DIMENSION;
}

/* The log event for a pty host error, by the place the host names
   (coding-pty-host.ts). diagnostic() prints no caller text, so the place goes
   in the event, from a fixed set, and the host's reason text stays out. */
function hostErrorEvent(where: string): string {
  switch (where) {
    case 'start': return 'user_terminal_host_start_failed';
    case 'resize': return 'user_terminal_host_resize_failed';
    case 'uncaughtException': return 'user_terminal_host_uncaught_exception';
    case 'unhandledRejection': return 'user_terminal_host_unhandled_rejection';
    default: return 'user_terminal_host_error';
  }
}

type FailedState = Extract<UserTerminalState, { kind: 'failed' }>;

/* A sign-in tab's login. `settle` answers signIn(), and only its first call
   counts. */
interface SignIn {
  readonly login: HarnessLogin;
  settle(signedIn: boolean): void;
}

interface Tab {
  readonly id: string;
  /* Null on a tab that runs a shell. */
  readonly signIn: SignIn | null;
  readonly folder: string;
  shell: string;
  name: string | null;
  restored: boolean;
  /* 0 until the tab's first shell starts. */
  run: number;
  state: UserTerminalState;
  buffer: TerminalBuffer;
  host: ShellHost | null;
}

export class UserTerminals {
  private root: string | null = null;
  private readonly tabs = new Map<string, Tab>();
  /* Saved tabs whose folder was missing or unreadable at load. Saves keep
     them, so a drive that mounts again brings them back at the next launch. */
  private absent: SavedUserTerminal[] = [];
  private settingsSaved: Pick<SavedUserTerminals, 'defaultShell' | 'screenReaderMode'> = { defaultShell: null, screenReaderMode: false };
  private size: { cols: number; rows: number } = { ...DEFAULT_SIZE };
  /* Set at quit: no shell starts after it. */
  private stopped = false;
  /* The load in flight. Calls that overlap while it checks the folders wait
     for it, so the saved file is read and each folder is checked once. */
  private loading: { readonly root: string; readonly done: Promise<void> } | null = null;

  constructor(private readonly deps: UserTerminalDeps) {}

  /* Loads the active account's saved tabs and settings when they aren't
     loaded, ending another account's shells first. Starts no shell. */
  private async load(): Promise<void> {
    if (this.stopped) return;
    const root = this.deps.accountRoot();
    if (root === this.root) return;
    let loading = this.loading;
    if (!loading || loading.root !== root) {
      loading = { root, done: this.loadAccount(root) };
      this.loading = loading;
    }
    try {
      await loading.done;
    } finally {
      if (this.loading === loading) this.loading = null;
    }
    /* The account can have changed again while the folders were checked. */
    return this.load();
  }

  /* One load of `root`'s saved tabs. The saved folders are checked together,
     so one unreachable mount costs one stat's wait. */
  private async loadAccount(root: string): Promise<void> {
    const saved = this.deps.read(root);
    const checks = await Promise.all(saved.tabs.map((entry) => this.deps.checkFolder(entry.folder)));
    /* While the folders were checked, another load can have loaded this
       account, the account can have changed again, or the app quit. */
    if (this.stopped || root === this.root || root !== this.deps.accountRoot()) return;
    if (this.root !== null) this.stopAll();
    this.root = root;
    this.settingsSaved = { defaultShell: saved.defaultShell, screenReaderMode: saved.screenReaderMode };
    saved.tabs.forEach((entry, index) => {
      if (checks[index] === 'folder') this.tabs.set(entry.id, this.newTab(entry, true));
      else this.absent.push(entry);
    });
  }

  /* Whether the loaded tabs belong to the active account. After an account
     switch, the old account's shells end here, on the first call that reaches
     one, and the call is refused. */
  private loadedForActiveAccount(): boolean {
    if (this.root === null) return false;
    if (this.deps.accountRoot() === this.root) return true;
    this.stopAll();
    return false;
  }

  private newTab(entry: SavedUserTerminal, restored: boolean, signIn: SignIn | null = null): Tab {
    return {
      id: entry.id, signIn, folder: entry.folder, shell: entry.shell, name: entry.name, restored,
      run: 0, state: { kind: 'opening' }, buffer: new TerminalBuffer(), host: null,
    };
  }

  /* The tab an IPC call names. */
  private tab(id: unknown): Tab | undefined {
    return typeof id === 'string' ? this.tabs.get(id) : undefined;
  }

  /* Detaches the tab's host before stopping it, so the host's last messages
     read as stale. A login that hasn't answered by then didn't sign in. */
  private releaseHost(tab: Tab): void {
    tab.signIn?.settle(false);
    const host = tab.host;
    tab.host = null;
    host?.stop();
  }

  /* The login shell, or a shell /etc/shells lists. */
  private shellAllowed(shell: string): boolean {
    return shell === userShell(this.deps.parentEnv()) || this.deps.listedShells().includes(shell);
  }

  /* What the tab's pty runs. */
  private program(tab: Tab): Pick<PtyStartRequest, 'cliPath' | 'args' | 'env'> {
    if (tab.signIn) {
      const { file, args, env } = tab.signIn.login;
      return { cliPath: file, args, env };
    }
    return { cliPath: tab.shell, args: ['-l'], env: userTerminalEnv(this.deps.parentEnv()) };
  }

  /* Starts the tab's next run. The run fails with no shell when the shell
     can't run, when the folder is gone, as after a worktree's removal or a
     drive's eject since the list loaded, when the folder can't be read, or
     when the host can't fork. */
  private async start(tab: Tab): Promise<void> {
    if (!tab.signIn && !this.shellAllowed(tab.shell)) tab.shell = this.shellForNewTab();
    tab.run += 1;
    tab.buffer = new TerminalBuffer();
    tab.state = { kind: 'opening' };
    const run = tab.run;
    const code = this.deps.shellStartCode(tab.shell);
    if (code !== null) return this.failStart(tab, { kind: 'failed', exitCode: code });
    const folder = await this.deps.checkFolder(tab.folder);
    /* A close, an account switch or the quit while the folder was checked
       took the tab away. The time limit or a new document in the window ends
       a login and keeps its tab, so the tab is no longer opening. */
    if (this.tabs.get(tab.id) !== tab || tab.run !== run || tab.state.kind !== 'opening') return;
    /* An account switch that no call has seen yet ends this account's
       shells here, before this one starts. */
    if (!this.loadedForActiveAccount()) return;
    if (folder === 'missing') return this.failStart(tab, { kind: 'failed', exitCode: null, missingFolder: true });
    /* A folder the stat can't read, as after the user revokes the app's
       access to it, may still be there, and the shell couldn't start in it
       either. The run fails with no shell, marked so the tab says the app
       can't read the folder rather than call it missing or blame the shell. */
    if (folder === 'unreadable') {
      diagnostic(LOGGER, 'WARNING', 'user_terminal_folder_unreadable');
      return this.failStart(tab, { kind: 'failed', exitCode: null, unreadableFolder: true });
    }
    let host: ShellHost;
    try {
      host = this.deps.forkHost();
    } catch (error) {
      diagnostic(LOGGER, 'WARNING', 'user_terminal_host_fork_failed', error);
      return this.failStart(tab, { kind: 'failed', exitCode: null });
    }
    tab.host = host;
    const current = () => this.tabs.get(tab.id) === tab && tab.run === run && tab.host === host;
    host.onMessage((message) => {
      if (message.type === 'error') diagnostic(LOGGER, 'WARNING', hostErrorEvent(message.where));
      if (!current()) return;
      if (message.type === 'data') {
        const chunk = tab.buffer.append(message.data);
        if (!chunk) return;
        if (tab.state.kind === 'opening') {
          tab.state = { kind: 'running' };
          this.changed();
        }
        this.deps.emit({ type: 'data', id: tab.id, run, chunk });
      } else if (message.type === 'exit') {
        this.end(tab, message.exitCode, message.signal);
      } else if (message.type === 'error' && (message.where === 'start' || (tab.state.kind === 'opening' && message.where !== 'resize'))) {
        /* A failed start, or another error before the shell printed, ends the
           run. A resize error comes only from a pty that is closing, so it
           leaves the run to the exit that follows, which carries the code. */
        this.end(tab, null);
      }
    });
    host.onGone(() => {
      if (!current()) return;
      diagnostic(LOGGER, 'WARNING', 'user_terminal_host_gone');
      this.end(tab, null);
    });
    host.start({ ...this.program(tab), cwd: tab.folder, cols: this.size.cols, rows: this.size.rows });
  }

  /* Ends a run that started no shell, and tells the window, which may have
     drawn the run as opening while the folder was checked. */
  private failStart(tab: Tab, state: FailedState): void {
    tab.signIn?.settle(false);
    tab.state = state;
    tab.buffer.finish(state.exitCode);
    this.changed();
  }

  /* A shell that ended before it printed anything failed to start, and so did
     a login, unless it signed in. `signal` is set when a signal ended the
     program, and the exit code then reads 0, so it is no sign-in. */
  private end(tab: Tab, exitCode: number | null, signal?: number): void {
    if (tab.state.kind === 'exited' || tab.state.kind === 'failed') return;
    const signedIn = tab.signIn !== null && exitCode === 0 && signal === undefined;
    tab.signIn?.settle(signedIn);
    const ending = signal === undefined ? { exitCode } : { exitCode, signal };
    tab.state = tab.state.kind === 'running' || signedIn ? { kind: 'exited', ...ending } : { kind: 'failed', ...ending };
    tab.buffer.finish(exitCode);
    this.releaseHost(tab);
    this.changed();
  }

  private snapshot(tab: Tab): UserTerminalTab {
    return {
      id: tab.id, run: tab.run, folder: tab.folder, shell: tab.shell, name: tab.name, restored: tab.restored, state: tab.state,
      ...(tab.signIn && { signIn: tab.signIn.login.harness }),
    };
  }

  private listNow(): UserTerminalList {
    return { tabs: [...this.tabs.values()].map((tab) => this.snapshot(tab)), home: this.deps.home() };
  }

  private changed(): void {
    this.deps.emit({ type: 'changed', list: this.listNow() });
  }

  /* A failed save leaves the change in place for this run and is logged; the
     next save writes it. */
  private save(): void {
    if (this.root === null) return;
    try {
      this.deps.write(this.root, {
        tabs: [
          ...[...this.tabs.values()].filter((tab) => !tab.signIn).map(({ id, folder, shell, name }) => ({ id, folder, shell, name })),
          ...this.absent,
        ],
        ...this.settingsSaved,
      });
    } catch (error) {
      diagnostic(LOGGER, 'WARNING', 'user_terminal_save_failed', error);
    }
  }

  private shellForNewTab(): string {
    const picked = this.settingsSaved.defaultShell;
    return picked && this.deps.listedShells().includes(picked) ? picked : userShell(this.deps.parentEnv());
  }

  /* The account's tabs, after starting each restored tab's first shell. */
  async list(): Promise<UserTerminalList | null> {
    if (this.stopped) return null;
    await this.load();
    const starts: Array<Promise<void>> = [];
    for (const tab of this.tabs.values()) {
      if (tab.run === 0) starts.push(this.start(tab));
    }
    await Promise.all(starts);
    return this.listNow();
  }

  /* How many saved tabs came back from the last quit, or null when the saved
     list can't be read or the app quits first. Starts no shell. */
  async restoredCount(): Promise<number | null> {
    if (this.stopped) return null;
    try {
      await this.load();
    } catch (error) {
      diagnostic(LOGGER, 'WARNING', 'user_terminal_read_failed', error);
      return null;
    }
    if (this.stopped) return null;
    return [...this.tabs.values()].filter((tab) => tab.restored).length;
  }

  /* Opens a tab in `folder`, an existing folder's absolute path that the
     stat can read. */
  async open(folder: unknown): Promise<UserTerminalTab | null> {
    if (this.stopped || typeof folder !== 'string' || !path.isAbsolute(folder)) return null;
    const normalized = path.normalize(folder);
    if ((await this.deps.checkFolder(normalized)) !== 'folder') return null;
    await this.load();
    if (this.stopped) return null;
    const tab = this.newTab({ id: this.deps.newId(), folder: normalized, shell: this.shellForNewTab(), name: null }, false);
    this.tabs.set(tab.id, tab);
    await this.start(tab);
    if (this.tabs.get(tab.id) !== tab) return null;
    this.save();
    this.changed();
    return this.snapshot(tab);
  }

  /* Opens a tab in the home folder that runs a vendor's own login, and shows
     it. Answers true only when the login exits 0, and false when it ends any
     other way: another exit, a close, the time limit, a new document in the
     window, an account switch or the quit. */
  async signIn(login: HarnessLogin): Promise<boolean> {
    if (this.stopped) return false;
    await this.load();
    if (this.stopped) return false;
    return new Promise<boolean>((resolve, reject) => {
      const timer = setTimeout(() => this.end(tab, null), login.timeoutMs);
      const settle = (signedIn: boolean) => {
        clearTimeout(timer);
        resolve(signedIn);
      };
      const tab = this.newTab({ id: this.deps.newId(), folder: this.deps.home(), shell: login.file, name: null }, false, { login, settle });
      this.tabs.set(tab.id, tab);
      this.start(tab).catch(reject);
      this.changed();
      this.deps.emit({ type: 'show', id: tab.id });
    });
  }

  /* Shows the tab of the harness's login while it runs. */
  showSignIn(harness: PersonalHarness): void {
    if (!this.loadedForActiveAccount()) return;
    const tab = this.runningSignIns().find((each) => each.signIn?.login.harness === harness);
    if (tab) this.deps.emit({ type: 'show', id: tab.id });
  }

  /* Ends each login that still runs and keeps its tab, as when the window
     whose click waits for it loads a new document. */
  endSignIns(): void {
    for (const tab of this.runningSignIns()) this.end(tab, null);
  }

  private runningSignIns(): Tab[] {
    return [...this.tabs.values()].filter((tab) => tab.signIn && (tab.state.kind === 'opening' || tab.state.kind === 'running'));
  }

  /* Starts a fresh shell in a tab whose shell ended. A login never runs
     again in its tab. */
  async restart(id: unknown): Promise<UserTerminalTab | null> {
    if (this.stopped) return null;
    await this.load();
    const tab = this.tab(id);
    if (!tab || tab.signIn || (tab.state.kind !== 'exited' && tab.state.kind !== 'failed')) return null;
    tab.restored = false;
    await this.start(tab);
    if (this.tabs.get(tab.id) !== tab) return null;
    this.changed();
    return this.snapshot(tab);
  }

  async close(id: unknown): Promise<boolean> {
    await this.load();
    const tab = this.tab(id);
    if (!tab) return false;
    this.tabs.delete(tab.id);
    this.releaseHost(tab);
    this.save();
    this.changed();
    return true;
  }

  async rename(id: unknown, name: unknown): Promise<UserTerminalTab | null> {
    await this.load();
    const tab = this.tab(id);
    const next = userTerminalName(name);
    if (!tab || next === undefined) return null;
    tab.name = next;
    this.save();
    this.changed();
    return this.snapshot(tab);
  }

  /* What the tab's shell runs in the foreground. A tab with no running shell
     is idle. A 'leader' answer is idle when its name is the tab's shell or a
     shell /etc/shells lists, as a profile's `exec fish` is, and any other
     leader, such as `exec ssh bastion`, runs a program. A login leads its own
     tab and is always a program, even one a shell script starts. */
  async foreground(id: unknown): Promise<UserTerminalForeground> {
    if (!this.loadedForActiveAccount()) return IDLE;
    const tab = this.tab(id);
    if (!tab?.host || tab.state.kind === 'exited' || tab.state.kind === 'failed') return IDLE;
    const answer = await tab.host.foreground();
    if (answer.kind !== 'leader') return answer;
    const name = path.basename(answer.name);
    const shells = [tab.shell, ...this.deps.listedShells()].map((shell) => path.basename(shell));
    return !tab.signIn && shells.includes(name) ? IDLE : { kind: 'program', name: answer.command || answer.name };
  }

  /* How many tabs run a job now, for the relaunch confirm: a live run whose
     close check would ask, because a program holds its pty or the host
     didn't say. The checks run together. */
  async jobCount(): Promise<number> {
    const answers = await Promise.all([...this.tabs.keys()].map((id) => this.foreground(id)));
    return answers.filter((answer) => answer.kind === 'program' || answer.kind === 'unknown').length;
  }

  page(id: unknown, run: unknown, after: unknown): TerminalPage | null {
    if (!this.loadedForActiveAccount()) return null;
    const tab = this.tab(id);
    if (!tab || tab.run !== run) return null;
    return tab.buffer.page(typeof after === 'number' && Number.isSafeInteger(after) && after > 0 ? after : 0);
  }

  /* Input and resizes run per keystroke, so they skip the account read; the
     main window's reload after an account switch ends the old shells. */
  write(id: unknown, data: unknown): void {
    if (this.root === null) return;
    const tab = this.tab(id);
    if (tab?.host && typeof data === 'string') tab.host.write(data);
  }

  resize(id: unknown, cols: unknown, rows: unknown): void {
    if (this.root === null) return;
    const tab = this.tab(id);
    if (!tab || !dimension(cols) || !dimension(rows)) return;
    this.size = { cols, rows };
    tab.host?.resize(cols, rows);
  }

  /* The Terminal settings. Starts no shell. */
  async settings(): Promise<UserTerminalSettings> {
    await this.load();
    const listed = this.deps.listedShells();
    const picked = this.settingsSaved.defaultShell;
    return {
      loginShell: userShell(this.deps.parentEnv()),
      shells: listed,
      defaultShell: picked && listed.includes(picked) ? picked : null,
      screenReaderMode: this.settingsSaved.screenReaderMode,
    };
  }

  /* Open tabs keep their shell. */
  async changeSettings(change: unknown): Promise<UserTerminalSettings | null> {
    await this.load();
    const parsed = settingsChange(change, this.deps.listedShells());
    if (!parsed) return null;
    this.settingsSaved = { ...this.settingsSaved, ...parsed };
    this.save();
    return this.settings();
  }

  /* Ends every shell, keeping the saved list for the next load, and tells the
     window the list is empty. */
  stopAll(): void {
    for (const tab of this.tabs.values()) this.releaseHost(tab);
    this.tabs.clear();
    this.absent = [];
    this.root = null;
    this.changed();
  }

  /* Ends the shells when the active account is no longer the one whose tabs
     are loaded, as after an account switch. */
  endIfAccountChanged(): void {
    this.loadedForActiveAccount();
  }

  /* Ends every shell at quit. From then on no call starts a shell. */
  quit(): void {
    this.stopped = true;
    this.stopAll();
  }
}
