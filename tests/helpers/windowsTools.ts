/*
 * The Windows tools Cowork's private-folder code runs, as the fakes in its
 * main-process tests answer for them: whoami reports the user's SID,
 * PowerShell's owner read reports Get-Acl's SDDL, or that it is a link, for
 * each path in its list file (`readWindowsOwners` in src/main/private-files.ts),
 * and its link owner read reports each link's own owner (`readLinkOwners`).
 */
import * as fs from 'fs';
import * as path from 'path';

const SYSTEM32 = path.win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');

export const ICACLS = path.win32.join(SYSTEM32, 'icacls.exe');
export const POWERSHELL = path.win32.join(SYSTEM32, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
export const WHOAMI = path.win32.join(SYSTEM32, 'whoami.exe');

/** whoami /user /fo csv /nh's one line for the account with `sid`. */
export function whoamiAnswer(sid: string): string {
  return `"desktop-example\\example","${sid}"\r\n`;
}

/** What an owner read reports for one path: its owner's SID or SDDL alias,
 *  `link` when PowerShell names it a junction or a symbolic link, `denied`
 *  when the user may not read its security, `gone` when it was removed before
 *  the read, or `{ sddl }`, Get-Acl's whole security descriptor for it. */
export type FakeOwner = string | 'link' | 'denied' | 'gone' | { sddl: string };

/** The paths an owner read asks about, read from its list file while the call
 *  runs, or undefined for any other PowerShell script. */
export function ownerReadPaths(env: Record<string, string> | undefined): string[] | undefined {
  const file = env?.COWORK_PRIVATE_PATHS_FILE;
  return file === undefined ? undefined : fs.readFileSync(file, 'utf8').split('\n');
}

/** The owner read's output for `paths`, one line each, as Get-Acl's SDDL:
 *  for an owner alone, a list that grants SYSTEM, Administrators and that
 *  owner. */
export function ownerReadAnswer(paths: readonly string[], ownerOf: (entry: string) => FakeOwner): string {
  const lines = paths.map((entry) => {
    const owner = ownerOf(entry);
    if (typeof owner === 'object') return `sddl:${owner.sddl}`;
    if (owner === 'link' || owner === 'denied' || owner === 'gone') return owner;
    return `sddl:O:${owner}G:${owner}D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${owner})`;
  });
  return `${lines.join('\r\n')}\r\n`;
}

/** The PowerShell script a call ran, decoded from its -EncodedCommand. */
export function powershellScript(args: readonly string[]): string {
  return Buffer.from(args[args.indexOf('-EncodedCommand') + 1], 'base64').toString('utf16le');
}

/** The paths a link owner read asks about (`readLinkOwners` in
 *  src/main/private-files.ts), read from its list file while the call runs,
 *  or undefined for any other PowerShell script. */
export function linkOwnerReadPaths(env: Record<string, string> | undefined): string[] | undefined {
  const file = env?.COWORK_LINK_PATHS_FILE;
  return file === undefined ? undefined : fs.readFileSync(file, 'utf8').split('\n');
}

/** The link owner read's output for `paths`, one line each: `sid:<SID>` for
 *  the link's own owner, or `denied`. */
export function linkOwnerReadAnswer(paths: readonly string[], ownerOf: (entry: string) => string): string {
  return `${paths.map((entry) => {
    const owner = ownerOf(entry);
    return owner === 'denied' || owner === 'gone' ? owner : `sid:${owner}`;
  }).join('\r\n')}\r\n`;
}

/** What `icacls <entry> /save <file>` writes to its file: the entry's name,
 *  then its access list `sddl`, each on a line of its own, in UTF-16 with a
 *  byte order mark, as icacls writes them. */
export function writeSavedList(args: readonly string[], sddl: string): void {
  fs.writeFileSync(args[2], Buffer.from(`\ufeff${path.basename(args[0])}\r\n${sddl}\r\n`, 'utf16le'));
}

/** What an `icacls <parent> /restore <file>` call sets: the name of the
 *  entry in `parent` whose list it replaces, as the file holds it, and that
 *  list in SDDL (`replaceOwnList` in src/main/private-files.ts). */
export interface RestoredList {
  name: string;
  sddl: string;
}

/** The list a `/restore` call sets, read from its file while the call runs,
 *  or undefined for any other icacls call. */
export function restoredList(args: readonly string[]): RestoredList | undefined {
  if (!args.includes('/restore')) return undefined;
  const [name, sddl] = fs.readFileSync(args[2]).toString('utf16le').split('\r\n');
  return { name, sddl };
}

/** A `/restore` call's list, with the folder it ran on, which holds the
 *  entry the list is for. */
export interface RestoredEntryList extends RestoredList {
  parent: string;
}

/** `restoredList`, with the folder the call ran on. */
export function restoredEntryList(args: readonly string[]): RestoredEntryList | undefined {
  const restored = restoredList(args);
  return restored === undefined ? undefined : { parent: args[0], ...restored };
}
