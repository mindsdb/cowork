/*
 * Detects a locally installed `claude` CLI and its version. coding-terminal.ts
 * runs it in a real PTY embedded in the task view, on the user's own sign-in.
 * readCliVersion is the one `--version` run, which factory/cli-versions.ts
 * also uses for codex.
 */
import { execFile } from 'child_process';
import type { CliVersionRead } from '../shared/factory-cli';
import { sanitizedParentEnv } from './agent-env';
import { findOnPath, getEnvPath } from './uv-paths';

export { isOlderVersion } from '../shared/factory-cli';

/* The oldest Claude Code that resumes a transcript MindsHub's models wrote.
   Before 2.1.119, interactive `--resume` reads a transcript's path as a
   session name and opens its session picker instead of the saved
   conversation. Up to 2.1.281, Claude Code sends the search results and
   citations MindsHub made up as saved, and some older versions, such as
   2.1.119, also send thinking blocks whose signatures Anthropic can't
   verify: an empty one, another provider's or an altered one. Anthropic then
   refuses the whole request. 2.1.282 and later leave such blocks out, or
   send the request again without them after the refusal. */
export const MIN_RELAUNCH_VERSION = '2.1.282';

const VERSION_TIMEOUT_MS = 10_000;

export interface ClaudeCodeDetection {
  installed: boolean;
  path: string | null;
}

/** Is the `claude` CLI on this machine's PATH? Reuses the same probe the
 * installer uses for `uv` — `where`/`which` on an augmented PATH. */
export async function detectClaudeCode(): Promise<ClaudeCodeDetection> {
  const resolved = await findOnPath('claude');
  return { installed: resolved !== null, path: resolved };
}

/* How one `<cli> --version` run goes: how long it may take, the environment
   it runs in (readCliVersion puts the detection's PATH on top), and how its
   output gives the x.y.z version. */
export interface CliVersionRun {
  readonly timeoutMs: number;
  readonly env: NodeJS.ProcessEnv;
  readonly parse: (stdout: string) => string | null;
}

/* Runs `<cliPath> --version` on the same PATH as the detection and the
   launch, so a CLI whose script starts with `#!/usr/bin/env node` finds the
   same node there. An error, a timeout or output `parse` finds no version in
   all answer `failed`. SIGKILL ends a run past its timeout, since a CLI that
   ignores SIGTERM would otherwise never call back. */
export function readCliVersion(cliPath: string, run: CliVersionRun): Promise<CliVersionRead> {
  return new Promise((resolve) => {
    execFile(
      cliPath,
      ['--version'],
      { env: { ...run.env, PATH: getEnvPath() }, timeout: run.timeoutMs, killSignal: 'SIGKILL' },
      (err, stdout) => {
        if (err) {
          resolve({ kind: 'failed' });
          return;
        }
        const version = run.parse(String(stdout));
        resolve(version ? { kind: 'version', version } : { kind: 'failed' });
      },
    );
  });
}

/* Claude Code prints its version first, as in "2.1.322 (Claude Code)". */
function claudeCodeVersionFromOutput(stdout: string): string | null {
  const match = /^\s*(\d+)\.(\d+)\.(\d+)/.exec(stdout);
  return match ? `${match[1]}.${match[2]}.${match[3]}` : null;
}

/* `claude --version` within `timeoutMs`, in the environment a Claude Code
   launch gets. */
export function readClaudeCodeVersion(claudePath: string, timeoutMs: number): Promise<CliVersionRead> {
  return readCliVersion(claudePath, {
    timeoutMs,
    env: sanitizedParentEnv(process.env, { forClaudeCode: true }),
    parse: claudeCodeVersionFromOutput,
  });
}

/* The installed CLI's version, such as "2.1.322" from "2.1.322 (Claude Code)",
   or null when `claude --version` fails or prints something else. */
export async function claudeCodeVersion(claudePath: string): Promise<string | null> {
  const read = await readClaudeCodeVersion(claudePath, VERSION_TIMEOUT_MS);
  return read.kind === 'version' ? read.version : null;
}
