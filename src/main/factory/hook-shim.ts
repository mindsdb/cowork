import { randomUUID } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { UNCHECKED_DENY } from './codex-shell-check';
import { CODEX_SHELL_HOOK_ARG } from './cowork-hook';
import { CODEX_SHELL_HELPER } from './session-files';

function shellLiteral(value: string): string {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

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

/** Install again for every checkout start: the executable and compiled entry
 * may have moved since the last launch, while the command in Claude's settings
 * stays at the same account-local path. */
export function installHookShim(
  accountHome: string,
  electron = process.execPath,
  helper = join(__dirname, 'cowork-hook.js'),
  relay?: { client: string; socketPath: string },
): void {
  const bin = helperBin(accountHome);

  // An empty environment keeps Node debug and bootstrap options from tracing
  // the HTTP header or running other code in the process that handles it.
  const args = shellLiteral(electron) + ' ' + shellLiteral(helper) + ' "$@"';
  const lines = ['#!/bin/sh'];
  /* The token stays out of process arguments. The pipe carries only the
     hook credential to fd 3 of the clean helper. fd 4 preserves Codex's
     JSON stdin across the pipe and is closed before starting Electron. */
  lines.push('if [ "$#" -eq 1 ] && [ "$1" = codex ]; then',
    '  case "$COWORK_HOOK_TOKEN" in \'\'|*[!A-Za-z0-9_-]*) exit 0 ;; esac',
    '  [ "${#COWORK_HOOK_TOKEN}" -le 128 ] || exit 0',
    '  { printf %s "$COWORK_HOOK_TOKEN" | /usr/bin/env -i ELECTRON_RUN_AS_NODE=1 '
      + shellLiteral(electron) + ' ' + shellLiteral(helper) + ' codex ' + shellLiteral(join(accountHome, 'factory'))
      + ' 3<&0 0<&4 4<&-; } 4<&0',
    '  exit 0', 'fi');
  if (relay) {
    const client = shellLiteral(relay.client);
    const socket = shellLiteral(relay.socketPath);
    lines.push('if [ -S ' + socket + ' ] && [ -x ' + client + ' ]; then',
      '  exec /usr/bin/env -i ' + client + ' ' + socket + ' ' + args, 'fi');
  }
  lines.push('exec /usr/bin/env -i ELECTRON_RUN_AS_NODE=1 ' + args, '');
  replaceHelper(bin, 'cowork-hook', lines.join('\n'));
}

/* A Codex tab's shell check (codex-shell-check.ts), which Codex runs before
   each command of its shell tool. It runs the helper as cowork-hook's cold
   form does, past the relay, whose client answers only Claude's hooks.
   Codex runs the command when a hook fails, so when Electron or the helper
   is gone, or the helper fails, the script prints the check's own deny. */
function codexShellHelperScript(electron: string, helper: string): string {
  const run = '/usr/bin/env -i ELECTRON_RUN_AS_NODE=1 ' + shellLiteral(electron) + ' ' + shellLiteral(helper) + ' ' + CODEX_SHELL_HOOK_ARG;
  return [
    '#!/bin/sh',
    'if [ -x ' + shellLiteral(electron) + ' ] && [ -f ' + shellLiteral(helper) + ' ] && answer=$(' + run + '); then',
    '  printf \'%s\' "$answer"',
    '  exit 0',
    'fi',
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
