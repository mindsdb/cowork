/*
 * Detects a locally installed `claude` CLI and its version. coding-terminal.ts
 * runs it in a real PTY embedded in the task view, on the user's own sign-in.
 */
import { execFile } from 'child_process';
import { sanitizedParentEnv } from './agent-env';
import { findOnPath, getEnvPath } from './uv-paths';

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

/* The installed CLI's version, such as "2.1.322" from "2.1.322 (Claude Code)",
   or null when `claude --version` fails or prints something else. It runs on
   the same PATH as the detection and the launch, so a `claude` whose script
   starts with `#!/usr/bin/env node` finds the same node there. */
export function claudeCodeVersion(claudePath: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      claudePath,
      ['--version'],
      { env: { ...sanitizedParentEnv(process.env, { forClaudeCode: true }), PATH: getEnvPath() }, timeout: VERSION_TIMEOUT_MS },
      (err, stdout) => {
        if (err) {
          resolve(null);
          return;
        }
        const match = /^\s*(\d+)\.(\d+)\.(\d+)/.exec(String(stdout));
        resolve(match ? `${match[1]}.${match[2]}.${match[3]}` : null);
      },
    );
  });
}

/* Whether dotted version `version` is older than `minimum`, part by part. */
export function isOlderVersion(version: string, minimum: string): boolean {
  const left = version.split('.').map(Number);
  const right = minimum.split('.').map(Number);
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const a = left[i] ?? 0;
    const b = right[i] ?? 0;
    if (a !== b) return a < b;
  }
  return false;
}
