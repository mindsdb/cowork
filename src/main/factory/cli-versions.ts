import type { CliVersionRead, FactoryCliVersions } from '../../shared/factory-cli';
import { sanitizedParentEnv } from '../agent-env';
import { readClaudeCodeVersion, readCliVersion } from '../coding-mode';
import { lookUpOnPath, primeLoginShellPath } from '../uv-paths';

/* Short, because the Factory health pane waits on both reads as it opens. */
const CLI_VERSION_TIMEOUT_MS = 3000;

/* Codex prints a name before its version, as in "codex-cli 0.173.0", so this
   takes the first x.y.z anywhere on the first line. */
function codexVersionFromOutput(stdout: string): string | null {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(stdout.split(/\r?\n/, 1)[0] ?? '');
  return match ? `${match[1]}.${match[2]}.${match[3]}` : null;
}

/* `cmd` on the login shell's PATH: not_installed when the lookup finds it
   isn't there, and failed when the lookup itself fails, since whether it is
   installed is then unknown. */
async function readInstalledCliVersion(cmd: string, read: (cliPath: string) => Promise<CliVersionRead>): Promise<CliVersionRead> {
  const found = await lookUpOnPath(cmd);
  if (found.kind === 'not_found') return { kind: 'not_installed' };
  if (found.kind === 'failed') return { kind: 'failed' };
  return read(found.path);
}

/* What `claude --version` and `codex --version` print now, read fresh on
   every call, since the installed CLI is what the next agent launches. Claude
   runs in the environment a Claude Code launch gets; codex runs in the
   app-stripped parent environment. The login shell's PATH is primed
   once at boot (app.ts); awaiting the prime here returns at once after that,
   and covers a pane opened before boot primed it. */
export async function readFactoryCliVersions(): Promise<FactoryCliVersions> {
  await primeLoginShellPath();
  const [claude, codex] = await Promise.all([
    readInstalledCliVersion('claude', (cliPath) => readClaudeCodeVersion(cliPath, CLI_VERSION_TIMEOUT_MS)),
    readInstalledCliVersion('codex', (cliPath) => readCliVersion(cliPath, {
      timeoutMs: CLI_VERSION_TIMEOUT_MS,
      env: sanitizedParentEnv(process.env),
      parse: codexVersionFromOutput,
    })),
  ]);
  return { claude, codex };
}
