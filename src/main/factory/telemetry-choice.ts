/*
 * Whether a Claude Code tab's settings.json gets Cowork's telemetry block.
 *
 * The block reaches Claude Code through --settings, which outranks the user's
 * own settings, so a block written over a user who already exports telemetry
 * would take that telemetry over. So the launch leaves it out
 * ('user_exporter') when CLAUDE_CODE_ENABLE_TELEMETRY is on and an exporter
 * selector (OTEL_LOGS_EXPORTER, OTEL_METRICS_EXPORTER or OTEL_TRACES_EXPORTER)
 * is set to something other than `none`, as Claude Code would see them without
 * the block. An explicit collector destination also preserves user routing.
 * Otherwise it writes the block ('cowork').
 *
 * Claude Code sees them in the tab's environment (launch-env.ts), with each
 * settings scope's "env" copied over it, lowest scope first (userModel() in
 * coding-resume.ts reads ANTHROPIC_MODEL the same way). The scopes read here,
 * highest first, are managed settings, then the user's own settings.json in
 * their config folder. Managed settings are the com.anthropic.claudecode
 * profile on macOS, the user's own before the machine's, then the files
 * managedConfigFiles() lists. Project and local settings can't turn
 * telemetry on or route it, so they aren't read. Server-managed settings come
 * with the user's sign-in, which Cowork never reads.
 *
 * Only enablement, selectors and destination keys are read. A settings file is parsed whole, and
 * every other key and value is dropped at once, never logged or stored.
 *
 * A settings file that is there but can't be read or parsed gives a typed
 * failure, never 'cowork', since Cowork can't tell whether it turns the
 * user's telemetry on. The launch then leaves the block out
 * (TELEMETRY_WHEN_UNREADABLE): a block written wrongly takes over the user's
 * telemetry and sends Cowork's variables to the user's collector, while a
 * block left out wrongly costs only this agent's telemetry in Cowork, and its
 * hooks still report.
 */

import { execFile } from 'node:child_process';
import * as os from 'os';
import * as path from 'path';
import { diskConfigFiles, managedConfigFiles, readConfigBytes } from './permission-keys';
import type { TelemetryChoice } from '../../shared/factory-contract';
import { envKey, managedSettingsDir } from '../coding-resume';

export type { TelemetryChoice };

export type TelemetryChoiceRead =
  | { readonly ok: true; readonly choice: TelemetryChoice }
  | { readonly ok: false; readonly reason: 'unreadable' | 'invalid'; readonly file: string };

/* The choice when a settings file can't be read or parsed. */
export const TELEMETRY_WHEN_UNREADABLE: TelemetryChoice = 'user_exporter';

const ENABLE = 'CLAUDE_CODE_ENABLE_TELEMETRY';
const SELECTORS = ['OTEL_LOGS_EXPORTER', 'OTEL_METRICS_EXPORTER', 'OTEL_TRACES_EXPORTER'] as const;
const ENDPOINTS = ['OTEL_EXPORTER_OTLP_ENDPOINT', 'OTEL_EXPORTER_OTLP_LOGS_ENDPOINT', 'OTEL_EXPORTER_OTLP_METRICS_ENDPOINT', 'OTEL_EXPORTER_OTLP_TRACES_ENDPOINT'] as const;
const TELEMETRY_KEYS = [ENABLE, ...SELECTORS, ...ENDPOINTS] as const;
type TelemetryKey = (typeof TELEMETRY_KEYS)[number];
type TelemetryValues = Partial<Record<TelemetryKey, string>>;

type SettingsLayer =
  | { readonly ok: true; readonly values: TelemetryValues }
  | { readonly ok: false; readonly reason: 'unreadable' | 'invalid'; readonly file: string };

/* The largest settings file read, as in coding-resume.ts: 1 MiB. */
const SETTINGS_FILE_LIMIT = 1024 * 1024;
const PROFILE_NAME = 'com.anthropic.claudecode.plist';
/* Errors that mean no file is there to apply. */
const ABSENT_CODES = new Set(['ENOENT']);

export interface TelemetrySources {
  /* The tab's environment, from buildTabEnv() in launch-env.ts. */
  readonly tabEnv: Readonly<Record<string, string>>;
  /* The user's Claude Code config folder, whose settings.json is read:
     ownClaudeConfig() in coding-resume.ts gives it from the tab's
     environment. */
  readonly configDir: string;
  readonly managedDir?: string;
  readonly platform?: NodeJS.Platform;
  /* The folder macOS keeps managed preferences profiles in. */
  readonly preferencesDir?: string;
  readonly plistAsJson?: (bytes: Buffer) => Promise<string>;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/* Claude Code reads a truthy variable as 1, true, yes or on, in any case.
   Reading more values as on than it does only leaves the block out more
   often, the safe side. */
function isTruthy(value: string | undefined): boolean {
  return value !== undefined && ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());
}

/* A settings "env" value as Claude Code would put it in the environment. */
function settingsValue(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return undefined;
}

/* The telemetry keys' values in a settings "env" block. Windows names ignore case,
   as envKey() matches them. */
function telemetryValues(env: Record<string, unknown>, platform: NodeJS.Platform): TelemetryValues {
  const values: TelemetryValues = {};
  for (const name of TELEMETRY_KEYS) {
    const key = platform === 'win32' ? Object.keys(env).find((candidate) => candidate.toUpperCase() === name) : name;
    const value = key !== undefined && Object.hasOwn(env, key) ? settingsValue(env[key]) : undefined;
    if (value !== undefined) values[name] = value;
  }
  return values;
}

function layerFromJson(text: string, file: string, platform: NodeJS.Platform): SettingsLayer {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'invalid', file };
  }
  if (!isObject(parsed)) return { ok: false, reason: 'invalid', file };
  if (parsed.env === undefined) return { ok: true, values: {} };
  if (!isObject(parsed.env)) return { ok: false, reason: 'invalid', file };
  return { ok: true, values: telemetryValues(parsed.env, platform) };
}

async function readSettingsLayer(file: string, platform: NodeJS.Platform): Promise<SettingsLayer> {
  let text: string;
  try {
    text = await diskConfigFiles.readText(file, SETTINGS_FILE_LIMIT);
  } catch (error) {
    if (ABSENT_CODES.has((error as NodeJS.ErrnoException).code ?? '')) return { ok: true, values: {} };
    return { ok: false, reason: 'unreadable', file };
  }
  return layerFromJson(text, file, platform);
}

/* Convert the bytes already read from the pinned file. plutil must never
   reopen an untrusted pathname. */
function plistJson(bytes: Buffer): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '--', '-'],
      { timeout: 3000, maxBuffer: SETTINGS_FILE_LIMIT }, (error, stdout) => error ? reject(error) : resolve(stdout));
    child.stdin?.on('error', reject);
    child.stdin?.end(bytes);
  });
}

async function readProfileLayer(file: string, convert: (bytes: Buffer) => Promise<string>, platform: NodeJS.Platform): Promise<SettingsLayer> {
  let bytes: Buffer;
  try {
    bytes = await readConfigBytes(file, SETTINGS_FILE_LIMIT);
  } catch (error) {
    if (ABSENT_CODES.has((error as NodeJS.ErrnoException).code ?? '')) return { ok: true, values: {} };
    return { ok: false, reason: 'unreadable', file };
  }
  try {
    const json = await convert(bytes);
    return layerFromJson(json, file, platform);
  } catch {
    return { ok: false, reason: 'unreadable', file };
  }
}

/* The managed and user settings layers, highest first. */
async function settingsLayers(sources: TelemetrySources, platform: NodeJS.Platform): Promise<SettingsLayer[]> {
  const layers: SettingsLayer[] = [];
  if (platform === 'darwin') {
    const base = sources.preferencesDir ?? '/Library/Managed Preferences';
    for (const folder of [path.join(base, os.userInfo().username), base]) {
      layers.push(await readProfileLayer(path.join(folder, PROFILE_NAME), sources.plistAsJson ?? plistJson, platform));
    }
  }
  const managedDir = sources.managedDir ?? managedSettingsDir(platform);
  let managedFiles: string[];
  try {
    managedFiles = await managedConfigFiles(managedDir, diskConfigFiles);
  } catch {
    return [...layers, { ok: false, reason: 'unreadable', file: path.join(managedDir, 'managed-settings.d') }];
  }
  for (const file of managedFiles) layers.push(await readSettingsLayer(file, platform));
  layers.push(await readSettingsLayer(path.join(sources.configDir, 'settings.json'), platform));
  return layers;
}

export async function readTelemetryChoice(sources: TelemetrySources): Promise<TelemetryChoiceRead> {
  const platform = sources.platform ?? process.platform;
  const layers = await settingsLayers(sources, platform);
  const effective: TelemetryValues = {};
  for (const name of TELEMETRY_KEYS) {
    const key = envKey(sources.tabEnv, name);
    if (key !== undefined) effective[name] = sources.tabEnv[key];
  }
  // Lowest first, so each higher scope's value replaces the one below it.
  for (const layer of [...layers].reverse()) {
    if (!layer.ok) return layer;
    Object.assign(effective, layer.values);
  }
  const exporting = SELECTORS.some((name) => {
    const value = effective[name]?.trim().toLowerCase();
    return value !== undefined && value !== '' && value !== 'none';
  });
  const routed = ENDPOINTS.some(name => Boolean(effective[name]?.trim()));
  return { ok: true, choice: routed || (isTruthy(effective[ENABLE]) && exporting) ? 'user_exporter' : 'cowork' };
}
