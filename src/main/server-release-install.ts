import { app } from 'electron';
import { createHash } from 'node:crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as tls from 'tls';
import { PYTHON_RANGE } from './uv-paths';

/** The release helper downloads with Python's urllib before the server runs.
 *  Managed Python on macOS misses Keychain roots. On Windows it sees the
 *  native stores, but a fresh machine can still lack PyPI's public root. */
function installerTrustArgs(): string[] {
  const mac = process.platform === 'darwin' && app.isPackaged;
  if (!mac && process.platform !== 'win32') return [];
  const roots = mac ? [...tls.rootCertificates, ...tls.getCACertificates('system')] : tls.rootCertificates;
  const bundle = roots.join('\n') + '\n';
  const file = path.join(app.getPath('userData'), mac ? 'system-roots.pem' : 'public-roots.pem');
  /* Replace any old link without following it. The helper verifies the
   * exact bytes it loads against the digest passed directly here. */
  fs.rmSync(file, { force: true });
  fs.writeFileSync(file, bundle, { flag: 'wx', mode: 0o600 });
  return ['--ca-file', file, '--ca-sha256', createHash('sha256').update(bundle).digest('hex')];
}

/** The same release-contract consumer wraps fresh installs, repairs and rollback. */
export function lockedServerInstallArgs(uv: string, installArgs: string[]): string[] {
  // A developer's explicit custom source remains an opt-out from release installs.
  if (process.env.COWORK_SERVER_PACKAGE) return installArgs;
  const script = app.isPackaged
    ? path.join(process.resourcesPath, 'install_release_server.py')
    : path.join(app.getAppPath(), 'scripts', 'install_release_server.py');
  return [
    'run', '--no-project', '--no-config', '--python', PYTHON_RANGE,
    script, '--uv', uv, ...installerTrustArgs(), '--', ...installArgs,
  ];
}
