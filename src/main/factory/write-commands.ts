/*
 * The git commands that push, and the words an agent can put before git or
 * gh, for a Codex tab's prefix rules (codex-rules.ts) and its shell check
 * (codex-shell-check.ts). gh's writes are GH_ASK_GROUPS and
 * GH_WRITE_COMMANDS in ask-rules.ts, which Claude Code's rules share.
 */

/* git's subcommands that push. */
export const GIT_PUSH_COMMANDS: readonly string[] = ['push', 'send-pack', 'http-push'];
/* git subtree's own subcommand that pushes. */
export const GIT_SUBTREE_PUSH: readonly string[] = ['subtree', 'push'];

/* git's options before the subcommand that take no value and still run it,
   from git 2.54's `git help git`. */
export const GIT_PLAIN_OPTIONS: readonly string[] = [
  '-p', '--paginate', '-P', '--no-pager', '--bare', '--no-replace-objects', '--no-lazy-fetch', '--no-optional-locks',
  '--no-advice', '--literal-pathspecs', '--glob-pathspecs', '--noglob-pathspecs', '--icase-pathspecs',
];
/* git's options before the subcommand that name a folder, as two words. */
export const GIT_FOLDER_OPTIONS: readonly string[] = ['-C', '--git-dir', '--work-tree'];
/* Every option before the subcommand that git 2.54 reads with its value as
   the next word. A long one can also take its value in the same word
   (`--git-dir=.git`). */
export const GIT_VALUE_OPTIONS: readonly string[] = [...GIT_FOLDER_OPTIONS, '-c', '--namespace', '--config-env', '--attr-source'];

/* gh's flag that names the repository a command works on. */
export const GH_REPOSITORY_FLAGS: readonly string[] = ['-R', '--repo'];

/* A command that runs the command after its own options and operands. */
export interface CommandWrapper {
  /* Options that take the next word as their value, as `-u bot`. A joined
     value (`-ubot`, `--user=bot`) is one word. */
  readonly valueOptions: readonly string[];
  /* The words between its options and the command, as timeout's duration. */
  readonly operands: number;
  /* Whether it takes `NAME=value` words before the command. */
  readonly assignments: boolean;
  /* Options whose value is a command line it splits and runs, as
     `env -S 'git push'`. */
  readonly splitOptions: readonly string[];
  /* Options among valueOptions whose value is the folder the command runs
     in, as GNU `env -C <folder>`. */
  readonly folderOptions: readonly string[];
}

function wrapper(valueOptions: readonly string[], form: Partial<Omit<CommandWrapper, 'valueOptions'>> = {}): CommandWrapper {
  return { valueOptions, operands: 0, assignments: false, splitOptions: [], folderOptions: [], ...form };
}

/* The wrappers the rules name bare, each able to run the command right
   after it. */
export const COMMAND_WRAPPERS: readonly string[] = ['env', 'command', 'nice', 'nohup', 'sudo', 'xargs', 'time', 'exec'];

/* Every wrapper the shell check reads through, from each command's macOS
   and GNU manual pages, and bash's and zsh's precommands: `builtin`, and
   zsh's `-`, which runs the command with a `-` before its name. */
export const COMMAND_WRAPPER_FORMS: ReadonlyMap<string, CommandWrapper> = new Map([
  ['env', wrapper(['-u', '--unset', '-C', '--chdir', '-P'], {
    assignments: true, splitOptions: ['-S', '--split-string'], folderOptions: ['-C', '--chdir'],
  })],
  ['command', wrapper([])],
  ['builtin', wrapper([])],
  ['-', wrapper([])],
  ['nice', wrapper(['-n', '--adjustment'])],
  ['nohup', wrapper([])],
  ['sudo', wrapper([
    '-u', '--user', '-g', '--group', '-h', '--host', '-p', '--prompt', '-C', '--close-from', '-D', '--chdir',
    '-r', '--role', '-t', '--type', '-T', '--command-timeout', '-U', '--other-user', '-R', '--chroot',
  ], { assignments: true, folderOptions: ['-D', '--chdir'] })],
  ['xargs', wrapper([
    '-I', '-J', '-L', '-n', '-P', '-s', '-E', '-R', '-S', '-a', '-d',
    '--arg-file', '--delimiter', '--max-args', '--max-procs', '--max-chars', '--max-lines',
  ])],
  ['time', wrapper(['-o', '--output', '-f', '--format'])],
  ['exec', wrapper(['-a'])],
  ['timeout', wrapper(['-s', '--signal', '-k', '--kill-after'], { operands: 1 })],
  ['gtimeout', wrapper(['-s', '--signal', '-k', '--kill-after'], { operands: 1 })],
  ['arch', wrapper(['-arch', '-d', '-e'])],
  ['caffeinate', wrapper(['-t', '-w'])],
  ['stdbuf', wrapper(['-i', '-o', '-e', '--input', '--output', '--error'])],
  ['doas', wrapper(['-C', '-u'])],
  ['setsid', wrapper([])],
  ['unbuffer', wrapper([])],
]);

/* Shells whose `-c` script or input the shell check reads as a command. */
export const SHELLS: readonly string[] = ['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish'];
