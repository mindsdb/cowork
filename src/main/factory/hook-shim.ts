import { randomUUID } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

function shellLiteral(value: string): string {
  return "'" + value.replaceAll("'", "'\\''") + "'";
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
  const bin = join(accountHome, 'bin');
  mkdirSync(bin, { recursive: true, mode: 0o700 });
  const dir = lstatSync(bin);
  if (!dir.isDirectory() || dir.uid !== process.getuid?.() || (dir.mode & 0o022) !== 0) {
    throw new Error('Factory helper directory must be owned by the current user and only writable by its owner');
  }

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
  const content = lines.join('\n');
  const temp = join(bin, '.cowork-hook-' + randomUUID());
  writeFileSync(temp, content, { flag: 'wx', mode: 0o700 });
  try {
    chmodSync(temp, 0o700);
    renameSync(temp, join(bin, 'cowork-hook'));
  } finally {
    rmSync(temp, { force: true });
  }
}
