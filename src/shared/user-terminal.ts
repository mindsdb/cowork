/*
 * The user's own terminal tabs: desktop main runs each tab's login shell in a
 * pty host of its own (src/main/factory/user-terminal.ts), and the window
 * reads and drives the tabs over IPC through this bridge. The start call takes
 * a folder and nothing else, so no caller can name a command, a shell or an
 * environment variable. Off a Mac, desktop main also opens a tab here for a
 * vendor's own login, and the window learns only which tab to show.
 */

import type { PersonalHarness } from './factory-cli';
import type { TerminalChunk, TerminalPage } from './factory-launch';

/* The longest name a rename keeps. */
export const USER_TERMINAL_NAME_MAX_CHARS = 48;

export type UserTerminalState =
  | { readonly kind: 'opening' }
  | { readonly kind: 'running' }
  /* The shell printed and then ended. `signal` is set when a signal ended it,
     and the exit code then reads 0. */
  | { readonly kind: 'exited'; readonly exitCode: number | null; readonly signal?: number }
  /* The shell ended before it printed anything, or never started.
     `missingFolder` is set when the tab's folder wasn't there at the start,
     and `unreadableFolder` when the app couldn't read it, so no shell ran. */
  | {
    readonly kind: 'failed';
    readonly exitCode: number | null;
    readonly signal?: number;
    readonly missingFolder?: true;
    readonly unreadableFolder?: true;
  };

export interface UserTerminalTab {
  readonly id: string;
  /* Counts the tab's shells. A Restart starts the next run on an empty buffer. */
  readonly run: number;
  readonly folder: string;
  /* The shell's path. A tab keeps its shell across a Restart and a relaunch. */
  readonly shell: string;
  /* The user's name for the tab, or null for "shell · folder". */
  readonly name: string | null;
  /* The tab came back from the last launch, so its view says earlier output
     isn't kept. */
  readonly restored: boolean;
  /* Set on a tab that runs a vendor's own login instead of a shell. The tab
     names itself for it, and it never restarts and isn't saved. */
  readonly signIn?: PersonalHarness;
  readonly state: UserTerminalState;
}

export interface UserTerminalList {
  readonly tabs: readonly UserTerminalTab[];
  /* The user's home folder, for the folder menu's Home entry and the "~" label. */
  readonly home: string;
}

export interface UserTerminalSettings {
  /* The shell a new tab starts when no other is picked: userShell() in
     src/main/factory/user-shell.ts. */
  readonly loginShell: string;
  /* The shells /etc/shells lists, the only ones a pick may name. */
  readonly shells: readonly string[];
  /* The picked shell, or null for the login shell. */
  readonly defaultShell: string | null;
  readonly screenReaderMode: boolean;
}

/* What runs in a tab's pty in the foreground, for the close check. 'idle'
   when the shell itself holds the pty, 'program' when the shell runs a job
   there, and 'unknown' when the pty host didn't say in time. A program's
   `name` is its command line, with each absolute path in it shortened to its
   last part and the line cut to 40 characters, or its process name when the
   command line can't be read in time. */
export type UserTerminalForeground = { kind: 'idle' } | { kind: 'program'; name: string } | { kind: 'unknown' };

/* The pty host's answer to the close check. 'leader' means the shell's own
   process group holds the pty: the shell itself, or a program the shell
   `exec`ed into, which keeps the shell's pid. `name` is the pty's process
   name, and `command` its command line as the program answer cuts it, so
   desktop main can tell the two apart and name the program. */
export type PtyHostForeground =
  | UserTerminalForeground
  | { kind: 'leader'; name: string; command: string };

export type UserTerminalSettingsChange =
  | { readonly defaultShell: string | null }
  | { readonly screenReaderMode: boolean };

/* The preload's `userTerminal` member (preload.ts). The renderer reaches it
   only through platform/host.ts. */
export interface UserTerminalBridge {
  /* The account's tabs. A read starts the shell of each saved tab that came
     back from the last quit and hasn't started yet. */
  list(): Promise<UserTerminalList | null>;
  /* How many saved tabs came back from the last quit, without starting any
     shell, or null when the saved list can't be read. */
  restoredCount(): Promise<number | null>;
  open(folder: string): Promise<UserTerminalTab | null>;
  restart(id: string): Promise<UserTerminalTab | null>;
  close(id: string): Promise<boolean>;
  rename(id: string, name: string | null): Promise<UserTerminalTab | null>;
  /* What the tab's shell runs in the foreground. */
  foreground(id: string): Promise<UserTerminalForeground>;
  page(id: string, run: number, after: number): Promise<TerminalPage | null>;
  write(id: string, data: string): void;
  resize(id: string, cols: number, rows: number): void;
  chooseFolder(): Promise<string | null>;
  settings(): Promise<UserTerminalSettings | null>;
  changeSettings(change: UserTerminalSettingsChange): Promise<UserTerminalSettings | null>;
  /* Whether the window shows the Terminal, which shows View › Terminal. */
  setAvailable(available: boolean): void;
  /* Each returns its unsubscribe. */
  onData(callback: (id: string, run: number, chunk: TerminalChunk) => void): () => void;
  onChanged(callback: (list: UserTerminalList) => void): () => void;
  /* View › Terminal was picked, or its key was pressed in the in-app browser. */
  onToggle(callback: () => void): () => void;
  /* The new tab key was pressed in the in-app browser, whose keys the window's own key
     handler never sees. */
  onNewTab(callback: () => void): () => void;
  /* Desktop main opened a tab, or asks for it again, so the panel shows it.
     Absent on an older preload. */
  onShowTab?(callback: (id: string) => void): () => void;
  /* Gives the main window's page the keyboard, which the in-app browser's
     page can hold while the window's own elements look focused. Called
     before the panel focuses a terminal for a chord the browser forwarded or
     a View menu pick. */
  focusWindow(): void;
}
