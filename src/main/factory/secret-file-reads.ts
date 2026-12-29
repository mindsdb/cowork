import { win32 } from 'node:path';
import { parseShellScript, type ShellCommand, type ShellScript } from './shell-script';

const SSH_PRIVATE_KEY = /^(id_(rsa|dsa|ecdsa|ecdsa_sk|ed25519|ed25519_sk|xmss)|ssh_host_(rsa|dsa|ecdsa|ed25519)_key)$/;

/* Classify the name the agent actually requested without touching the file or
   resolving the path under the desktop process's own working directory. */
function protectedPath(path: unknown): string | null {
  if (typeof path !== 'string' || !path || /[/\\]$/.test(path)) return null;
  const name = win32.basename(path).toLowerCase();
  if (name === '.env' || name.startsWith('.env.')) {
    return /\.(example|sample|template)$/.test(name) ? null : path;
  }
  if (name.endsWith('.pem')) {
    const stem = name.slice(0, -'.pem'.length);
    if (/(^|[._-])(public|pub)([._-]?key)?$/.test(stem)) return null;
    // PEM also holds public certificates and bundles. Only match names identifying a private key.
    return SSH_PRIVATE_KEY.test(stem) || /(^|[._-])(private|key|privatekey|privkey\d*)$/.test(stem) ? path : null;
  }
  // Claude Code keeps its own sign-in in .credentials.json where there is no Keychain, as on Linux.
  if (name === 'secrets.auto.tfvars' || name === '.credentials.json' || /^(private|server|tls)\.key$/.test(name)) return path;
  return SSH_PRIVATE_KEY.test(name) ? path : null;
}

interface ReaderOptions {
  /* A search pattern or program is the first positional argument, unless a
     pattern or pattern-file option supplies it. */
  readonly pattern?: boolean;
  readonly patterns?: readonly string[];
  readonly patternFiles?: readonly string[];
  /* Options that take one argument which isn't a file to read. */
  readonly values?: readonly string[];
}

const GREP: ReaderOptions = {
  pattern: true, patterns: ['-e', '--regexp'], patternFiles: ['-f', '--file'],
  values: ['-A', '-B', '-C', '-D', '-d', '-m', '--after-context', '--before-context', '--context',
    '--devices', '--directories', '--max-count', '--label', '--exclude', '--exclude-dir', '--include',
    '--binary-files', '--group-separator'],
};
const RIPGREP: ReaderOptions = {
  pattern: true, patterns: ['-e', '--regexp'], patternFiles: ['-f', '--file'],
  values: ['-A', '-B', '-C', '-E', '-g', '-j', '-M', '-m', '-r', '-t', '-T', '--after-context',
    '--before-context', '--context', '--context-separator', '--encoding', '--engine', '--glob', '--iglob',
    '--threads', '--max-columns', '--max-count', '--max-depth', '--max-filesize', '--replace', '--type',
    '--type-not', '--type-add', '--type-clear', '--sort', '--sortr', '--colors', '--path-separator'],
};
const COUNT: ReaderOptions = { values: ['-n', '-c', '--lines', '--bytes'] };
const READERS = new Map<string, ReaderOptions>([
  ['cat', {}], ['head', COUNT], ['tail', COUNT], ['wc', {}],
  ['grep', GREP], ['egrep', GREP], ['fgrep', GREP], ['rg', RIPGREP],
  ['sed', { pattern: true, patterns: ['-e', '--expression'], patternFiles: ['-f', '--file'] }],
  ['awk', { pattern: true, patternFiles: ['-f'], values: ['-F', '-v'] }],
]);

type OptionArgument = 'pattern' | 'patternFile' | 'value';

function optionKind(reader: ReaderOptions, option: string): OptionArgument | undefined {
  if (reader.patterns?.includes(option)) return 'pattern';
  if (reader.patternFiles?.includes(option)) return 'patternFile';
  if (reader.values?.includes(option)) return 'value';
  return undefined;
}

/* A short option can be part of a cluster and its argument can be attached.
   A long option can take --option=value. The next word supplies a missing value. */
function optionArgument(reader: ReaderOptions, word: string): { kind: OptionArgument; value?: string } | null {
  if (word.startsWith('--')) {
    const equals = word.indexOf('=');
    const name = equals < 0 ? word : word.slice(0, equals);
    const kind = optionKind(reader, name);
    return kind ? { kind, value: equals < 0 ? undefined : word.slice(equals + 1) } : null;
  }
  for (let i = 1; i < word.length; i++) {
    const kind = optionKind(reader, '-' + word[i]);
    if (kind) return { kind, value: word.slice(i + 1) || undefined };
  }
  return null;
}

function commandReadPath({ words }: ShellCommand): string | null {
  if (!words.length) return null;
  const name = win32.basename(words[0].text);
  const reader = READERS.get(name);
  if (!reader) return null;
  const paths: string[] = [];
  let options = true;
  let takesPattern = reader.pattern;
  for (let i = 1; i < words.length; i++) {
    const word = words[i].text;
    if (options && word === '--') {
      options = false;
    } else if (options && word.startsWith('-') && word !== '-') {
      if (name === 'rg' && word === '--files') return null; // Lists names without searching file contents.
      const arg = optionArgument(reader, word);
      if (!arg) continue;
      const value = arg.value ?? words[++i]?.text;
      if (arg.kind === 'patternFile') {
        const path = protectedPath(value);
        if (path) return path;
      }
      if (arg.kind !== 'value') takesPattern = false;
    } else {
      paths.push(word);
    }
  }
  if (takesPattern) paths.shift();
  return paths.find((path) => protectedPath(path) !== null) ?? null;
}

/* The first explicitly named protected input of a supported tool. The caller
   still presents the whole tool request when asking for a decision. */
export function secretFileReadPath(toolName: string, toolInput: unknown): string | null {
  if (typeof toolInput !== 'object' || toolInput === null) return null;
  if (toolName === 'Read' && 'file_path' in toolInput) return protectedPath(toolInput.file_path);
  if (toolName === 'Grep' && 'path' in toolInput) return protectedPath(toolInput.path);
  if (toolName !== 'Bash' || !('command' in toolInput) || typeof toolInput.command !== 'string') return null;
  return secretFileReadInScript(parseShellScript(toolInput.command));
}

export function secretFileReadInScript(script: ShellScript): string | null {
  for (const file of script.inputFiles) {
    if (protectedPath(file)) return file;
  }
  for (const commands of [script.commands, script.zsh ?? []]) {
    for (const command of commands) {
      const path = commandReadPath(command);
      if (path) return path;
    }
  }
  return null;
}
