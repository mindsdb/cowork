/*
 * Reads a shell command into the simple commands it runs, as bash and zsh
 * split it, for the Codex shell check (codex-shell-check.ts). It reads quotes
 * and escapes; `;`, `&&`, `||`, `|`, `&` and newlines; subshells, groups and
 * keywords; assignments, redirections, here-documents and here-strings; and
 * the commands inside `$(...)`, backquotes, `${...}`, `$((...))` and
 * `<(...)`. It never refuses a command: an unclosed quote or bracket runs to
 * the end of the text, so the check still sees every word the shell could
 * run.
 *
 * Where bash and zsh read the same text as different commands, it reads
 * both ways. zsh's grammar that bash reads as a syntax error or as a command
 * that doesn't exist is read in both: `repeat <count> <command>`,
 * `{ ... } always { ... }`, and a command after `[[ ... ]]` (zsh's short
 * `if [[ ... ]] <command>`). bash's named `coproc NAME { ... }` is read in
 * both too. A lone `}` inside a command ends the command in zsh, which keeps
 * IGNORE_CLOSE_BRACES off by default, and is a word in bash, so zsh's reading
 * of such a command is kept apart (ShellScript.zsh).
 *
 * It also says whether Codex 0.175.0 splits the command itself
 * (ShellScript.plain). Codex checks its prefix rules against each part of a
 * command made only of plain words joined by `&&`, `||`, `;`, `|` and
 * newlines, and checks any other command as one `<shell> -lc <command>`,
 * which no prefix rule matches. The test here is narrower than Codex's, so a
 * command it calls plain is one Codex splits.
 */

/* The deepest the check reads a command into substitutions, `-c` scripts
   and evals. */
export const MAX_SHELL_DEPTH = 8;

/* A command nested deeper than MAX_SHELL_DEPTH. */
export class ShellTooDeep extends Error {}

/* A word of a command after quote removal. */
export interface ShellWord {
  /* Its value, with quotes removed and escapes applied. An expansion stays as
     written. */
  readonly text: string;
  /* The word as the command spells it. */
  readonly raw: string;
  /* Whether its value is the running shell's to know: it holds a parameter,
     a substitution, arithmetic, a leading `~` or a glob. */
  readonly expands: boolean;
  /* Whether the shell may split its value into several words: it holds a
     parameter, command or arithmetic expansion outside double quotes, which
     bash splits at spaces, and zsh too for a command substitution, or one
     that makes a word for each element in double quotes too (`"$@"`). */
  readonly splits: boolean;
  /* Whether it holds an unquoted glob or brace, which may make several
     words, each starting with the text before it. */
  readonly globs: boolean;
  /* Whether Codex reads it as a plain word: characters of PLAIN_CHAR,
     single-quoted text, and double-quoted text with no `$`, backquote or
     backslash. */
  readonly plain: boolean;
  /* Whether any part of it is quoted or escaped. */
  readonly quoted: boolean;
}

export interface ShellCommand {
  /* The `NAME=value` words before the command. */
  readonly assignments: readonly ShellWord[];
  readonly words: readonly ShellWord[];
  /* The text a here-document or here-string gives the command on stdin, or
     null. */
  readonly input: string | null;
  /* Whether it runs inside another command's word: a command or process
     substitution, backquotes or `${ ...; }`, as in a commit message or a
     body whose backquotes the shell runs. */
  readonly nested: boolean;
  /* The subshells it runs in, outermost first, each by an id unique in the
     script: a `( ... )` group, a command or process substitution,
     backquotes, or its own, for a command a `|`, `|&` or `&` ends. A `cd`
     changes the folder of each later command whose scope starts with the
     cd's own. */
  readonly scope: readonly number[];
}

export interface ShellScript {
  /* Explicit input files opened by redirections in either reading. Here-documents,
     here-strings and descriptor duplications carry no input filename. */
  readonly inputFiles: readonly string[];
  /* Every simple command, in order, those inside groups and substitutions
     included, as bash reads the text. */
  readonly commands: readonly ShellCommand[];
  /* zsh's reading, when a lone `}` makes it end a command bash's reading
     goes on with; else null. */
  readonly zsh: readonly ShellCommand[] | null;
  /* Whether Codex checks each command alone against its rules. */
  readonly plain: boolean;
}

/* The two shells whose grammar the reader follows. */
type ShellDialect = 'bash' | 'zsh';

/* The characters of a plain word outside quotes. */
const PLAIN_CHAR = /[A-Za-z0-9_./:@%+=,-]/;
/* A command name Codex reads as a plain command. */
const PLAIN_NAME = /^[A-Za-z0-9_./:@%+,-]+$/;
/* `NAME=value`, `NAME+=value` and `NAME[i]=value`. */
export const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?\+?=/;
/* Words that open, close or prefix a construct rather than name a command.
   `function` also takes the function's name, and zsh's `repeat` its count.
   `always` joins zsh's `{ ... } always { ... }`. */
const KEYWORDS = new Set([
  '!', '{', '}', 'if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'while', 'until', 'for', 'select', 'case', 'esac',
  'coproc', 'function', 'noglob', 'nocorrect', 'repeat', 'always',
]);
/* Keywords followed by a word that is no command: a function's name, and
   repeat's count. */
const NAMING_KEYWORDS = new Set(['function', 'repeat']);
/* Commands Codex reads as a construct of their own, never a plain command. */
const CONSTRUCT_COMMANDS = new Set(['export', 'declare', 'typeset', 'local', 'readonly', 'unset', 'let']);
/* Separators, longest first, and those Codex splits on. */
const SEPARATORS = [';;&', ';;', ';&', '&&', '||', '|&', ';', '|', '&'];
const PLAIN_SEPARATORS = new Set(['&&', '||', ';', '|']);
/* Separators after which bash and zsh run the command before them in a
   subshell of its own: a pipe's left side, and a command run in the
   background. */
const SUBSHELL_SEPARATORS = new Set(['|', '|&', '&']);
const OPERATOR_CHARS = new Set([';', '&', '|', '<', '>', '(', ')']);
const REDIRECTION = /(?:\d+|\{[A-Za-z_][A-Za-z0-9_]*\})?(?:<<<|<<-|<<|<>|<&|>>|>\||>&|&>>|&>|<|>)/y;
const PARAMETER = /[A-Za-z_][A-Za-z0-9_]*|[0-9@*#?$!-]/y;
const ANSI_C_ESCAPES: Readonly<Record<string, string>> = {
  a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '\\': '\\', "'": "'", '"': '"', '?': '?',
};
const ANSI_C_NUMBER = /([0-7]{1,3})|x([0-9A-Fa-f]{1,2})|u([0-9A-Fa-f]{1,4})|U([0-9A-Fa-f]{1,8})|c(.)/y;

interface CommandBuilder {
  assignments: ShellWord[];
  words: ShellWord[];
  input: string | null;
  nested: boolean;
  scope: readonly number[];
}

/* What every reader of one reading of a script shares. */
interface Reading {
  readonly dialect: ShellDialect;
  readonly commands: CommandBuilder[];
  readonly inputFiles: Set<string>;
  /* The id the next subshell gets. */
  nextScope: number;
  /* Whether zsh's reading ended a command at a lone `}`. */
  diverged: boolean;
}

interface WordBuilder {
  text: string;
  expands: boolean;
  splits: boolean;
  globs: boolean;
  plain: boolean;
  quoted: boolean;
}

interface PendingHeredoc {
  readonly delimiter: string;
  readonly quoted: boolean;
  readonly stripTabs: boolean;
  readonly command: CommandBuilder;
}

function newCommand(nested: boolean): CommandBuilder {
  return { assignments: [], words: [], input: null, nested, scope: [] };
}

class Reader {
  plain = true;
  private i: number;
  /* The ids of the `( ... )` groups open in this reader, innermost last. */
  private readonly groups: number[] = [];
  private current: CommandBuilder;
  /* Words still to skip as a function's name or repeat's count. */
  private nameWords = 0;
  /* The command a `coproc` keyword started, whose first word may be bash's
     name for the coprocess. */
  private coproc: CommandBuilder | null = null;
  /* Whether a `[[` opened a conditional that no lone `]]` has closed. */
  private conditional = false;
  private readonly heredocs: PendingHeredoc[] = [];

  constructor(
    private readonly src: string,
    start: number,
    private readonly depth: number,
    /* Whether this reads a substitution, which ends at its unmatched `)`. */
    private readonly closes: boolean,
    private readonly reading: Reading,
    /* Whether its commands run inside another command's word. */
    private readonly inWord: boolean,
    /* The subshells it reads in. */
    private readonly scope: readonly number[],
  ) {
    if (depth > MAX_SHELL_DEPTH) throw new ShellTooDeep('Shell command nested too deep');
    this.i = start;
    this.current = newCommand(inWord);
  }

  /* The subshells a command starting here runs in. */
  private here(): readonly number[] {
    return [...this.scope, ...this.groups];
  }

  private newScopeId(): number {
    const id = this.reading.nextScope;
    this.reading.nextScope += 1;
    return id;
  }

  /* The scope of a subshell opened here. */
  private subshell(): readonly number[] {
    return [...this.here(), this.newScopeId()];
  }

  /* Reads commands to the end of the text, or for a substitution to its
     unmatched `)`, and returns where it stopped. */
  read(): number {
    const { src } = this;
    while (this.i < src.length) {
      const c = src[this.i];
      if (c === ' ' || c === '\t') {
        this.i += 1;
      } else if (c === '\\' && src[this.i + 1] === '\n') {
        /* A line continuation between words. */
        this.plain = false;
        this.i += 2;
      } else if (c === '\n') {
        this.end();
        this.i += 1;
        this.readHeredocs();
      } else if (c === '#') {
        this.plain = false;
        const end = src.indexOf('\n', this.i);
        this.i = end < 0 ? src.length : end;
      } else if (c === ')') {
        this.end();
        if (this.groups.length === 0 && this.closes) return this.i;
        this.plain = false;
        this.groups.pop();
        this.i += 1;
      } else if (c === '(') {
        this.plain = false;
        this.end();
        this.groups.push(this.newScopeId());
        this.i += 1;
      } else if ((c === '<' || c === '>') && src[this.i + 1] === '(') {
        this.addWord(this.word());
      } else if (!this.separator() && !this.redirection()) {
        this.addWord(this.word());
      }
    }
    this.end();
    return src.length;
  }

  private separator(): boolean {
    if (this.src[this.i] === '&' && this.src[this.i + 1] === '>') return false;
    const op = SEPARATORS.find((separator) => this.src.startsWith(separator, this.i));
    if (op === undefined) return false;
    if (!PLAIN_SEPARATORS.has(op)) this.plain = false;
    if (SUBSHELL_SEPARATORS.has(op)) this.current.scope = [...this.current.scope, this.newScopeId()];
    this.end();
    this.i += op.length;
    return true;
  }

  private redirection(): boolean {
    REDIRECTION.lastIndex = this.i;
    const op = REDIRECTION.exec(this.src)?.[0];
    if (op === undefined) return false;
    this.plain = false;
    this.i += op.length;
    while (this.src[this.i] === ' ' || this.src[this.i] === '\t') this.i += 1;
    const target = OPERATOR_CHARS.has(this.src[this.i]) ? null : this.word();
    if (target === null) return true;
    if (op.endsWith('<<<')) this.current.input = target.text;
    else if (op.endsWith('<<') || op.endsWith('<<-')) {
      this.heredocs.push({ delimiter: target.text, quoted: target.quoted, stripTabs: op.endsWith('-'), command: this.current });
    } else if (op.endsWith('<') || op.endsWith('<>')) {
      this.reading.inputFiles.add(target.text);
    }
    return true;
  }

  /* The bodies of the here-documents the line just read opened, which start
     on the next line. */
  private readHeredocs(): void {
    const { src } = this;
    for (const doc of this.heredocs.splice(0)) {
      const lines: string[] = [];
      while (this.i < src.length) {
        const end = src.indexOf('\n', this.i);
        const stop = end < 0 ? src.length : end;
        const line = doc.stripTabs ? src.slice(this.i, stop).replace(/^\t+/, '') : src.slice(this.i, stop);
        this.i = Math.min(stop + 1, src.length);
        if (line === doc.delimiter) break;
        lines.push(line);
      }
      const body = lines.map((line) => `${line}\n`).join('');
      if (!doc.quoted) this.expansions(body);
      doc.command.input = body;
    }
  }

  private addWord(word: ShellWord | null): void {
    if (word === null) return;
    const command = this.current;
    const bare = (text: string) => !word.quoted && word.text === text;
    if (this.coproc !== null && (this.coproc !== command || command.words.length > 1)) this.coproc = null;
    if (this.coproc === command && bare('{')) {
      /* bash's `coproc NAME { ...; }`: NAME names the coprocess, and the
         group is its command. */
      command.words = [];
      this.coproc = null;
      return;
    }
    if (this.reading.dialect === 'zsh' && bare('}') && command.words.length > 0) {
      /* zsh ends the command at a lone `}`, which closes a group. */
      this.reading.diverged = true;
      this.end();
      return;
    }
    if (command.words.length === 0) {
      if (this.nameWords > 0) {
        this.nameWords -= 1;
        return;
      }
      if (command.assignments.length === 0) command.scope = this.here();
      if (ASSIGNMENT.test(word.raw)) {
        this.plain = false;
        command.assignments.push(word);
        return;
      }
      if (!word.quoted && KEYWORDS.has(word.text)) {
        this.plain = false;
        if (NAMING_KEYWORDS.has(word.text)) this.nameWords = 1;
        if (word.text === 'coproc') this.coproc = command;
        return;
      }
      if (bare('[[')) this.conditional = true;
      if (word.quoted || !PLAIN_NAME.test(word.text) || CONSTRUCT_COMMANDS.has(word.text)) this.plain = false;
    }
    if (!word.plain) this.plain = false;
    command.words.push(word);
    if (this.conditional && bare(']]')) {
      /* zsh runs a command right after `[[ ... ]]`, as in its short
         `if [[ ... ]] git push`. */
      this.conditional = false;
      this.end();
    }
  }

  private end(): void {
    const command = this.current;
    if (command.words.length > 0 || command.assignments.length > 0) this.reading.commands.push(command);
    this.current = newCommand(this.inWord);
    this.nameWords = 0;
  }

  /* One word from here, or null when an operator starts here. */
  private word(): ShellWord | null {
    const { src } = this;
    const start = this.i;
    const word: WordBuilder = { text: '', expands: false, splits: false, globs: false, plain: true, quoted: false };
    while (this.i < src.length) {
      const c = src[this.i];
      if (c === ' ' || c === '\t' || c === '\n') break;
      if ((c === '<' || c === '>') && src[this.i + 1] === '(' && this.i === start) {
        this.substitution(this.i + 2);
        word.plain = false;
        word.expands = true;
        word.text += src.slice(start, this.i);
      } else if (OPERATOR_CHARS.has(c)) {
        break;
      } else if (c === '\\') {
        /* An escaped character, or a line continuation, which joins the
           word to the next line. */
        word.plain = false;
        if (src[this.i + 1] !== '\n') {
          word.quoted = true;
          word.text += src[this.i + 1] ?? '';
        }
        this.i += 2;
      } else if (c === "'") {
        word.quoted = true;
        const close = src.indexOf("'", this.i + 1);
        if (close < 0) word.plain = false;
        const end = close < 0 ? src.length : close;
        word.text += src.slice(this.i + 1, end);
        this.i = end + 1;
      } else if (c === '"') {
        this.i += 1;
        this.doubleQuoted(word);
      } else if (c === '`') {
        this.backquote(word);
        word.splits = true;
      } else if (c === '$') {
        this.dollar(word, false);
      } else {
        if (!PLAIN_CHAR.test(c)) word.plain = false;
        if ('*?['.includes(c) || (c === '~' && this.i === start)) word.expands = true;
        if ('*?[{'.includes(c)) word.globs = true;
        word.text += c;
        this.i += 1;
      }
    }
    this.i = Math.min(this.i, src.length);
    /* Nothing, or only line continuations. */
    if (this.i === start || (word.text === '' && !word.quoted)) return null;
    return {
      text: word.text,
      raw: src.slice(start, this.i),
      expands: word.expands,
      splits: word.splits,
      globs: word.globs,
      plain: word.plain,
      quoted: word.quoted,
    };
  }

  private doubleQuoted(word: WordBuilder): void {
    const { src } = this;
    word.quoted = true;
    while (this.i < src.length) {
      const c = src[this.i];
      if (c === '"') {
        this.i += 1;
        return;
      }
      if (c === '\\') {
        word.plain = false;
        const next = src[this.i + 1];
        if (next === '\n') this.i += 2;
        else if (next !== undefined && '$`"\\'.includes(next)) {
          word.text += next;
          this.i += 2;
        } else {
          word.text += c;
          this.i += 1;
        }
      } else if (c === '`') {
        this.backquote(word);
      } else if (c === '$') {
        this.dollar(word, true);
      } else {
        word.text += c;
        this.i += 1;
      }
    }
    word.plain = false;
  }

  /* `$` and what follows it: an expansion, which stays as written, or an
     ANSI-C string. */
  private dollar(word: WordBuilder, quoted: boolean): void {
    const { src } = this;
    const start = this.i;
    const next = src[this.i + 1];
    /* Whether the expansion may make several words in double quotes too:
       `"$@"`, `"${a[@]}"`, and zsh's `"${(f)a}"` and `"${=a}"`. */
    let splitsQuoted = false;
    word.plain = false;
    if (next === "'" && !quoted) {
      this.ansiC(word);
      return;
    }
    if (next === '"' && !quoted) {
      this.i += 2;
      this.doubleQuoted(word);
      return;
    }
    if (next === '(') {
      const arithmetic = src[this.i + 2] === '(';
      this.substitution(this.i + (arithmetic ? 3 : 2));
      if (arithmetic && src[this.i] === ')') this.i += 1;
    } else if (next === '{' || next === '[') {
      const close = this.closing(this.i + 2, next, next === '{' ? '}' : ']');
      const body = src.slice(this.i + 2, close);
      /* bash 5.3 and zsh 5.10 run `${ command; }` and `${| command; }` in
         the running shell. Any other `${...}` or `$[...]` is a parameter or
         arithmetic, which runs only the substitutions inside it. */
      if (next === '{' && /^[\s|]/.test(body)) this.nested(body, this.here());
      else this.expansions(body);
      splitsQuoted = next === '{' && /^[(=^~]|@/.test(body);
      this.i = Math.min(close + 1, src.length);
    } else {
      PARAMETER.lastIndex = this.i + 1;
      const name = PARAMETER.exec(src)?.[0];
      if (name === undefined) {
        /* zsh reads `$=a`, `$^a` and `$~a` as `a` with a flag, and `$=a`
           splits it even in double quotes. bash reads a plain `$`. */
        if (next === '=' || next === '^' || next === '~') {
          word.expands = true;
          word.splits = true;
        }
        word.text += '$';
        this.i += 1;
        return;
      }
      splitsQuoted = name === '@';
      this.i += 1 + name.length;
    }
    word.expands = true;
    if (!quoted || splitsQuoted) word.splits = true;
    word.text += src.slice(start, this.i);
  }

  /* Reads a command or process substitution whose commands start at `from`,
     and moves past its `)`. */
  private substitution(from: number): void {
    const close = new Reader(this.src, from, this.depth + 1, true, this.reading, true, this.subshell()).read();
    this.i = Math.min(close + 1, this.src.length);
  }

  private backquote(word: WordBuilder): void {
    const { src } = this;
    const start = this.i;
    let body = '';
    this.i += 1;
    while (this.i < src.length && src[this.i] !== '`') {
      const next = src[this.i + 1];
      if (src[this.i] === '\\' && next !== undefined && '`$\\'.includes(next)) {
        body += next;
        this.i += 2;
      } else {
        body += src[this.i];
        this.i += 1;
      }
    }
    this.i = Math.min(this.i + 1, src.length);
    this.nested(body, this.subshell());
    word.plain = false;
    word.expands = true;
    word.text += src.slice(start, this.i);
  }

  private ansiC(word: WordBuilder): void {
    const { src } = this;
    word.quoted = true;
    this.i += 2;
    while (this.i < src.length && src[this.i] !== "'") {
      if (src[this.i] !== '\\') {
        word.text += src[this.i];
        this.i += 1;
        continue;
      }
      const escape = src[this.i + 1] ?? '';
      if (Object.hasOwn(ANSI_C_ESCAPES, escape)) {
        word.text += ANSI_C_ESCAPES[escape];
        this.i += 2;
        continue;
      }
      ANSI_C_NUMBER.lastIndex = this.i + 1;
      const number = ANSI_C_NUMBER.exec(src);
      if (number === null) {
        word.text += '\\';
        this.i += 1;
        continue;
      }
      const [all, octal, hex, short, long, control] = number;
      let code: number;
      if (control !== undefined) code = control.charCodeAt(0) & 0x1f;
      else if (octal !== undefined) code = parseInt(octal, 8);
      else code = parseInt(hex ?? short ?? long ?? '0', 16);
      word.text += code <= 0x10ffff ? String.fromCodePoint(code) : '';
      this.i += 1 + all.length;
    }
    this.i = Math.min(this.i + 1, src.length);
  }

  /* The index of the bracket that closes one opened before `from`. */
  private closing(from: number, open: string, close: string): number {
    const { src } = this;
    let depth = 1;
    for (let at = from; at < src.length; at += 1) {
      const c = src[at];
      if (c === '\\') at += 1;
      else if (c === open) depth += 1;
      else if (c === close && --depth === 0) return at;
    }
    return src.length;
  }

  /* Reads text the shell expands, as a parameter's word, arithmetic in
     `$[...]` or an unquoted here-document, for the commands its
     substitutions run. */
  private expansions(text: string): void {
    const reader = new Reader(text, 0, this.depth + 1, false, this.reading, true, this.here());
    const word: WordBuilder = { text: '', expands: false, splits: false, globs: false, plain: true, quoted: false };
    while (reader.i < text.length) {
      const c = text[reader.i];
      if (c === '\\') reader.i += 2;
      else if (c === '`') reader.backquote(word);
      else if (c === '$') reader.dollar(word, true);
      else reader.i += 1;
    }
  }

  /* The commands inside a backquote, in a subshell, or `${ ...; }`, in the
     running shell. */
  private nested(text: string, scope: readonly number[]): void {
    new Reader(text, 0, this.depth + 1, false, this.reading, true, scope).read();
  }
}

function read(source: string, depth: number, dialect: ShellDialect): { reading: Reading; plain: boolean } {
  const reading: Reading = { dialect, commands: [], inputFiles: new Set(), nextScope: 0, diverged: false };
  const reader = new Reader(source, 0, depth, false, reading, false, []);
  reader.read();
  return { reading, plain: reader.plain };
}

/* The commands `source` runs, as bash reads it and, where it differs, as
   zsh does. `depth` counts the scripts it sits inside, and a source deeper
   than MAX_SHELL_DEPTH throws ShellTooDeep. */
export function parseShellScript(source: string, depth = 0): ShellScript {
  const bash = read(source, depth, 'bash');
  const zsh = read(source, depth, 'zsh');
  return {
    inputFiles: [...new Set([...bash.reading.inputFiles, ...zsh.reading.inputFiles])],
    commands: bash.reading.commands,
    zsh: zsh.reading.diverged ? zsh.reading.commands : null,
    plain: bash.plain && zsh.plain,
  };
}
