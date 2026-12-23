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
 * telemetry on or route it, so they aren't read. Server-managed settings
 * aren't read for this choice either.
 *
 * The choice uses only enablement, selectors and destination keys. A hosted
 * tab can also inherit the personal exporter's OTEL options in its process
 * environment. They stay in memory and never enter Cowork's session files.
 *
 * A settings file that is there but can't be read or parsed gives a typed
 * failure, never 'cowork', since Cowork can't tell whether it turns the
 * user's telemetry on. The launch then leaves the block out
 * (TELEMETRY_WHEN_UNREADABLE): a block written wrongly takes over the user's
 * telemetry and sends Cowork's variables to the user's collector, while a
 * block left out wrongly costs only this agent's telemetry in Cowork, and its
 * hooks still report.
 */

import * as path from 'path';
import {
  diskConfigFiles, isObject, isTruthy, managedConfigFiles, managedProfileFiles, parseClaudeConfig, settingsValue, type ManagedProfileSources,
} from './permission-keys';
import type { TelemetryChoice } from '../../shared/factory-contract';
import { sanitizedParentEnv } from '../agent-env';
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
/* Errors that mean no file is there to apply. */
const ABSENT_CODES = new Set(['ENOENT']);

export interface TelemetrySources extends ManagedProfileSources {
  /* The tab's environment, from buildTabEnv() in launch-env.ts. */
  readonly tabEnv: Readonly<Record<string, string>>;
  /* The user's Claude Code config folder, whose settings.json is read:
     ownClaudeConfig() in coding-resume.ts gives it from the tab's
     environment. */
  readonly configDir: string;
  readonly managedDir?: string;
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

function layerFromJson(text: string, file: string, platform: NodeJS.Platform, includeExporterEnv = false): SettingsLayer {
  let parsed: unknown;
  try {
    parsed = parseClaudeConfig(text, true);
  } catch {
    return { ok: false, reason: 'invalid', file };
  }
  if (!isObject(parsed)) return { ok: false, reason: 'invalid', file };
  if (parsed.env === undefined) return { ok: true, values: {} };
  if (!isObject(parsed.env)) return { ok: false, reason: 'invalid', file };
  if (!includeExporterEnv) return { ok: true, values: telemetryValues(parsed.env, platform) };
  const values: Record<string, string> = {};
  for (const [key, raw] of Object.entries(parsed.env)) {
    const name = platform === 'win32' ? key.toUpperCase() : key;
    const value = settingsValue(raw);
    if ((name === ENABLE || /^OTEL_[A-Z0-9_]+$/.test(name)) && value !== undefined) values[name] = value;
  }
  return { ok: true, values };
}

async function readSettingsLayer(
  file: string, platform: NodeJS.Platform, includeExporterEnv = false,
  readText = (maxBytes: number) => diskConfigFiles.readText(file, maxBytes),
): Promise<SettingsLayer> {
  let text: string;
  try {
    text = await readText(SETTINGS_FILE_LIMIT);
  } catch (error) {
    if (ABSENT_CODES.has((error as NodeJS.ErrnoException).code ?? '')) return { ok: true, values: {} };
    return { ok: false, reason: 'unreadable', file };
  }
  return layerFromJson(text, file, platform, includeExporterEnv);
}

/* The managed and user settings layers, highest first. */
async function settingsLayers(sources: TelemetrySources, platform: NodeJS.Platform, user?: SettingsLayer): Promise<SettingsLayer[]> {
  const layers: SettingsLayer[] = [];
  for (const profile of managedProfileFiles({ ...sources, platform })) {
    layers.push(await readSettingsLayer(profile.path, platform, false, profile.readText));
  }
  const managedDir = sources.managedDir ?? managedSettingsDir(platform);
  let managedFiles: string[];
  try {
    managedFiles = await managedConfigFiles(managedDir, diskConfigFiles);
  } catch {
    return [...layers, { ok: false, reason: 'unreadable', file: path.join(managedDir, 'managed-settings.d') }];
  }
  for (const file of managedFiles) layers.push(await readSettingsLayer(file, platform));
  layers.push(user ?? await readSettingsLayer(path.join(sources.configDir, 'settings.json'), platform));
  return layers;
}

/** A hosted tab gets a separate Claude profile. Carry the personal exporter's
 * settings into that process and read the choice against the actual profile.
 * A project with its own collector supplies its own destination and headers. */
export async function hostedTelemetryEnvironment(sources: TelemetrySources, hostedDir: string): Promise<{
  env: Record<string, string>; choice: TelemetryChoice;
}> {
  const platform = sources.platform ?? process.platform;
  const [personal, hosted] = await Promise.all([
    readSettingsLayer(path.join(sources.configDir, 'settings.json'), platform, true),
    readSettingsLayer(path.join(hostedDir, 'settings.json'), platform),
  ]);
  const env = { ...sources.tabEnv };
  if (!personal.ok || !hosted.ok) return { env, choice: TELEMETRY_WHEN_UNREADABLE };
  const inherited = { ...telemetryValues(env, platform), ...personal.values };
  const changedDestination = ENDPOINTS.some(name => {
    const destination = hosted.values[name]?.trim();
    return destination && destination !== inherited[name]?.trim();
  });
  for (const [name, value] of Object.entries(sanitizedParentEnv(personal.values, { forClaudeCode: true }))) {
    if (value === undefined || (changedDestination && name !== ENABLE && !SELECTORS.some(selector => selector === name))) continue;
    env[envKey(env, name) ?? name] = value;
  }
  const layers = await settingsLayers({ ...sources, configDir: hostedDir }, platform, hosted);
  const read = choiceFromLayers(env, layers);
  const choice = read.ok ? read.choice : TELEMETRY_WHEN_UNREADABLE;
  // Personal headers and options belong to the user's exporter alone.
  return { env: choice === 'user_exporter' ? env : { ...sources.tabEnv }, choice };
}

export async function readTelemetryChoice(sources: TelemetrySources): Promise<TelemetryChoiceRead> {
  const platform = sources.platform ?? process.platform;
  return choiceFromLayers(sources.tabEnv, await settingsLayers(sources, platform));
}

function choiceFromLayers(tabEnv: Readonly<Record<string, string>>, layers: SettingsLayer[]): TelemetryChoiceRead {
  const effective: TelemetryValues = {};
  for (const name of TELEMETRY_KEYS) {
    const key = envKey(tabEnv, name);
    if (key !== undefined) effective[name] = tabEnv[key];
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
