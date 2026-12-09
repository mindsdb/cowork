/*
 * What a Codex tab's launch reads from the user's config.toml, in
 * $CODEX_HOME when the tab's environment sets it to an absolute path, else in
 * ~/.codex (codexLocations() in permission-reading.ts). It reads two tables
 * and nothing else, and never opens auth.json:
 *
 * - `[otel]`: an `exporter` other than "none" is the user's own exporter, so
 *   the launch adds no telemetry overrides.
 * - `[mcp_servers]`: each Linear or GitHub server, by the rule
 *   isLinearOrGitHubServer() in permission-keys.ts applies to Claude Code's,
 *   with the tools its `tools` table names. codex-args.ts makes each of them
 *   ask first.
 *
 * A missing file reads as an empty one. A file that can't be read, isn't
 * UTF-8 or doesn't parse stops the launch, since Cowork then can't tell
 * which servers ask.
 */

import { parse as parseToml, TomlDate } from 'smol-toml';
import { diskConfigFiles, isLinearOrGitHubServer, isMissingConfig, type ConfigFiles } from './permission-keys';
import { CODEX_CONFIG_MAX_BYTES, codexLocations } from './permission-reading';

export interface CodexAskServer {
  /* The name as configured, the key under [mcp_servers]. */
  readonly name: string;
  /* The tools its own `tools` table names, which a server-wide default
     doesn't override. */
  readonly tools: readonly string[];
}

export interface CodexLaunchConfig {
  readonly userExporter: boolean;
  readonly askServers: readonly CodexAskServer[];
}

const EMPTY: CodexLaunchConfig = { userExporter: false, askServers: [] };

function isTable(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof TomlDate);
}

function text(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/* config.toml's text, or null when it doesn't parse. */
export function codexLaunchConfig(source: string): CodexLaunchConfig | null {
  let table: Record<string, unknown>;
  try {
    table = parseToml(source);
  } catch {
    return null;
  }
  const otel = Object.hasOwn(table, 'otel') ? table.otel : undefined;
  const exporter = isTable(otel) && Object.hasOwn(otel, 'exporter') ? otel.exporter : undefined;
  const servers = Object.hasOwn(table, 'mcp_servers') ? table.mcp_servers : undefined;
  const askServers: CodexAskServer[] = [];
  for (const [name, server] of isTable(servers) ? Object.entries(servers) : []) {
    if (!isTable(server)) continue;
    const args = Array.isArray(server.args) ? server.args.filter((arg): arg is string => typeof arg === 'string') : [];
    const command = [text(server.command), ...args].filter((part) => part !== null).join(' ') || null;
    if (!isLinearOrGitHubServer({ name, toolServer: name, url: text(server.url), command, source: { kind: 'user' } })) continue;
    const tools = isTable(server.tools) ? Object.keys(server.tools).sort() : [];
    askServers.push({ name, tools });
  }
  return {
    userExporter: exporter !== undefined && exporter !== 'none',
    askServers: askServers.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
  };
}

export async function readCodexLaunchConfig(
  env: Readonly<Record<string, string>>, homeDir: string, files: ConfigFiles = diskConfigFiles,
): Promise<CodexLaunchConfig | null> {
  let source: string;
  try {
    source = await files.readText(codexLocations(env, homeDir).configFile, CODEX_CONFIG_MAX_BYTES, { followLinks: true, strictUtf8: true });
  } catch (error) {
    return isMissingConfig(error) ? EMPTY : null;
  }
  return codexLaunchConfig(source);
}
