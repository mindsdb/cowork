/*
 * The agent CLIs the factory launches, as desktop main reads them for the
 * Factory health pane: what `claude --version` and `codex --version` print on
 * the login shell's PATH right now. The reader is
 * src/main/factory/cli-versions.ts; the preload bridge is `factoryHealth`.
 * The same bridge reads the models the installed Codex ships with, for the
 * "Codex · your sign-in" model menu (src/main/factory/codex-models.ts).
 */

import type { CodexEffortLevel } from './factory-contract';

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

/* One model in the catalog the installed Codex ships with: the id Codex
   takes as `-m`, Codex's own name for it, and the effort levels it offers, in
   CODEX_EFFORT_LEVELS order. */
export interface CodexBundledModel {
  readonly id: string;
  readonly name: string;
  readonly efforts: readonly CodexEffortLevel[];
}

/* `models`: the listed models in Codex's own order, possibly none.
   `not_installed` and `failed` as in CliVersionRead, where `failed` also
   covers output that isn't a catalog Cowork can read. */
export type CodexModelsRead =
  | { readonly kind: 'models'; readonly models: readonly CodexBundledModel[] }
  | { readonly kind: 'not_installed' }
  | { readonly kind: 'failed' };

/* The oldest Claude Code whose telemetry and hooks let Cowork record a tab in full. */
export const MIN_RECORDED_CLAUDE_CODE_VERSION = '2.1.310';
/* The oldest Claude Code that takes Ultracode at any effort. An older one
   takes it only through the xhigh effort flag. */
export const FLEXIBLE_ULTRACODE_CLAUDE_CODE_VERSION = '2.1.284';
/* Mirrored in cowork-server's cowork/factory/contract.py
   (CODEX_TAB_INBOX_ANSWERS_VERSION). The oldest Codex CLI whose telemetry
   and hooks let Cowork record a tab in full, and whose permission asks an
   Inbox answer can decide. The sidecar keeps an older release's asks in the
   terminal, and the launch warns below it (codex_below_minimum). */
export const MIN_RECORDED_CODEX_VERSION = '0.173.0';

/* A dotted version's numeric parts, and whether a prerelease suffix such as
   "-alpha.1" follows them. */
function versionParts(version: string): { readonly parts: readonly number[]; readonly prerelease: boolean } {
  const dash = version.indexOf('-');
  const core = dash === -1 ? version : version.slice(0, dash);
  return { parts: core.split('.').map(Number), prerelease: dash !== -1 };
}

/* Whether dotted version `version` is older than `minimum`, part by part. A
   prerelease, such as 0.173.0-alpha.1, is older than its own release,
   0.173.0; two prereleases of one release compare as equal. */
export function isOlderVersion(version: string, minimum: string): boolean {
  const left = versionParts(version);
  const right = versionParts(minimum);
  for (let i = 0; i < Math.max(left.parts.length, right.parts.length); i += 1) {
    const a = left.parts[i] ?? 0;
    const b = right.parts[i] ?? 0;
    if (a !== b) return a < b;
  }
  return left.prerelease && !right.prerelease;
}

export type PersonalHarness = 'claudeOwn' | 'codexOwn';
export type HarnessSignInState = 'signed_in' | 'signed_out' | 'unknown';

/* The preload's `factoryHealth` member. */
export interface FactoryHealthBridge {
  /* What each CLI's `--version` prints now. Read fresh on every call, since
     the installed CLI is what the next agent launches. */
  cliVersions(): Promise<FactoryCliVersions>;
  /* What `codex debug models --bundled` lists now, read fresh on every call.
     Absent on an older shell, so the window calls it with `?.`. */
  codexModels?(): Promise<CodexModelsRead>;
  /* Only desktop main reads the CLI's output. Older shells omit both operations. */
  personalSignInStatus?(harness: PersonalHarness): Promise<HarnessSignInState>;
  openPersonalSignIn?(harness: PersonalHarness): Promise<boolean>;
}
