/*
 * The agent CLIs the factory launches, as desktop main reads them for the
 * Factory health pane: what `claude --version` and `codex --version` print on
 * the login shell's PATH right now. The reader is
 * src/main/factory/cli-versions.ts; the preload bridge is `factoryHealth`.
 */

/* `not_installed`: the command isn't on the login shell's PATH.
   `failed`: it is there, but the run errored, timed out or printed no x.y.z
   version; or the PATH lookup itself failed, so whether it is there is
   unknown. */
export type CliVersionRead =
  | { readonly kind: 'version'; readonly version: string }
  | { readonly kind: 'not_installed' }
  | { readonly kind: 'failed' };

export interface FactoryCliVersions {
  readonly claude: CliVersionRead;
  readonly codex: CliVersionRead;
}

/* The oldest Claude Code whose telemetry and hooks let Cowork record a tab in full. */
export const MIN_RECORDED_CLAUDE_CODE_VERSION = '2.1.310';
/* The oldest Codex CLI whose telemetry and hooks let Cowork record a tab in full. */
export const MIN_RECORDED_CODEX_VERSION = '0.173.0';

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

/* The preload's `factoryHealth` member. */
export interface FactoryHealthBridge {
  /* What each CLI's `--version` prints now. Read fresh on every call, since
     the installed CLI is what the next agent launches. */
  cliVersions(): Promise<FactoryCliVersions>;
}
