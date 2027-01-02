/*
 * The models the installed Codex ships with, for the "Codex · your sign-in"
 * model menu: what `codex debug models --bundled` prints. It runs as
 * cli-versions.ts runs `codex --version`: fresh on every call, found on the
 * login shell's PATH, in the app-stripped parent environment, and here from
 * the home folder with stdin closed and a timeout that ends in SIGKILL.
 *
 * `--bundled` dumps the catalog built into the binary and skips Codex's
 * refresh, so the read needs no sign-in: Codex 0.175.0 opens no
 * `$CODEX_HOME/auth.json` for it, and prints the same catalog with no
 * network. The refreshed list, which says what the user's account runs,
 * would need the user's login, and Cowork never reads it. So the menu can
 * list a model the account can't run.
 */

import { execFile } from 'child_process';
import { homedir } from 'os';
import type { CodexBundledModel, CodexModelsRead } from '../../shared/factory-cli';
import { CODEX_EFFORT_LEVELS, MODEL_ID_PATTERN } from '../../shared/factory-contract';
import { sanitizedParentEnv } from '../agent-env';
import { getEnvPath, lookUpOnPath, primeLoginShellPath } from '../uv-paths';

const CODEX_MODELS_TIMEOUT_MS = 10_000;
/* Codex 0.175.0 prints about 900 KB, most of it each model's instructions. */
const CODEX_MODELS_OUTPUT_BYTES = 16 * 1024 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/* A catalog entry the menu lists, or null for one it leaves out: a model
   Codex hides from its own picker, an id the launch would refuse as `-m`, or
   an entry without the fields Codex 0.175.0 prints. Levels Cowork doesn't
   pass to Codex are dropped. */
function listedModel(entry: unknown): CodexBundledModel | null {
  if (!isRecord(entry) || entry.visibility !== 'list') return null;
  const { slug, display_name: name, supported_reasoning_levels: levels } = entry;
  if (typeof slug !== 'string' || !MODEL_ID_PATTERN.test(slug) || !Array.isArray(levels)) return null;
  const offered = new Set(levels.map(level => (isRecord(level) ? level.effort : undefined)));
  return {
    id: slug,
    name: typeof name === 'string' && name.trim() !== '' ? name : slug,
    efforts: CODEX_EFFORT_LEVELS.filter(level => offered.has(level)),
  };
}

/* Codex's own order: `priority` ascending, then the order printed. */
function rank(entry: unknown): number {
  const priority = isRecord(entry) ? entry.priority : undefined;
  return typeof priority === 'number' && Number.isFinite(priority) ? priority : Number.MAX_SAFE_INTEGER;
}

/** The listed models in `codex debug models --bundled` output, once each, or
 * null when the output isn't JSON with a `models` array. */
export function codexModelsFromCatalog(stdout: string): readonly CodexBundledModel[] | null {
  let catalog: unknown;
  try {
    catalog = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!isRecord(catalog) || !Array.isArray(catalog.models)) return null;
  const ranked = catalog.models.flatMap((entry: unknown, at) => {
    const model = listedModel(entry);
    return model ? [{ model, priority: rank(entry), at }] : [];
  });
  ranked.sort((a, b) => a.priority - b.priority || a.at - b.at);
  const seen = new Set<string>();
  const models: CodexBundledModel[] = [];
  for (const { model } of ranked) {
    if (seen.has(model.id)) continue;
    seen.add(model.id);
    models.push(model);
  }
  return models;
}

function runBundledCatalog(codexPath: string): Promise<string | null> {
  return new Promise((resolve) => {
    const child = execFile(
      codexPath,
      ['debug', 'models', '--bundled'],
      {
        env: { ...sanitizedParentEnv(process.env), PATH: getEnvPath() },
        cwd: homedir(),
        timeout: CODEX_MODELS_TIMEOUT_MS,
        killSignal: 'SIGKILL',
        maxBuffer: CODEX_MODELS_OUTPUT_BYTES,
        encoding: 'utf8',
      },
      (error, stdout) => resolve(error ? null : String(stdout)),
    );
    child.stdin?.end();
  });
}

/* The models the installed Codex ships with. A run that errors or prints no
   catalog this reads answers `failed`, and the menu keeps Codex's own
   default. */
export async function readCodexBundledModels(): Promise<CodexModelsRead> {
  await primeLoginShellPath();
  const found = await lookUpOnPath('codex');
  if (found.kind === 'not_found') return { kind: 'not_installed' };
  if (found.kind === 'failed') return { kind: 'failed' };
  const stdout = await runBundledCatalog(found.path);
  const models = stdout === null ? null : codexModelsFromCatalog(stdout);
  return models ? { kind: 'models', models } : { kind: 'failed' };
}
