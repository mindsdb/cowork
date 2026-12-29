import { randomUUID } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { LINUX_FACTORY_MARKER, LINUX_HOOK_SWITCHES, PACKAGED_HOOK_SWITCH } from '../../shared/factory-launch-checks';
import { UNCHECKED_DENY } from './codex-shell-check';
import { CODEX_SHELL_HOOK_ARG, SEND_GATE_HOOK_ARG } from './cowork-hook';
import { SEND_GATE_ALLOW, SEND_GATE_ANSWER, SEND_GATE_ANSWER_END, SEND_UNCHECKED, sendDeny } from './send-gate';
import { CODEX_SHELL_HELPER, SEND_GATE_HELPER } from './session-files';

function shellLiteral(value: string): string {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

export function packagedRelayClient(electron: string): string {
  return join(dirname(electron), '..', 'Resources', 'factory', 'hook-relay-client');
}

/* The file only a Factory preview holds on Linux, which has no relay client. */
export function linuxFactoryMarker(electron: string): string {
  return join(dirname(electron), 'resources', 'factory', LINUX_FACTORY_MARKER);
}

function hookCommand(electron: string, helper: string) {
  const command = shellLiteral(electron) + ' ' + shellLiteral(helper);
  const executable = '[ -x ' + shellLiteral(electron) + ' ]';
  if (helper === PACKAGED_HOOK_SWITCH) {
    // The account belongs to the desktop that installed the shim. The agent
    // may run with another HOME. A different preview can replace the app at
    // the same path, so check its Factory-only resource before starting it.
    const environment = shellLiteral('HOME=' + homedir()) + ' ';
    if (process.platform === 'linux') {
      const headless = command + ' ' + LINUX_HOOK_SWITCHES.join(' ');
      return {
        command: headless, environment, cold: environment + headless,
        available: executable + ' && [ -f ' + shellLiteral(linuxFactoryMarker(electron)) + ' ]',
      };
    }
    const available = executable + ' && [ -x ' + shellLiteral(packagedRelayClient(electron)) + ' ]';
    return { command, environment, cold: environment + command, available };
  }
  return {
    command, environment: '', cold: 'ELECTRON_RUN_AS_NODE=1 ' + command,
    available: executable + ' && [ -f ' + shellLiteral(helper) + ' ]',
  };
}

/* Reads what is left of Codex's input to its end and keeps none of it, so
   Codex's write of the input never meets a closed pipe, which Codex 0.175.0
   reports as "failed to write hook stdin". It runs in an empty environment,
   as every other child of the helpers does, so it never holds Codex's
   COWORK_HOOK_TOKEN or any other Cowork token. */
const DRAIN_STDIN = '/usr/bin/env -i /bin/cat >/dev/null';

/* The helper bin folder: this user's, and writable by no one else. */
function helperBin(accountHome: string): string {
  const bin = join(accountHome, 'bin');
  mkdirSync(bin, { recursive: true, mode: 0o700 });
  const dir = lstatSync(bin);
  if (!dir.isDirectory() || dir.uid !== process.getuid?.() || (dir.mode & 0o022) !== 0) {
    throw new Error('Factory helper directory must be owned by the current user and only writable by its owner');
  }
  return bin;
}

/* Writes `content` to a new file in `bin` and renames it over `name`, so
   a reader sees the old helper or the new one. */
function replaceHelper(bin: string, name: string, content: string): void {
  const temp = join(bin, `.${name}-` + randomUUID());
  writeFileSync(temp, content, { flag: 'wx', mode: 0o700 });
  try {
    chmodSync(temp, 0o700);
    renameSync(temp, join(bin, name));
  } finally {
    rmSync(temp, { force: true });
  }
}

/* A Codex tab's otel.headers_helper. Codex runs it with no arguments in its
   own environment, which holds COWORK_TELEMETRY_TOKEN; the commands Codex
   runs get the name blanked (codex-args.ts). It prints only a token of the
   form mintCapabilityTokens() makes, so nothing else reaches the header. */
export const OTEL_HEADERS_HELPER = [
  '#!/bin/sh',
  'case "$COWORK_TELEMETRY_TOKEN" in',
  "  ''|*[!A-Za-z0-9_-]*) exit 1 ;;",
  'esac',
  'printf \'{"Authorization":"Bearer %s"}\\n\' "$COWORK_TELEMETRY_TOKEN"',
  '',
].join('\n');

/* Written again at each launch, as installHookShim writes cowork-hook, so a
   helper whose mode drifted from 0700 is replaced rather than kept. */
export function installOtelHeadersHelper(accountHome: string): void {
  replaceHelper(helperBin(accountHome), 'cowork-otel-headers', OTEL_HEADERS_HELPER);
}

/** Refresh the account-local command when the checkout or installed app moves. */
export function installHookShim(
  accountHome: string,
  electron = process.execPath,
  helper = join(__dirname, 'cowork-hook.js'),
  relay?: { client: string; socketPath: string },
): void {
  const bin = helperBin(accountHome);

  // An empty environment keeps Node debug and bootstrap options from tracing
  // the HTTP header or running other code in the process that handles it.
  const run = hookCommand(electron, helper);
  const lines = ['#!/bin/sh'];
  /* While the relay runs: the test that its socket and native client are
     there, and the client's command, which runs the helper cold when the
     relay can't take the hook. */
  const warm = relay && {
    up: '[ -S ' + shellLiteral(relay.socketPath) + ' ] && [ -x ' + shellLiteral(relay.client) + ' ]',
    client: run.environment + shellLiteral(relay.client) + ' ' + shellLiteral(relay.socketPath) + ' ' + run.command,
  };
  /* The token stays out of process arguments and the environment. The pipe
     carries only the hook credential to fd 3 of the relay's native client,
     or of the clean helper. fd 4 preserves Codex's JSON stdin across the
     pipe and is closed before either starts. While the relay runs, the
     client hands the hook to desktop main, so no hook starts an Electron of
     its own. Without a credential of the token's form, or with no relay and
     Electron or the helper gone, the shim reads Codex's input to its end
     and exits 0 with no output. After the client or the helper returns, it
     reads what is left of the input, since either may return before the
     input's end: a client built before the Codex hook, or a helper that
     failed or whose stdin timer ran out first. */
  const quiet = '{ ' + DRAIN_STDIN + '; exit 0; }';
  const codexRun = (command: string) => '{ printf %s "$COWORK_HOOK_TOKEN" | /usr/bin/env -i ' + command + ' codex '
    + shellLiteral(join(accountHome, 'factory')) + ' 3<&0 0<&4 4<&-; } 4<&0';
  lines.push('if [ "$#" -eq 1 ] && [ "$1" = codex ]; then',
    '  case "$COWORK_HOOK_TOKEN" in \'\'|*[!A-Za-z0-9_-]*) ' + quiet + ' ;; esac',
    '  [ "${#COWORK_HOOK_TOKEN}" -le 128 ] || ' + quiet);
  if (warm) lines.push('  if ' + warm.up + '; then', '    ' + codexRun(warm.client), '    ' + quiet, '  fi');
  lines.push('  ' + run.available + ' || ' + quiet,
    '  ' + codexRun(run.cold),
    '  ' + quiet, 'fi');
  if (helper === PACKAGED_HOOK_SWITCH) lines.push(run.available + ' || ' + quiet);
  if (warm) lines.push('if ' + warm.up + '; then', '  exec /usr/bin/env -i ' + warm.client + ' "$@"', 'fi');
  lines.push('exec /usr/bin/env -i ' + run.cold + ' "$@"', '');
  replaceHelper(bin, 'cowork-hook', lines.join('\n'));
}

/* A Codex tab's shell check (codex-shell-check.ts), which Codex runs before
   each command of its shell tool. It runs the helper as cowork-hook's cold
   form does, past the relay, which runs only cowork-hook's hooks.
   Codex runs the command when a hook fails, so when Electron or the helper
   is gone, or the helper fails, the script prints the check's own deny.
   It first reads what is left of Codex's input to its end, because Codex's
   write of a large input would otherwise meet a closed pipe and fail the
   hook, and the deny with it. */
function codexShellHelperScript(electron: string, helper: string): string {
  const run = hookCommand(electron, helper);
  return [
    '#!/bin/sh',
    'if ' + run.available + ' && answer=$(/usr/bin/env -i ' + run.cold + ' ' + CODEX_SHELL_HOOK_ARG + '); then',
    '  printf \'%s\' "$answer"',
    '  exit 0',
    'fi',
    DRAIN_STDIN,
    'printf \'%s\' ' + shellLiteral(JSON.stringify(UNCHECKED_DENY)),
    '',
  ].join('\n');
}

/* Written again before each Codex spawn, so the shell check that runs is
   this build's, whichever checkout last started a sidecar on the shared
   Cowork home. */
export function installCodexShellHelper(
  accountHome: string,
  electron = process.execPath,
  helper = join(__dirname, 'cowork-hook.js'),
): void {
  replaceHelper(helperBin(accountHome), CODEX_SHELL_HELPER, codexShellHelperScript(electron, helper));
}

/* A Claude Code tab's send gate (send-gate.ts), which Claude Code runs before
   each SendMessage and SendFile, with the session's folder and its two config
   folders as arguments. It runs the helper cold, past the relay, as the shell
   check does. Claude Code takes a hook that exits 0 with no output as no
   objection, so the script exits that way only for the helper's whole allow
   line. It prints the JSON of a whole answer line, and prints the gate's
   refusal for everything else: no output, a line cut short, a helper of a
   build without the gate, or a helper that is gone or failed. */
function sendGateHelperScript(electron: string, helper: string): string {
  const run = hookCommand(electron, helper);
  const [start, end] = [shellLiteral(SEND_GATE_ANSWER), shellLiteral(SEND_GATE_ANSWER_END)];
  return [
    '#!/bin/sh',
    'if ' + run.available + ' && verdict=$(/usr/bin/env -i ' + run.cold + ' ' + SEND_GATE_HOOK_ARG + ' "$@"); then',
    '  case "$verdict" in',
    '    ' + shellLiteral(SEND_GATE_ALLOW) + ') exit 0 ;;',
    '    ' + start + "'{'*'}'" + end + ')',
    '      verdict=${verdict#' + start + '}',
    '      verdict=${verdict%' + end + '}',
    '      printf \'%s\' "$verdict"',
    '      exit 0 ;;',
    '  esac',
    'fi',
    DRAIN_STDIN,
    'printf \'%s\' ' + shellLiteral(JSON.stringify(sendDeny(SEND_UNCHECKED))),
    '',
  ].join('\n');
}

/* Written again before each Claude Code spawn, so the gate that runs is this
   build's, whichever checkout last started a sidecar on the shared Cowork
   home. */
export function installSendGateHelper(
  accountHome: string,
  electron = process.execPath,
  helper = join(__dirname, 'cowork-hook.js'),
): void {
  replaceHelper(helperBin(accountHome), SEND_GATE_HELPER, sendGateHelperScript(electron, helper));
}
