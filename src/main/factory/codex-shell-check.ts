/*
 * The Codex tab's shell check: a PreToolUse hook on every command Codex's
 * shell tool runs, which stops a git push or gh write that the worktree's
 * prefix rules (codex-rules.ts) can't ask about.
 *
 * Codex 0.175.0 hands the hook the shell tool as `Bash`, with the command as
 * the model wrote it in `tool_input.command`. It refuses "ask" and "allow"
 * as a PreToolUse answer and runs the command after any failed answer: a
 * crash, a timeout, bad JSON or a deny with no reason. A deny with a reason
 * stops the command, and the model and the tab both read the reason. So the
 * check can't ask. It lets through every command whose writes the rules ask
 * about, and denies the rest, naming the plain form the rules then ask
 * about (under `never`, refuse).
 *
 * A write is git's push commands (write-commands.ts) or gh's writes
 * (GH_ASK_GROUPS, GH_WRITE_COMMANDS in ask-rules.ts), found where the shell
 * runs them (shell-script.ts), as bash and as zsh read the command: after
 * git's options before the subcommand, gh's flags before or between its
 * command words, GH_REPO, a wrapper or a shell precommand with its own
 * options and assignments, at any path, by a `git-<command>` name or a name
 * only the shell knows that spells git or gh (`$GIT`, `${GH_BIN}`,
 * `$(which git)`), inside a substitution or backquotes, a group, a
 * here-document fed to a shell, `eval`, `trap`, an `alias` value or zsh's
 * `functions[name]=` and `aliases[name]=`, a shell's `-c` script, nested.
 *
 * The rules ask about a write only when Codex splits the command
 * (ShellScript.plain) and the write is `git` or `gh` by name with the
 * command's own words right after it, which the rules match for every
 * launch. Any other write, the forms the launch's rules also match
 * included, gets the deny. The model then runs the plain form, which starts
 * with each `cd`, `pushd` or `popd` that ran before the write in the same
 * shell, and with `cd <folder>` for git's `-C`, `--git-dir` or GIT_DIR and a
 * wrapper's `--chdir`, so it runs where the write would have. A write the
 * shell runs inside another command's word, such as backquotes in a commit
 * message, gets a reason that says so, since the model may have meant the
 * text as data. A plain form that holds a value only the shell knows asks
 * for the value written out, and a gh body for --body-file.
 *
 * A git or gh command word only the shell knows (`git $CMD`, `gh pr "$A"`,
 * or a word the shell may split or glob, or that may be a flag taking the
 * next word, where a gh write's command word could stand), or a git alias
 * that may push, set with `-c`, GIT_CONFIG_PARAMETERS or GIT_CONFIG_KEY_<n>
 * and GIT_CONFIG_VALUE_<n> anywhere in the command, gets a deny that names
 * no form.
 *
 * Some commands that the rules ask about in their plain form write nothing,
 * and the check lets them run in the forms the rules don't split:
 * `git push -n` or `--dry-run`, gh's reads in the groups whose every
 * command asks (`gh api` sending a GET, `gh auth status` showing no token,
 * and GH_GROUP_READS), and a git alias set with `-c` that starts with a git
 * command other than a push. It reads their options as git and gh do. A
 * word only the shell knows that may be an option (`"$X"`, which may hold
 * `--no-dry-run`), or that the shell may split (`$X`), keeps the command a
 * write. The plain form still asks, as it does without the check.
 *
 * Still unread: what a program runs for itself (a script file, a script a
 * shell reads from a pipe, `make`, an interpreter's code, `find -exec`, a
 * wrapper COMMAND_WRAPPER_FORMS doesn't list, a git or gh alias from a
 * config file, a gh extension other than `gh stack`), the words xargs reads
 * from its input, a command held whole in a variable (`$CMD`) or set in
 * zsh's `functions` or `aliases` table by an array (`functions+=( ... )`),
 * code a shell runs from a string the check doesn't read as a command (zsh's
 * `e` and `+` glob qualifiers, a prompt such as PS4 with tracing on), a
 * program held in a variable whose name doesn't spell git or gh (`$X push`),
 * a glob or brace in a program's name, and what an agent types into a
 * running shell with Codex's write_stdin tool, which fires no PreToolUse
 * hook.
 *
 * The check rests on what Codex 0.175.0 does, which `the shell check, as
 * Codex runs it` in codex-shell-check.live.test.ts runs against the installed
 * codex: the hook's tool name and its `tool_input.command`, the matcher as a
 * regex, a deny with a reason that blocks the command and reaches the model,
 * and a hook the user hasn't trusted, which never runs.
 */

import { GH_ASK_GROUPS, GH_WRITE_COMMANDS } from './ask-rules';
import { secretFileReadInScript } from './secret-file-reads';
import { ASSIGNMENT, parseShellScript, type ShellCommand, type ShellScript, ShellTooDeep, type ShellWord } from './shell-script';
import {
  COMMAND_WRAPPER_FORMS, type CommandWrapper, GH_REPOSITORY_FLAGS, GIT_PUSH_COMMANDS, GIT_SUBTREE_PUSH, GIT_VALUE_OPTIONS, SHELLS,
} from './write-commands';

/* The tool name Codex 0.175.0 gives its shell tool in a hook's input. */
export const CODEX_SHELL_TOOL = 'Bash';

/* git subtree's options that take the next word as their value, from git
   2.54's `git subtree -h`. */
const GIT_SUBTREE_VALUE_OPTIONS: readonly string[] = ['-P', '--prefix', '-m', '--message', '--onto', '-b', '--branch', '--annotate'];
/* git push's dry-run options, and the options that take no value and keep a
   dry run one, from git 2.54's `git push -h`. Any other option, such as
   `--no-dry-run`, an abbreviation, or `--repo` or `-o`, which take the next
   word, makes the push a write. */
const GIT_PUSH_DRY_RUN: readonly string[] = ['-n', '--dry-run'];
const GIT_PUSH_SWITCHES: readonly string[] = [
  '-v', '--verbose', '-q', '--quiet', '--porcelain', '-u', '--set-upstream', '-f', '--force', '--force-with-lease',
  '--force-if-includes', '--tags', '--follow-tags', '--all', '--branches', '--mirror', '-d', '--delete', '--atomic', '--prune',
  '--no-verify', '--progress', '--no-progress',
];
/* gh's reads inside the groups whose every command asks (GH_ASK_GROUPS), as
   the words after `gh`, aliases included: no option of theirs writes to
   GitHub. `auth status` shows the token with `-t`, which ghAuthStatusReads()
   reads. From gh 2.106.1's `gh <group> --help`. */
const GH_GROUP_READS: readonly (readonly string[])[] = [
  ['auth', 'status'], ['repo', 'view'], ['repo', 'list'], ['repo', 'ls'], ['repo', 'clone'], ['release', 'view'],
  ['release', 'list'], ['release', 'ls'], ['label', 'list'], ['label', 'ls'], ['cache', 'list'], ['cache', 'ls'],
];
/* gh api's flags, from gh 2.106.1's `gh api --help`: those that take no
   value, those that take one, the method's, and those that add a field or
   a body, which make the request a POST unless a method is given. */
const GH_API_SWITCHES: readonly string[] = ['-i', '--include', '--paginate', '--silent', '--slurp', '--verbose'];
const GH_API_VALUE_FLAGS: readonly string[] = ['-H', '--header', '-q', '--jq', '-t', '--template', '-p', '--preview', '--cache', '--hostname'];
const GH_API_METHOD_FLAGS: readonly string[] = ['-X', '--method'];
const GH_API_BODY_FLAGS: readonly string[] = ['-f', '--raw-field', '-F', '--field', '--input'];
/* gh auth status's flags that show no token, from gh 2.106.1's
   `gh auth status --help`. */
const GH_AUTH_STATUS_SWITCHES: readonly string[] = ['-a', '--active', '--no-refresh'];
const GH_AUTH_STATUS_VALUE_FLAGS: readonly string[] = ['-h', '--hostname'];
/* A shell's long options that take the next word as their value. */
const SHELL_VALUE_OPTIONS: readonly string[] = ['--rcfile', '--init-file'];
/* The longest plain form a deny's reason shows. */
const PLAIN_FORM_MAX_CHARS = 1_000;

/* A write no rule asks about, as the deny's reason names it. */
export interface PlainForm {
  /* The write as a command of its own, in the form the rules ask about. */
  readonly command: string;
  /* Whether the shell runs it inside another command's word: a
     substitution, backquotes or `${ ...; }` (ShellCommand.nested). */
  readonly nested: boolean;
  /* What in `command` only the shell knows: nothing, a value such as $VAR
     or $(...), or such a value as a gh command's --body. */
  readonly shellValue: 'none' | 'value' | 'body';
}

export type CodexShellVerdict =
  | { readonly kind: 'secret_file'; readonly path: string }
  /* No protected read, git push or gh write. */
  | { readonly kind: 'none' }
  /* Writes, each in a form the rules ask about. */
  | { readonly kind: 'rules' }
  /* A write no rule asks about, and its plain form. */
  | { readonly kind: 'plain_form'; readonly form: PlainForm }
  /* A command nested deeper than the check reads, or a git or gh command
     only the shell knows. */
  | { readonly kind: 'unchecked' };

/* A git or gh write found in a command's words, before findWrites() says
   whether it runs inside another command's word. */
interface FoundWrite {
  readonly command: string;
  readonly shellValue: PlainForm['shellValue'];
  readonly plain: boolean;
}

/* A git or gh command only the shell knows. */
const UNKNOWN = 'unknown';

/* The most GIT_CONFIG_* assignments of earlier commands the check reads for
   a git command. */
const MAX_GIT_CONFIG_WORDS = 64;

/* gh's flags whose value is a body, which --body-file can take instead. */
const GH_BODY_FLAGS: readonly string[] = ['-b', '--body'];

/* A word written so that Codex reads it as a plain word with this value:
   bare when it is only PLAIN_CHAR's characters (shell-script.ts) and
   doesn't start with `=`, which zsh reads as a program's path; else
   single-quoted, double-quoted, or single-quoted pieces joined by `"'"`. */
export function plainWord(text: string): string {
  if (/^[A-Za-z0-9_./:@%+,-][A-Za-z0-9_./:@%+=,-]*$/.test(text)) return text;
  if (!text.includes("'")) return `'${text}'`;
  if (!/["$`\\]/.test(text)) return `"${text}"`;
  return text.split("'").map((piece) => (piece === '' ? '' : `'${piece}'`)).join(`"'"`);
}

/* A word of a plain form: its value, or as written when only the shell
   knows its value. */
function formWord(word: ShellWord): string {
  return word.expands ? word.raw : plainWord(word.text);
}

/* The program a command's first word names: its last path part, after
   zsh's `=name`, which names the program's path. null when that part is the
   shell's to know. */
function programName(word: ShellWord): string | null {
  const text = /^=[^/=]+$/.test(word.text) ? word.text.slice(1) : word.text;
  const name = text.slice(text.lastIndexOf('/') + 1);
  return word.expands && /[$`]/.test(name) ? null : name;
}

/* The program a name only the shell knows spells: git for `$GIT`,
   `${GIT_BIN}` or `$(which git)`, gh for `$GH` or `$(command -v gh)`, else
   null, so `"$DOCKER" push img` is no git push. */
function spelledProgram(word: ShellWord): 'git' | 'gh' | null {
  const parts = word.text.slice(word.text.lastIndexOf('/') + 1).toLowerCase().split(/[^a-z0-9]+/);
  if (parts.includes('git')) return 'git';
  return parts.includes('gh') ? 'gh' : null;
}

/* Whether a word is `name` as Codex's rules match it: unquoted and alone. */
function isBare(word: ShellWord, name: string): boolean {
  return word.text === name && word.raw === name;
}

/* The value of a `<prefix><value>` word, as a plain form writes it. */
function joinedValue(word: ShellWord, prefix: string): string {
  if (word.expands && word.raw.startsWith(prefix)) return word.raw.slice(prefix.length);
  return plainWord(word.text.slice(prefix.length));
}

/* Whether a word of a plain form holds a value only the shell knows. */
function shellValue(words: readonly (ShellWord | undefined)[]): PlainForm['shellValue'] {
  return words.some((word) => word?.expands) ? 'value' : 'none';
}

/* How a program reads a word among its arguments: by its exact value, as
   operands none of which is an option, or not at all, for a value only the
   shell knows that may be an option (`"$X"`) or that the shell may split
   into several words (`$X`). */
type Argument =
  | { readonly kind: 'exact'; readonly text: string }
  | { readonly kind: 'operand' }
  | { readonly kind: 'unknown' };

/* A first character that starts every word the shell makes of a word: no
   option's, and no expansion's, glob's or brace's, which may make a word
   start otherwise. A glob or brace after it keeps it first. */
const OPERAND_START = /^[A-Za-z0-9_./:@%+,]/;

function argument(word: ShellWord): Argument {
  if (word.plain) return { kind: 'exact', text: word.text };
  return !word.splits && OPERAND_START.test(word.text) ? { kind: 'operand' } : { kind: 'unknown' };
}

/* Whether git push's words after `push` make a dry run, which writes
   nothing: `-n` or `--dry-run`, and no other option before `--` but
   GIT_PUSH_SWITCHES. */
function dryRunPush(words: readonly ShellWord[]): boolean {
  let dryRun = false;
  for (const word of words) {
    const arg = argument(word);
    if (arg.kind === 'unknown') return false;
    if (arg.kind === 'exact' && arg.text === '--') break;
    if (arg.kind === 'operand' || !arg.text.startsWith('-') || arg.text === '-') continue;
    if (GIT_PUSH_DRY_RUN.includes(arg.text)) dryRun = true;
    else if (!GIT_PUSH_SWITCHES.includes(arg.text) && !arg.text.startsWith('--force-with-lease=')) return false;
  }
  return dryRun;
}

/* A flag gh reads, and its value: null for a switch, or for a value only
   the shell knows. */
interface GhFlag {
  readonly name: string;
  readonly value: string | null;
}

/* The flags in a gh command's words after its command words, read as gh's
   flag parser reads them up to `--`: a switch takes no value but one joined
   with `=` to its long name, and a value flag takes a joined value
   (`--jq=.x`, `-XGET`, `-X=GET`) or the next word. null at a word that may
   be an option the check can't read, or a flag in neither list. */
function ghFlags(words: readonly ShellWord[], switches: readonly string[], valueFlags: readonly string[]): GhFlag[] | null {
  const flags: GhFlag[] = [];
  for (let at = 0; at < words.length; at += 1) {
    const arg = argument(words[at]);
    if (arg.kind === 'unknown') return null;
    if (arg.kind === 'exact' && arg.text === '--') break;
    if (arg.kind === 'operand' || !arg.text.startsWith('-') || arg.text === '-') continue;
    const long = arg.text.startsWith('--');
    let name = arg.text;
    let joined: string | null = null;
    if (!long) {
      name = arg.text.slice(0, 2);
      if (arg.text.length > 2) joined = arg.text.slice(2).replace(/^=/, '');
    } else if (arg.text.includes('=')) {
      name = arg.text.slice(0, arg.text.indexOf('='));
      joined = arg.text.slice(arg.text.indexOf('=') + 1);
    }
    if (switches.includes(name)) {
      /* `-iX` is two short flags in one word, which the check doesn't read. */
      if (joined !== null && !long) return null;
      flags.push({ name, value: null });
    } else if (!valueFlags.includes(name)) {
      return null;
    } else if (joined !== null) {
      flags.push({ name, value: joined });
    } else {
      /* The flag takes the first word the shell makes of the next one, so
         that one must make no other word, or only operands. */
      const next = words.at(at + 1);
      if (next === undefined || next.splits || (next.globs && argument(next).kind !== 'operand')) return null;
      flags.push({ name, value: next.plain ? next.text : null });
      at += 1;
    }
  }
  return flags;
}

/* Whether `gh api` with these words after `api` sends a GET, as gh 2.106.1
   does unless the method given isn't GET, or a field or a body comes with
   no method (`gh api --help`). */
function ghApiReads(words: readonly ShellWord[]): boolean {
  const flags = ghFlags(words, GH_API_SWITCHES, [...GH_API_VALUE_FLAGS, ...GH_API_METHOD_FLAGS, ...GH_API_BODY_FLAGS]);
  if (flags === null) return false;
  const methods = flags.filter((flag) => GH_API_METHOD_FLAGS.includes(flag.name));
  if (methods.length > 0) return methods.every((flag) => flag.value === 'GET');
  return !flags.some((flag) => GH_API_BODY_FLAGS.includes(flag.name));
}

/* Whether `gh auth status` with these words after `status` shows no token. */
function ghAuthStatusReads(words: readonly ShellWord[]): boolean {
  return ghFlags(words, GH_AUTH_STATUS_SWITCHES, GH_AUTH_STATUS_VALUE_FLAGS) !== null;
}

/* Whether a gh command in a group whose every command asks only reads:
   `gh api` sending a GET, or a subcommand GH_GROUP_READS lists. Only -R or
   --repo and its value may stand before the subcommand, as gh's command
   finder takes any other flag's next word for its value, and each word up
   to it is plain. `positional` holds the indexes of the command's words
   that aren't flags, the group's first. */
function ghGroupReads(words: readonly ShellWord[], positional: readonly number[], repository: readonly number[]): boolean {
  const [group, sub] = positional;
  const api = words[group].text === 'api';
  const last = api ? group : sub;
  if (last === undefined) return false;
  for (let at = 1; at <= last; at += 1) {
    if (!words[at].plain || (at !== group && at !== last && !repository.includes(at))) return false;
  }
  if (api) return ghApiReads(words.slice(group + 1));
  if (!GH_GROUP_READS.some(([name, command]) => words[group].text === name && words[sub].text === command)) return false;
  return words[group].text !== 'auth' || ghAuthStatusReads(words.slice(sub + 1));
}

/* A git config setting a git command takes for its run only. */
interface GitSetting {
  readonly key: string;
  /* null for a key with no value, as `-c alias.p`. */
  readonly value: string | null;
}

/* A `key=value` setting, as `-c` and GIT_CONFIG_PARAMETERS's older entries
   give one. */
function gitSetting(text: string): GitSetting {
  const equals = text.indexOf('=');
  return equals < 0 ? { key: text, value: null } : { key: text.slice(0, equals), value: text.slice(equals + 1) };
}

/* The whitespace C's isspace() matches, which git's config reader skips. */
const C_SPACE = /[ \t\n\v\f\r]/;

/* git's sq_dequote_step(): the single-quoted word at `at`, where `'\''` and
   `'\!'` put a quote or a `!` inside it, and the index after its last
   quote, or null when no such word starts there. */
function gitDequote(text: string, at: number): { readonly value: string; readonly end: number } | null {
  if (text[at] !== "'") return null;
  let value = '';
  let i = at + 1;
  for (;;) {
    if (i >= text.length) return null;
    if (text[i] !== "'") {
      value += text[i];
      i += 1;
    } else if (text[i + 1] === '\\' && (text[i + 2] === "'" || text[i + 2] === '!') && text[i + 3] === "'") {
      value += text[i + 2];
      i += 4;
    } else {
      return { value, end: i + 1 };
    }
  }
}

/* The settings GIT_CONFIG_PARAMETERS holds, read as git 2.54's
   parse_config_env_list() reads it: single-quoted `'key=value'` entries, or
   `'key'='value'` and `'key'=`, apart by whitespace. null where git finds
   its format bogus. */
function gitConfigParameters(text: string): GitSetting[] | null {
  const settings: GitSetting[] = [];
  let at = 0;
  while (at < text.length) {
    const key = gitDequote(text, at);
    if (key === null) return null;
    at = key.end;
    if (at >= text.length || C_SPACE.test(text[at])) {
      settings.push(gitSetting(key.value));
    } else if (text[at] !== '=') {
      return null;
    } else if (text[at + 1] === "'") {
      const value = gitDequote(text, at + 1);
      if (value === null || (value.end < text.length && !C_SPACE.test(text[value.end]))) return null;
      settings.push({ key: key.value, value: value.value });
      at = value.end;
    } else if (at + 1 >= text.length || C_SPACE.test(text[at + 1])) {
      settings.push({ key: key.value, value: null });
      at += 1;
    } else {
      return null;
    }
    while (at < text.length && C_SPACE.test(text[at])) at += 1;
  }
  return settings;
}

/* Whether a setting's key is git's `alias.<name>` or `alias.<name>.command`,
   in any case. */
function isAliasKey(key: string): boolean {
  return /^alias\./i.test(key);
}

/* Whether a setting's key holds a value only the shell knows. A value only
   the shell knows stays as written, which aliasReads() never reads as a git
   command. */
function keyExpands(key: string): boolean {
  return /[$`]/.test(key);
}

/* The git settings the environment of a git command gives it, from these
   `NAME=value` assignments: GIT_CONFIG_PARAMETERS's, and each
   GIT_CONFIG_KEY_<n> with its GIT_CONFIG_VALUE_<n>, whatever
   GIT_CONFIG_COUNT says, with a null value where no GIT_CONFIG_VALUE_<n>
   is set here. UNKNOWN for an append (`+=`), a key or a
   GIT_CONFIG_PARAMETERS only the shell knows, and text git can't read. */
function gitEnvironmentSettings(assignments: readonly ShellWord[]): GitSetting[] | typeof UNKNOWN {
  const settings: GitSetting[] = [];
  const keys = new Map<string, string>();
  const values = new Map<string, string>();
  for (const word of assignments) {
    const [, name, append] = /^([A-Za-z_][A-Za-z0-9_]*)(\+?)=/.exec(word.text) ?? [];
    const pair = /^GIT_CONFIG_(KEY|VALUE)_(\d+)$/.exec(name ?? '');
    if (name !== 'GIT_CONFIG_PARAMETERS' && pair === null) continue;
    if (append !== '') return UNKNOWN;
    const value = word.text.slice(word.text.indexOf('=') + 1);
    if (pair !== null) {
      (pair[1] === 'KEY' ? keys : values).set(pair[2], value);
      continue;
    }
    const parameters = word.expands ? null : gitConfigParameters(value);
    if (parameters === null) return UNKNOWN;
    settings.push(...parameters);
  }
  for (const [index, key] of keys) {
    const value = values.get(index);
    if (keyExpands(key)) return UNKNOWN;
    settings.push({ key, value: value ?? null });
  }
  return settings;
}

/* Whether git runs a read for the subcommand `command` when these settings
   hold for the run: when no alias among them may name it, or each that may
   starts with a git command that doesn't push, isn't `subtree` and isn't
   another alias set here. git 2.54 matches `alias.<name>` in any case and
   `alias.<name>.command` (`git help config`). An alias that starts with
   `!`, which the shell runs, an option, a quote or a backslash isn't read. */
function aliasReads(settings: readonly GitSetting[], command: string): boolean {
  /* The aliases set here, by each name that runs them. */
  const byName = new Map<string, GitSetting[]>();
  for (const setting of settings) {
    if (!isAliasKey(setting.key)) continue;
    const name = setting.key.slice('alias.'.length).toLowerCase();
    for (const each of new Set([name, name.replace(/\.command$/, '')])) {
      const aliases = byName.get(each);
      if (aliases === undefined) byName.set(each, [setting]);
      else aliases.push(setting);
    }
  }
  const naming = (word: string): readonly GitSetting[] => byName.get(word.toLowerCase()) ?? [];
  return naming(command).every((setting) => {
    const first = (setting.value ?? '').split(C_SPACE)[0];
    return /^[A-Za-z0-9][A-Za-z0-9-]*$/.test(first) && !GIT_PUSH_COMMANDS.includes(first) && first !== GIT_SUBTREE_PUSH[0]
      && naming(first).length === 0;
  });
}

/* The text of a word before its first expansion. */
function literalStart(word: ShellWord): string {
  return word.text.split(/[$`]/)[0];
}

/* Whether the shell may turn a word into other words, or into an option
   other than the one it spells: a word it may split or glob, or one that
   starts with `-` and holds a value only the shell knows before any `=`,
   as `-$X`, which may be `-C` and take the next word. */
function mayMove(word: ShellWord): boolean {
  return word.splits || word.globs || (word.expands && word.text.startsWith('-') && !literalStart(word).includes('='));
}

/* A word that takes an option's value: one the shell may split or glob
   moves the words after it. */
function valueMayMove(word: ShellWord | undefined): boolean {
  return word !== undefined && (word.splits || word.globs);
}

/* A git push in `words`, with `assignments` the command's own and
   `environment` the GIT_CONFIG_* assignments of earlier commands in effect. */
function gitWrite(
  words: readonly ShellWord[], assignments: readonly ShellWord[], environment: Chain<ShellWord> | null, plainCommand: boolean,
): FoundWrite | typeof UNKNOWN | null {
  const name = programName(words[0]) ?? 'git';
  /* The folders a push runs in: `-C`'s, then the repository `--git-dir`
     or else GIT_DIR names. */
  const folders: string[] = [];
  const folderWords: ShellWord[] = [];
  /* `-c` settings, which hold for this run only. */
  const settings: GitSetting[] = [];
  let gitDir = false;
  let at = 1;
  let command: string | undefined;
  if (name.startsWith('git-')) {
    command = name.slice('git-'.length);
  } else {
    while (at < words.length && words[at].text.startsWith('-')) {
      const option = words[at].text;
      const value = words.at(at + 1);
      const takesValue = GIT_VALUE_OPTIONS.includes(option);
      /* An option the shell may move moves git's subcommand too. */
      if (mayMove(words[at]) || (takesValue && valueMayMove(value))) return UNKNOWN;
      if ((option === '-C' || option === '--git-dir') && value !== undefined) {
        folders.push(formWord(value));
        folderWords.push(value);
        gitDir ||= option === '--git-dir';
      } else if (option.startsWith('--git-dir=')) {
        folders.push(joinedValue(words[at], '--git-dir='));
        folderWords.push(words[at]);
        gitDir = true;
      }
      if (option === '-c' && value !== undefined) {
        const setting = gitSetting(value.text);
        if (keyExpands(setting.key)) return UNKNOWN;
        settings.push(setting);
      } else if (option === '--config-env' || option.startsWith('--config-env=')) {
        /* --config-env takes the setting's value from an environment
           variable. */
        const key = gitSetting((option === '--config-env' ? value?.text : option.slice('--config-env='.length)) ?? '').key;
        if (keyExpands(key) || isAliasKey(key)) return UNKNOWN;
      }
      at += takesValue ? 2 : 1;
    }
    if (words[at]?.expands) return UNKNOWN;
    command = words[at]?.text;
    at += 1;
  }
  const gitDirAssignment = assignments.filter((word) => word.raw.startsWith('GIT_DIR=')).at(-1);
  if (!gitDir && gitDirAssignment !== undefined) {
    folders.push(joinedValue(gitDirAssignment, 'GIT_DIR='));
    folderWords.push(gitDirAssignment);
  }
  let rest = words.slice(at);
  let form: string[];
  let plain = plainCommand && at === 2 && isBare(words[0], 'git');
  if (command !== undefined && GIT_PUSH_COMMANDS.includes(command)) {
    if (command === 'push' && dryRunPush(rest)) return null;
    form = ['git', command];
  } else if (command === GIT_SUBTREE_PUSH[0]) {
    let sub = 0;
    while (sub < rest.length && rest[sub].text.startsWith('-')) {
      const takesValue = GIT_SUBTREE_VALUE_OPTIONS.includes(rest[sub].text);
      if (mayMove(rest[sub]) || (takesValue && valueMayMove(rest.at(sub + 1)))) return UNKNOWN;
      sub += takesValue ? 2 : 1;
    }
    if (rest[sub]?.expands) return UNKNOWN;
    if (rest[sub]?.text !== GIT_SUBTREE_PUSH[1]) return null;
    form = ['git', ...GIT_SUBTREE_PUSH];
    rest = rest.filter((_, k) => k !== sub);
    plain &&= sub === 0;
  } else {
    if (command === undefined) return null;
    /* More GIT_CONFIG_* variables than a script sets are the shell's to
       know, which keeps each git command's check short. */
    if ((environment?.length ?? 0) > MAX_GIT_CONFIG_WORDS) return UNKNOWN;
    const fromEnvironment = gitEnvironmentSettings([...chainItems(environment), ...assignments]);
    return fromEnvironment !== UNKNOWN && aliasReads([...settings, ...fromEnvironment], command) ? null : UNKNOWN;
  }
  return {
    command: [...folders.map((folder) => `cd ${folder}`), [...form, ...rest.map(formWord)].join(' ')].join(' && '),
    shellValue: shellValue([...folderWords, ...rest]),
    plain,
  };
}

/* How gh's command finder reads a gh command's words before `--`. */
interface GhReading {
  /* The words that may be command words, by index. */
  readonly positional: readonly number[];
  /* The -R or --repo flags and their values, by index. */
  readonly repository: readonly number[];
  /* The places in the path, by how many command words come before each,
     of the words whose place only the shell knows: a word the shell may
     split or glob, or a flag only the shell knows (mayMove()). */
  readonly shellPlaces: readonly number[];
  /* Whether each flag before the command words takes the next word, as the
     command finder reads it. */
  readonly finder: boolean;
}

/* Reads a gh command's words as gh 2.106.1's command finder (cobra's Find)
   does. With `flagValues`, every flag with no `=` (`--name`, `-x`) takes
   the next word as its value, as the finder reads a flag before the
   command's last word: no gh group has a flag there that takes no value
   but --help, which shows help, and gh's own --version, which no command
   takes. Without it, only -R and --repo take one, as each command reads
   them after its command words. A lone `-` and an empty word are no
   command words, which the finder skips. */
function ghReading(words: readonly ShellWord[], flagValues: boolean): GhReading {
  const positional: number[] = [];
  const repository: number[] = [];
  const shellPlaces: number[] = [];
  for (let at = 1; at < words.length; at += 1) {
    const word = words[at];
    const { text } = word;
    if (text === '--') break;
    if (mayMove(word)) shellPlaces.push(positional.length);
    if (!text.startsWith('-')) {
      if (text !== '' || word.expands) positional.push(at);
      continue;
    }
    const repositoryFlag = GH_REPOSITORY_FLAGS.includes(text);
    if (repositoryFlag || (flagValues && !text.includes('=') && (text.startsWith('--') || text.length === 2))) {
      if (repositoryFlag) repository.push(at, at + 1);
      if (valueMayMove(words.at(at + 1))) shellPlaces.push(positional.length);
      at += 1;
    } else if (text.startsWith('--repo=') || (text.startsWith('-R') && text.length > 2)) {
      repository.push(at);
    }
  }
  return { positional, repository, shellPlaces, finder: flagValues };
}

/* The gh write a reading of `words` finds. */
function ghReadingWrite(
  words: readonly ShellWord[], assignments: readonly ShellWord[], plainCommand: boolean, reading: GhReading,
): FoundWrite | typeof UNKNOWN | null {
  const { positional, repository, shellPlaces, finder } = reading;
  const path = positional.map((at) => words[at].text);
  /* Whether a write's command word could stand at place `k` of the path:
     first, or after the words of a write's start outside the groups whose
     every command asks. */
  const writeAt = (k: number) => k === 0 || (!GH_ASK_GROUPS.includes(path[0])
    && GH_WRITE_COMMANDS.some((entry) => entry.length > k && entry.slice(0, k).every((part, j) => path[j] === part)));
  /* A command word only the shell knows, or a word that may turn into
     command words or a flag, where a write's command word could stand. */
  if (positional.some((at, k) => words[at].expands && writeAt(k))
    || shellPlaces.some(writeAt)) {
    return UNKNOWN;
  }
  const group = path.length > 0 && GH_ASK_GROUPS.includes(path[0]);
  /* A group's command, with its subcommand when the finder's reading
     names it, which a plain form puts before the flags; `api` has none. */
  const groupWords = finder && path[0] !== 'api' ? path.slice(0, 2) : path.slice(0, 1);
  const command = group ? groupWords : GH_WRITE_COMMANDS.find((entry) => entry.every((part, k) => path[k] === part));
  if (command === undefined || (group && ghGroupReads(words, positional, repository))) return null;
  const commandWords = positional.slice(0, command.length).map((at) => words[at]);
  const named = new Set([...positional.slice(0, command.length), ...repository]);
  const restWords = words.slice(1).filter((_, k) => !named.has(k + 1));
  const flagWords = repository.filter((at) => at < words.length).map((at) => words[at]);
  const ghRepo = assignments.filter((word) => word.raw.startsWith('GH_REPO=')).at(-1);
  const fromEnv = ghRepo === undefined ? [] : ['-R', joinedValue(ghRepo, 'GH_REPO=')];
  const plain = plainCommand && isBare(words[0], 'gh') && command.every((_, k) => positional[k] === k + 1);
  /* A body only the shell knows, as `--body "$(cat <<'EOF' ...)"`, which
     --body-file takes as a file the plain form can name. */
  const body = restWords.some((word, k) => word.expands
    && (GH_BODY_FLAGS.includes(restWords[k - 1]?.text ?? '') || /^(?:--body=|-b.)/.test(word.text)));
  return {
    command: ['gh', ...[...commandWords, ...restWords, ...flagWords].map(formWord), ...fromEnv].join(' '),
    shellValue: body ? 'body' : shellValue([...commandWords, ...restWords, ...flagWords, ghRepo]),
    plain,
  };
}

/* A gh write in `words`, read both ways: as gh's command finder reads a
   flag before the command words, which takes the next word, and as a
   switch. The finder's reading names the plain form when it finds a write,
   since it is the command gh runs. */
function ghWrite(words: readonly ShellWord[], assignments: readonly ShellWord[], plainCommand: boolean): FoundWrite | typeof UNKNOWN | null {
  const [finder, switches] = [true, false].map((flagValues) => ghReadingWrite(words, assignments, plainCommand, ghReading(words, flagValues)));
  if (finder !== null && finder !== UNKNOWN) return finder;
  return finder === UNKNOWN || switches === UNKNOWN ? UNKNOWN : switches;
}

/* A command that changes the folder a later command runs in, as the plain
   form runs it before the write. */
interface FolderChange {
  /* `cd <folder>`, or the command as written (`pushd ../x`, `popd`). */
  readonly command: string;
  /* Whether it holds a value only the shell knows. */
  readonly expands: boolean;
}

/* A list, newest item first, that each longer list shares without a copy,
   so a command's context costs the same however many commands came before
   it. */
interface Chain<T> {
  readonly item: T;
  readonly before: Chain<T> | null;
  /* How many items it holds. */
  readonly length: number;
}

/* `before` with `item` after its items. */
function link<T>(item: T, before: Chain<T> | null): Chain<T> {
  return { item, before, length: (before?.length ?? 0) + 1 };
}

/* A chain's items, oldest first. */
function chainItems<T>(chain: Chain<T> | null): T[] {
  const items: T[] = [];
  for (let node = chain; node !== null; node = node.before) items.push(node.item);
  return items.reverse();
}

/* What the commands before a command, in the same shell, hand it. */
interface ShellContext {
  /* The folder changes in effect. */
  readonly folders: Chain<FolderChange> | null;
  /* The `GIT_CONFIG_*=value` words that set variables, which may reach a
     git command's environment. */
  readonly gitConfig: Chain<ShellWord> | null;
}

const NO_CONTEXT: ShellContext = { folders: null, gitConfig: null };

/* A write the check found where the shell runs it. */
interface Write {
  readonly found: FoundWrite;
  /* Whether the shell runs it inside another command's word
     (PlainForm.nested). */
  readonly nested: boolean;
  /* The folder changes that ran before it. */
  readonly folders: Chain<FolderChange> | null;
}

/* A write's plain form: its command, after the folder changes that ran
   before it. */
function plainForm(write: Write): PlainForm {
  const folders = chainItems(write.folders);
  const shellValue = write.found.shellValue === 'none' && folders.some((folder) => folder.expands) ? 'value' : write.found.shellValue;
  return { command: [...folders.map((folder) => folder.command), write.found.command].join(' && '), nested: write.nested, shellValue };
}

/* The commands that change the shell's folder. */
const FOLDER_COMMANDS: readonly string[] = ['cd', 'chdir', 'pushd', 'popd'];
/* zsh's tables whose values it runs as code: `functions[f]='git push'`
   defines f, and an alias table's value runs where the alias is used. */
const CODE_TABLE = /^(?:functions|aliases|galiases|saliases)\[[^\]]*\]\+?=/;
/* The commands whose `NAME=value` arguments set variables. */
const DECLARATION_COMMANDS: readonly string[] = ['export', 'declare', 'typeset', 'local', 'readonly', 'integer', 'float'];

/* What a wrapper runs. */
interface Unwrapped {
  /* The assignments it sets for the command. */
  readonly assignments: readonly ShellWord[];
  readonly words: readonly ShellWord[];
  /* A command line it splits and runs, with the words after it, or null. */
  readonly script: string | null;
  /* The folder it runs the command in, or null. */
  readonly folder: FolderChange | null;
}

/* An option of `options` that `text` spells, alone or with its value
   joined (`-Cdir`, `--chdir=dir`). */
function joinedOption(options: readonly string[], text: string): string | undefined {
  return options.find((option) => text === option || text.startsWith(option.startsWith('--') ? `${option}=` : option));
}

function unwrap(form: CommandWrapper, words: readonly ShellWord[]): Unwrapped {
  const assignments: ShellWord[] = [];
  let folder: FolderChange | null = null;
  let at = 1;
  while (at < words.length) {
    const text = words[at].text;
    if (text === '--') {
      at += 1;
      break;
    }
    const split = joinedOption(form.splitOptions, text);
    if (split !== undefined) {
      const line = text === split ? words[at + 1]?.text ?? '' : text.slice(split.length + (split.startsWith('--') ? 1 : 0));
      const after = words.slice(text === split ? at + 2 : at + 1).map((word) => word.raw);
      return { assignments, words: [], script: [line, ...after].join(' '), folder };
    }
    const chdir = joinedOption(form.folderOptions, text);
    if (chdir !== undefined) {
      const value = text === chdir ? words.at(at + 1) : undefined;
      if (value !== undefined) folder = { command: `cd ${formWord(value)}`, expands: value.expands };
      else if (text !== chdir) {
        folder = { command: `cd ${joinedValue(words[at], chdir.startsWith('--') ? `${chdir}=` : chdir)}`, expands: words[at].expands };
      }
    }
    if (form.assignments && ASSIGNMENT.test(words[at].raw)) {
      assignments.push(words[at]);
      at += 1;
    } else if (text.startsWith('-')) {
      at += form.valueOptions.includes(text) ? 2 : 1;
    } else {
      break;
    }
  }
  return { assignments, words: words.slice(at + form.operands), script: null, folder };
}

/* What a shell runs: its `-c` script, or the text it reads on stdin, or
   null for a script file. */
function shellScript(words: readonly ShellWord[], input: string | null): string | null {
  let script = false;
  let stdin = false;
  let at = 1;
  while (at < words.length) {
    const text = words[at].text;
    if (text === '--' || text === '-') {
      at += 1;
      break;
    }
    if (SHELL_VALUE_OPTIONS.includes(text)) {
      at += 2;
    } else if (text.startsWith('--')) {
      at += 1;
    } else if (/^[-+][A-Za-z]+$/.test(text)) {
      const flags = text.slice(1);
      if (text.startsWith('-') && flags.includes('c')) script = true;
      if (flags.includes('s')) stdin = true;
      at += 1 + [...flags].filter((flag) => flag === 'o' || flag === 'O').length;
    } else {
      break;
    }
  }
  if (script) return words[at]?.text ?? null;
  return at < words.length && !stdin ? null : input;
}

/* The code a builtin runs later from its arguments: trap's action, which
   runs at a signal or at the shell's exit, and each `alias` value, which
   runs where the alias is used, as in a later `eval`. */
function laterCode(name: string, words: readonly ShellWord[]): string[] {
  const args = words.slice(1);
  if (name === 'trap') {
    /* bash's `trap [-Plp] [--] [action] [signal ...]`, and zsh's
       `trap [action] [signal ...]`. */
    let at = 0;
    while (at < args.length && /^-[Plp]+$/.test(args[at].text)) at += 1;
    if (args[at]?.text === '--') at += 1;
    return at < args.length ? [args[at].text] : [];
  }
  if (name !== 'alias') return [];
  return args.filter((word) => word.text.includes('=') && !word.text.startsWith('-'))
    .map((word) => word.text.slice(word.text.indexOf('=') + 1));
}

/* The writes `command` runs. `inWord` says whether a command it sits
   inside runs inside another command's word. */
function findWrites(
  command: ShellCommand, depth: number, plainCommand: boolean, inWord: boolean, writes: (Write | typeof UNKNOWN)[], context: ShellContext,
): void {
  const { words } = command;
  if (words.length === 0) return;
  const nested = inWord || command.nested;
  /* A program word the shell may split into no word, as an empty `$X`
     does, leaves the words after it to name the program. */
  if (words[0].splits) findWrites({ ...command, words: words.slice(1) }, depth, false, nested, writes, context);
  const name = programName(words[0]);
  const wrapper = name === null ? undefined : COMMAND_WRAPPER_FORMS.get(name);
  let found: FoundWrite | typeof UNKNOWN | null = null;
  if (name === null) {
    /* A program only the shell knows, read as the one its name spells. */
    const spelled = spelledProgram(words[0]);
    if (spelled === 'git') found = gitWrite(words, command.assignments, context.gitConfig, false);
    else if (spelled === 'gh') found = ghWrite(words, command.assignments, false);
  } else if (name === 'git' || name.startsWith('git-')) {
    found = gitWrite(words, command.assignments, context.gitConfig, plainCommand);
  } else if (name === 'gh') {
    found = ghWrite(words, command.assignments, plainCommand);
  } else if (wrapper !== undefined) {
    const inner = unwrap(wrapper, words);
    const inside = inner.folder === null ? context : { ...context, folders: link(inner.folder, context.folders) };
    if (inner.script !== null) findScriptWrites(inner.script, depth + 1, nested, writes, inside);
    else {
      const unwrapped = { ...command, assignments: [...command.assignments, ...inner.assignments], words: inner.words, nested };
      findWrites(unwrapped, depth, false, nested, writes, inside);
    }
  } else if (SHELLS.includes(name)) {
    const script = shellScript(words, command.input);
    if (script !== null) findScriptWrites(script, depth + 1, nested, writes, context);
  } else if (name === 'eval') {
    findScriptWrites(words.slice(1).map((word) => word.text).join(' '), depth + 1, nested, writes, context);
  } else {
    for (const code of laterCode(name, words)) findScriptWrites(code, depth + 1, nested, writes, context);
  }
  if (found === UNKNOWN) writes.push(UNKNOWN);
  else if (found !== null) writes.push({ found, nested, folders: context.folders });
}

/* The writes of one reading of a script's commands (ShellScript.commands
   or .zsh), each command with the folder changes and GIT_CONFIG_*
   variables of the commands before it in effect: those in its own
   subshell or one around it. A subshell's commands all come before any
   later command of the shell around it, so the context the latest change
   in a command's innermost subshell so far left holds every change in
   effect. */
function readingWrites(
  commands: readonly ShellCommand[], depth: number, plain: boolean, inWord: boolean, writes: (Write | typeof UNKNOWN)[], outer: ShellContext,
): void {
  /* The context each subshell's latest change left, by its scope. */
  const contexts = new Map<string, ShellContext>();
  const contextAt = (scope: readonly number[]): ShellContext => {
    for (let k = scope.length; k >= 0; k -= 1) {
      const context = contexts.get(scope.slice(0, k).join(' '));
      if (context !== undefined) return context;
    }
    return outer;
  };
  for (const command of commands) {
    const context = contextAt(command.scope);
    findWrites(command, depth, plain, inWord, writes, context);
    const name = command.words.length === 0 ? null : programName(command.words[0]);
    let { folders, gitConfig } = context;
    if (name !== null && FOLDER_COMMANDS.includes(name)) {
      folders = link({ command: command.words.map(formWord).join(' '), expands: command.words.some((word) => word.expands) }, folders);
    }
    let set: readonly ShellWord[] = [];
    if (command.words.length === 0) set = command.assignments;
    else if (name !== null && DECLARATION_COMMANDS.includes(name)) set = command.words.slice(1).filter((word) => ASSIGNMENT.test(word.raw));
    for (const word of set) {
      if (word.text.startsWith('GIT_CONFIG_')) gitConfig = link(word, gitConfig);
      if (CODE_TABLE.test(word.text)) {
        findScriptWrites(word.text.slice(word.text.indexOf('=') + 1), depth + 1, inWord || command.nested, writes, context);
      }
    }
    if (folders !== context.folders || gitConfig !== context.gitConfig) contexts.set(command.scope.join(' '), { folders, gitConfig });
  }
}

/* Each reading of a script: zsh's where it differs from bash's, first,
   since the plain form comes from the first write found and Codex runs
   commands with zsh on macOS, then bash's. */
function readings(script: ShellScript): (readonly ShellCommand[])[] {
  return script.zsh === null ? [script.commands] : [script.zsh, script.commands];
}

/* The writes of a script a command runs, none of which Codex splits. */
function findScriptWrites(source: string, depth: number, inWord: boolean, writes: (Write | typeof UNKNOWN)[], context: ShellContext): void {
  for (const commands of readings(parseShellScript(source, depth))) readingWrites(commands, depth, false, inWord, writes, context);
}

/* What the shell check says of a command Codex's shell tool runs. */
export function checkCodexShellCommand(command: string): CodexShellVerdict {
  const writes: (Write | typeof UNKNOWN)[] = [];
  try {
    const script = parseShellScript(command);
    const path = secretFileReadInScript(script);
    if (path !== null) return { kind: 'secret_file', path };
    for (const commands of readings(script)) readingWrites(commands, 0, script.plain, false, writes, NO_CONTEXT);
  } catch (error) {
    if (error instanceof ShellTooDeep) return { kind: 'unchecked' };
    throw error;
  }
  if (writes.length === 0) return { kind: 'none' };
  let named: Write | undefined;
  for (const write of writes) {
    if (write === UNKNOWN) return { kind: 'unchecked' };
    if (!write.found.plain) named ??= write;
  }
  return named === undefined ? { kind: 'rules' } : { kind: 'plain_form', form: plainForm(named) };
}

/* The one PreToolUse answer that stops a command in Codex 0.175.0. */
export interface PreToolUseDeny {
  readonly hookSpecificOutput: {
    readonly hookEventName: 'PreToolUse';
    readonly permissionDecision: 'deny';
    readonly permissionDecisionReason: string;
  };
}

/* The deny reasons. The model reads them and the tab shows them under
   "Blocked by hook", as Codex shows the rules' English justification, so
   they stay English. Each ends with the plain form, cut to
   PLAIN_FORM_MAX_CHARS. */
const ASKS_FIRST = 'Cowork asks the user before an agent pushes or writes to GitHub';
/* How a reason asks for the plain form, by what in it only the shell knows. */
const RUN_IT_ALONE: Readonly<Record<PlainForm['shellValue'], string>> = {
  none: 'as a command of its own',
  value: 'as a command of its own, with each variable or $(...) written out as its value',
  body: 'as a command of its own, after writing the body to a file, with --body-file <file> in place of --body',
};
export function plainFormReason(form: PlainForm): string {
  const { command } = form;
  const shown = command.length > PLAIN_FORM_MAX_CHARS ? `${command.slice(0, PLAIN_FORM_MAX_CHARS)}…` : command;
  const lead = form.nested
    ? 'This command runs a push or a GitHub write inside backquotes or $(...). If that text is only data, put it in single '
      + "quotes, escape each backquote, or quote the here-document's delimiter (<<'EOF'). To run the write, run it"
    : 'Run this';
  return `${ASKS_FIRST}, and Codex can ask only about a plain command. ${lead} ${RUN_IT_ALONE[form.shellValue]}: ${shown}`;
}
const UNCHECKED_REASON = `${ASKS_FIRST}, and it could not check this command for one. Run it in a simpler form.`;

function deny(reason: string): PreToolUseDeny {
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } };
}

/* The answer to a command the check couldn't read. */
export const UNCHECKED_DENY: PreToolUseDeny = deny(UNCHECKED_REASON);

/* What Codex 0.175.0 hands a PreToolUse hook. */
interface PreToolUseInput {
  readonly hook_event_name?: unknown;
  readonly tool_name?: unknown;
  readonly tool_input?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/* The shell check's answer to a hook's input, or null to let the command
   run. Since Codex runs a command whose hook fails, an input the check
   can't read, or a check that throws, is denied. */
export function codexShellHookAnswer(body: string): PreToolUseDeny | null {
  let input: PreToolUseInput;
  try {
    const parsed: unknown = JSON.parse(body);
    if (!isRecord(parsed)) return UNCHECKED_DENY;
    input = parsed;
  } catch {
    return UNCHECKED_DENY;
  }
  if (input.hook_event_name !== 'PreToolUse' || input.tool_name !== CODEX_SHELL_TOOL) return null;
  const command = isRecord(input.tool_input) ? input.tool_input.command : undefined;
  if (typeof command !== 'string') return UNCHECKED_DENY;
  let verdict: CodexShellVerdict;
  try {
    verdict = checkCodexShellCommand(command);
  } catch {
    return UNCHECKED_DENY;
  }
  if (verdict.kind === 'secret_file') {
    return deny(`Cowork declined the read of ${JSON.stringify(verdict.path)} because the file may contain secrets.`);
  }
  if (verdict.kind === 'plain_form') return deny(plainFormReason(verdict.form));
  return verdict.kind === 'unchecked' ? UNCHECKED_DENY : null;
}
