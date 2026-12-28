import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';

const require = createRequire(import.meta.url);
const { parseDn } = require('builder-util-runtime');
const defaultPublisher = require('../src/shared/windows-publisher.json');
const execute = promisify(execFile);

// Read the registered app first so a signed installer containing an unsigned app
// reports the file the user actually launches. NSIS creates its own uninstaller.
export async function readWindowsSignatures(file, { installed = false } = {}) {
  const script = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$app = $env:COWORK_VERIFY_FILE
$files = @($app)
if ($env:COWORK_VERIFY_INSTALLED -eq 'true') {
  $dir = Split-Path -LiteralPath $app
  $uninstaller = Join-Path $dir ('Uninstall ' + [IO.Path]::GetFileName($app))
  $files += $uninstaller
  $files += Get-ChildItem -LiteralPath $dir -File -Recurse -Force -Filter '*.exe' |
    Where-Object { $_.FullName -ne $app -and $_.FullName -ne $uninstaller } |
    ForEach-Object FullName
}
$reports = foreach ($file in $files) {
  if (!(Test-Path -LiteralPath $file -PathType Leaf)) {
    @{ file = $file; status = 'Missing' }
    continue
  }
  $s = Get-AuthenticodeSignature -LiteralPath $file
  @{ file = $file; status = [string]$s.Status; signerSubject = $s.SignerCertificate.Subject; timestampSubject = $s.TimeStamperCertificate.Subject }
}
ConvertTo-Json -InputObject @($reports) -Compress`;
  const { stdout } = await execute('pwsh', ['-NoProfile', '-NonInteractive', '-Command', script], {
    env: { ...process.env, COWORK_VERIFY_FILE: file, COWORK_VERIFY_INSTALLED: String(installed) },
  });
  return JSON.parse(stdout);
}

export function assertWindowsSignature(report, publisher = process.env.COWORK_WIN_PUBLISHER_CN?.trim() || defaultPublisher) {
  if (report.status !== 'Valid') throw new Error(`${report.file}: Authenticode status is ${report.status}.`);
  // Use electron-updater's DN matching, including quoted common names with commas.
  const subject = parseDn(report.signerSubject || '');
  const dn = parseDn(publisher);
  const matches = dn.size
    ? Array.from(dn).every(([key, value]) => subject.get(key) === value)
    : subject.get('CN') === publisher;
  if (!matches) throw new Error(`${report.file}: expected publisher ${publisher}, got ${report.signerSubject}.`);
  if (!report.timestampSubject) throw new Error(`${report.file}: Authenticode signature has no timestamp.`);
}
