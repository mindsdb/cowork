import { randomUUID } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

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

export function installOtelHeadersHelper(accountHome: string): void {
  const bin = helperBin(accountHome);
  try {
    if (readFileSync(join(bin, 'cowork-otel-headers'), 'utf8') === OTEL_HEADERS_HELPER) return;
  } catch {
    // Missing or unreadable: write it.
  }
  replaceHelper(bin, 'cowork-otel-headers', OTEL_HEADERS_HELPER);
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
  if (relay) {
    const client = shellLiteral(relay.client);
    const socket = shellLiteral(relay.socketPath);
    lines.push('if [ -S ' + socket + ' ] && [ -x ' + client + ' ]; then',
      '  exec /usr/bin/env -i ' + client + ' ' + socket + ' ' + args, 'fi');
  }
  lines.push('exec /usr/bin/env -i ELECTRON_RUN_AS_NODE=1 ' + args, '');
  replaceHelper(bin, 'cowork-hook', lines.join('\n'));
}
