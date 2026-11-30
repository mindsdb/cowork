import { execFileSync, spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { join, relative } from 'node:path';

// The unpacked app is an input artifact. Inspect every entry before modifying
// any bytes and leave the elevation helper to NSIS, which supplies its own copy.
export function windowsPayloadExecutables(payload) {
  const script = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$pending = [Collections.Generic.Stack[IO.FileSystemInfo]]::new()
$pending.Push((Get-Item -LiteralPath $env:COWORK_SIGNING_PAYLOAD -Force))
$files = [Collections.Generic.List[string]]::new()
while ($pending.Count) {
  $item = $pending.Pop()
  if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.LinkType -eq 'HardLink') {
    throw "Linked entry in Windows signing payload: $($item.FullName)"
  }
  if ($item -is [IO.DirectoryInfo]) {
    foreach ($child in $item.EnumerateFileSystemInfos()) { $pending.Push($child) }
  } elseif ($item.Extension -eq '.exe') {
    $files.Add($item.FullName)
  }
}
ConvertTo-Json -InputObject $files.ToArray() -Compress`;
  const files = JSON.parse(execFileSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', script], {
    env: { ...process.env, COWORK_SIGNING_PAYLOAD: payload }, encoding: 'utf8',
  }));
  // Resolve Windows short names only after the original path has passed the link check.
  const elevate = join(realpathSync.native(payload), 'resources', 'elevate.exe');
  return files.map(file => realpathSync.native(file)).filter(file => relative(elevate, file) !== '');
}

// Only the signing callback needs these credentials. In particular, NSIS runs
// a generated program to create the uninstaller, and it inherits the environment.
export function createWindowsSigner(toolDir) {
  if (!toolDir) throw new Error('CODE_SIGN_TOOL_PATH is required for signed Windows builds.');
  const args = [];
  for (const [variable, option] of Object.entries({
    SSL_USERNAME: 'username', SSL_PASSWORD: 'password',
    SSL_CREDENTIAL_ID: 'credential_id', SSL_TOTP_SECRET: 'totp_secret',
  })) {
    const value = process.env[variable];
    if (!value) throw new Error(`Required eSigner credential ${variable} is missing.`);
    args.push(`-${option}=${value}`);
    delete process.env[variable];
  }
  return async ({ path, hash }) => {
    if (hash !== 'sha256') throw new Error(`Unexpected Windows signing hash: ${hash}`);
    // Use Java directly: the vendor batch launcher expands shell metacharacters.
    // Never print an error object containing the command arguments.
    const signed = spawnSync(join(process.env.JAVA_HOME, 'bin', 'java.exe'), [
      '-Xmx1024m', '-jar', join(toolDir, 'jar', 'code_sign_tool-1.3.2.jar'),
      'sign', ...args, `-input_file_path=${path}`, '-override=true',
    ], { cwd: toolDir, stdio: 'ignore', timeout: 300_000, windowsHide: true });
    if (signed.status !== 0) throw new Error(`eSigner failed for ${path} (${signed.error?.code ?? signed.status}).`);
    const { assertWindowsSignature, readWindowsSignatures } = await import('./windows-signatures.mjs');
    const [report] = await readWindowsSignatures(path);
    assertWindowsSignature(report);
    console.log(`Signed and timestamped ${path} as ${report.signerSubject}`);
  };
}
