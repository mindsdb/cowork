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
 *  the read. */
export type FakeOwner = string | 'link' | 'denied' | 'gone';

/** The paths an owner read asks about, read from its list file while the call
 *  runs, or undefined for any other PowerShell script. */
export function ownerReadPaths(env: Record<string, string> | undefined): string[] | undefined {
  const file = env?.COWORK_PRIVATE_PATHS_FILE;
  return file === undefined ? undefined : fs.readFileSync(file, 'utf8').split('\n');
}

/** The owner read's output for `paths`, one line each, as Get-Acl's SDDL. */
export function ownerReadAnswer(paths: readonly string[], ownerOf: (entry: string) => FakeOwner): string {
  const lines = paths.map((entry) => {
    const owner = ownerOf(entry);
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
