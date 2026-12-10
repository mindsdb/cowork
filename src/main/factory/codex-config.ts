/*
 * What a Codex tab's launch reads from Codex's config layers, which Codex
 * 0.175.0 merges table by table, lowest first: the system file
 * /etc/codex/config.toml, the user's config.toml in $CODEX_HOME when the
 * tab's environment sets it to an absolute path, else in ~/.codex
 * (codexLocations() in permission-reading.ts), and the .codex/config.toml of
 * the tab's folder when Codex trusts it. It reads these tables and nothing
 * else, and never opens auth.json:
 *
 * - `[otel]`, of the system and user files: an `exporter`, `trace_exporter`
 *   or `metrics_exporter` other than "none" is the user's own exporter. Codex
 *   sends the headers helper's headers to every exporter of the table, so the
 *   launch then adds no telemetry overrides.
 * - `[mcp_servers]`: each Linear or GitHub server, by isLinearOrGitHubServer()
 *   in permission-keys.ts, the rule Claude Code's servers get, with the tools
 *   every layer's `tools` table names for it. A server any layer makes a
 *   Linear or GitHub one counts. codex-args.ts makes each of them ask first.
 *   A server named `cowork` or `cowork_hooks` would merge into Cowork's own
 *   entries, so the launch refuses it.
 * - `[apps]`: each ChatGPT app's id, the tools its `tools` table names and the
 *   link ids its `links` table names, so no "approve" or reviewer a layer
 *   sets for an app, a link or a tool can outrank the launch's.
 * - `[plugins]`: each `<plugin>@<marketplace>`, which is on unless the
 *   highest layer that sets its `enabled` sets false, with the tools tables
 *   under its `mcp_servers` and the apps under its `apps` in every layer.
 *   Codex merges an enabled plugin's apps beneath the top-level `[apps]`, so
 *   their ids join the apps. The plugin's servers come from its install under
 *   $CODEX_HOME/plugins/cache, through the manifest Codex 0.175.0's
 *   find_plugin_manifest_path() picks: a root plugin.json with an Agent
 *   Plugins `$schema` first, then the first of .codex-plugin,
 *   .claude-plugin and .cursor-plugin (versionServers()). Codex runs one
 *   version of a plugin, and no file names which, so every version folder
 *   counts.
 * - `[projects."<path>"].trust_level`, of the system and user files, the
 *   user's entry for a path outranking the system file's: Codex's trust for
 *   the tab's folder. Codex 0.175.0 looks up the folder's resolved path, then
 *   the main checkout's root, and no parent folder, and never reads trust
 *   from a project file. Only a trusted folder loads its `.codex/config.toml`
 *   and `.codex/rules`. Codex also loads the file of each folder between the
 *   repository's root and the tab's folder; a tab starts at its worktree's
 *   root, so the tab's own file is the one there.
 *
 * Codex also loads its config with no folder, as for the account read it
 * makes as it starts, and that load has no project layer but still checks
 * every `-c` override. An override for a server only a project file defines
 * makes a server there with no `command` or `url`, so Codex stops ("invalid
 * transport"). For a Linear or GitHub server only a trusted folder's
 * .codex/config.toml defines, so no system or user layer defines its name,
 * the launch therefore passes that file's own transport key ahead of its
 * prompt overrides (CodexAskServer.transport): `command` for a stdio server,
 * else `url`. A `-c` value outranks the project layer, so the value is the
 * file's own, and a relative command resolves from the tab's folder as the
 * file's does. A url with a user name, a query or a fragment may hold a
 * secret, which never goes into Codex's arguments, so that server refuses
 * the launch instead (codex_project_server_url_private). A server the file
 * turns off gets no override, and so does one with neither key, since Codex
 * refuses the file itself.
 *
 * A folder with no trust entry opens Codex's own "Trust this folder?", and
 * its "Trust and continue" loads the folder's .codex/config.toml in the same
 * session, with the launch's overrides. So the read opens that file too. Its
 * apps and plugins take the overrides before Codex loads them, as do its
 * tools tables for a server a lower layer defines. A Linear or GitHub server
 * only that file defines can't: passing its transport would load the server
 * in a folder the user hasn't trusted, and its prompts alone stop Codex
 * ("invalid transport"), so it refuses the launch (codexConfigChecks()).
 *
 * Before the go, a first launch's folder may not be there yet. When the go
 * makes a worktree at a ref, the read takes the trust of the repository's
 * main checkout root, which Codex reads for a worktree with no entry of its
 * own, and the .codex/config.toml that ref holds, through Git
 * (CodexRefFolder). When the ref holds none, a work item's worktree still
 * gets the checkout's own ignored .codex/config.toml if the checkout's
 * .worktreeinclude copy takes it, so the read takes that file instead. A
 * ref that names no commit yet, as a base branch nobody fetched, gives no
 * project file: the go fetches it, and the spawn reads the worktree.
 *
 * A file that isn't there reads as an empty one. A config file that can't be
 * read, isn't UTF-8 or doesn't parse stops the launch, since Cowork then
 * can't tell which servers ask. A plugin's manifest or server file that
 * isn't a JSON object gives no servers, since Codex loads none from it, and
 * the read logs it. The project file opens with no link followed, as a
 * repository's files do in permission-keys.ts; the user's Codex folder is
 * the user's, so its own path is resolved first.
 */

import { dirname, join } from 'node:path';
import { parse as parseToml, TomlDate } from 'smol-toml';
import { diagnostic } from '../../shared/diagnostics';
import { COWORK_MCP_SERVER } from '../../shared/factory-contract';
import type { LaunchCheck } from '../../shared/factory-launch-checks';
import type { CodexPermissionReading } from '../../shared/factory-permission';
import { codexUrlMayHoldSecret, COWORK_HOOKS_SERVER, isCodexKeyPart } from './codex-args';
import { argsNameLinearOrGitHub, diskConfigFiles, isLinearOrGitHubServer, isMissingConfig, type ConfigFiles } from './permission-keys';
import {
  CODEX_CONFIG_MAX_BYTES, codexLocations, codexPermissionKeys, codexPermissionReading, NO_CODEX_KEYS, validBaseRef, type GitBlobReader,
} from './permission-reading';

/* Where Codex defines a server, which names the `-c` path that reaches it. */
export type CodexServerScope =
  /* `[mcp_servers]` of a config layer: the system file, the user's
     config.toml or a folder's .codex/config.toml. */
  | { readonly kind: 'config' }
  /* An enabled plugin's server: `plugins."<plugin>@<marketplace>".mcp_servers`. */
  | { readonly kind: 'plugin'; readonly plugin: string };

/* The transport key of a server's entry, which a `-c` override repeats. */
export interface CodexServerTransport {
  readonly key: 'command' | 'url';
  readonly value: string;
}

export interface CodexAskServer {
  /* The name as configured, the key under its scope's mcp_servers. */
  readonly name: string;
  /* The tools its own `tools` table names, which a server-wide default
     doesn't override. */
  readonly tools: readonly string[];
  readonly scope: CodexServerScope;
  /* For a server only a trusted folder's project file defines, that file's
     transport key, which the launch passes ahead of the server's prompts so
     Codex's loads with no folder still find a whole server. No other server
     has one. */
  readonly transport?: CodexServerTransport;
}

/* A ChatGPT app a layer's [apps] or an enabled plugin's `apps` names. */
export interface CodexApp {
  readonly id: string;
  /* The tools its `tools` table names. */
  readonly tools: readonly string[];
  /* The link ids its `links` table names: Codex 0.175.0 takes a link's
     settings before the app's. */
  readonly links: readonly string[];
}

/* Codex's trust for a folder: "unknown" when no layer holds an entry for
   it, so Codex asks "Trust this folder?" itself. */
export type CodexFolderTrust = 'trusted' | 'untrusted' | 'unknown';

/* The tab's folder, for its trust and its project layer. */
export interface CodexTabFolder {
  readonly cwd: string;
  /* The repository's main checkout root when it isn't `cwd`
     (mainCheckoutRoot() in launch-wiring.ts), else null. */
  readonly mainCheckoutRoot: string | null;
}

/* A worktree the go will make at a ref, read before the go. It has no trust
   entry of its own, so Codex takes its main checkout root's, and it will
   hold the .codex/config.toml the ref holds, or else the checkout's own
   ignored one when the go copies it (`includeCopy`). */
export interface CodexRefFolder {
  /* The repository checkout Git reads the ref in. */
  readonly checkout: string;
  /* The repository's main checkout root: `checkout` itself when it is one. */
  readonly mainCheckoutRoot: string;
  readonly ref: string;
  /* Whether the go copies into the worktree the ignored files the checkout's
     .worktreeinclude lists (CodexCheckout.includeCopy). */
  readonly includeCopy: boolean;
}

/* includedByCheckout() in git-read.ts: the path of `file` when the
   sidecar's .worktreeinclude copy takes it from the repository of
   `checkout` into a work item's new worktree, else null. Throws when Git
   can't answer. */
export type IncludedFileReader = (checkout: string, file: string, env: Readonly<Record<string, string>>) => Promise<string | null>;

/* A Linear or GitHub server of a folder's .codex/config.toml that the
   launch refuses. */
export interface CodexProjectServer {
  /* The project file, by its resolved path, or `<ref>:.codex/config.toml`
     for one read at a ref. */
  readonly file: string;
  readonly name: string;
}

export interface CodexLaunchConfig {
  readonly userExporter: boolean;
  readonly askServers: readonly CodexAskServer[];
  readonly apps: readonly CodexApp[];
  /* The trust of the folder the read named, or null when it named none. */
  readonly folderTrust: CodexFolderTrust | null;
  /* A Linear or GitHub server the folder's project file adds while the
     folder has no trust entry, or null. */
  readonly unloadedServer: CodexProjectServer | null;
  /* A Linear or GitHub server only the trusted folder's project file
     defines, whose url may hold a secret (codexUrlMayHoldSecret() in
     codex-args.ts), so the launch can't pass its transport, or null. */
  readonly privateUrlServer: CodexProjectServer | null;
  /* The [mcp_servers] names Cowork's own entries take. */
  readonly reservedServers: readonly string[];
  /* The ask-first keys of the user's config.toml (permission-reading.ts). */
  readonly reading: CodexPermissionReading;
}

/* One file's entry for a plugin, with the tools tables it names for the
   plugin's servers and the apps it names under the plugin. */
export interface CodexPluginEntry {
  /* `<plugin>@<marketplace>`. */
  readonly id: string;
  readonly plugin: string;
  readonly marketplace: string;
  /* The entry's `enabled`, or null when it sets none. */
  readonly enabled: boolean | null;
  readonly serverTools: ReadonlyMap<string, readonly string[]>;
  readonly apps: readonly CodexApp[];
}

/* What one config file's text says, or null when Codex wouldn't start on it. */
export interface CodexConfigFile {
  readonly userExporter: boolean;
  readonly askServers: readonly CodexAskServer[];
  /* The tools table of every [mcp_servers] entry, by its name. */
  readonly serverTools: ReadonlyMap<string, readonly string[]>;
  /* The transport key of every [mcp_servers] entry that leaves its server
     on and names one as text, by its name (transportsOf()). */
  readonly transports: ReadonlyMap<string, CodexServerTransport>;
  readonly apps: readonly CodexApp[];
  /* Every [plugins] entry with an id Codex reads, on or off. */
  readonly plugins: readonly CodexPluginEntry[];
  /* projects."<path>".trust_level, by the path as written. */
  readonly trust: ReadonlyMap<string, 'trusted' | 'untrusted'>;
  readonly reservedServers: readonly string[];
}

/* The system layer Codex 0.175.0 reads beneath the user's config.toml. */
export const CODEX_SYSTEM_CONFIG_FILE = '/etc/codex/config.toml';

const LOGGER = 'main.factory.codex-config';
const USER_EXPORTER_KEYS = ['exporter', 'trace_exporter', 'metrics_exporter'];
const RESERVED_SERVERS: readonly string[] = [COWORK_MCP_SERVER, COWORK_HOOKS_SERVER];
/* `apps._default` is the launch's own override at the top level, and
   Codex ignores it under a plugin: it is never an app. */
const DEFAULT_APP = '_default';
/* The folders of the manifests Codex 0.175.0 looks for in an installed
   plugin after the root plugin.json (versionServers()), in its order: the
   first manifest there is the plugin's. */
const PLUGIN_MANIFEST_FOLDERS = ['.codex-plugin', '.claude-plugin', '.cursor-plugin'];
/* A root plugin.json whose `$schema` starts with this is an Agent Plugins
   manifest (agent_plugin_schema_status() in Codex 0.175.0). */
const AGENT_PLUGIN_SCHEMA_PREFIX = 'https://agent-plugins.org/schemas/';
/* A folder's project file, relative to the folder. */
const PROJECT_CONFIG_PATH = '.codex/config.toml';

function isTable(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof TomlDate);
}

function own(table: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

function text(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function byName(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/* The keys of a table, such as a server's or an app's `tools`. */
function keysOf(value: unknown): string[] {
  return isTable(value) ? Object.keys(value).sort(byName) : [];
}

/* Whether a server entry is a Linear or GitHub server, by its name, url,
   command or arguments. */
function asksFirst(name: string, server: Record<string, unknown>): boolean {
  return isLinearOrGitHubServer({
    name, toolServer: name, url: text(own(server, 'url')), command: text(own(server, 'command')),
    argsNameLinearOrGitHub: argsNameLinearOrGitHub(own(server, 'args')), source: { kind: 'user' },
  });
}

/* The tools table of each entry of an `mcp_servers` map, by its name. */
function toolsByServer(servers: unknown): Map<string, readonly string[]> {
  const tools = new Map<string, readonly string[]>();
  for (const [name, server] of isTable(servers) ? Object.entries(servers) : []) {
    if (isTable(server)) tools.set(name, keysOf(own(server, 'tools')));
  }
  return tools;
}

/* The transport key of each entry of an `mcp_servers` map that leaves its
   server on: `command` for a stdio server, else `url` for an HTTP one. An
   entry with `enabled = false` has none, and so does one with neither key
   as text, which Codex refuses. */
function transportsOf(servers: unknown): Map<string, CodexServerTransport> {
  const transports = new Map<string, CodexServerTransport>();
  for (const [name, server] of isTable(servers) ? Object.entries(servers) : []) {
    if (!isTable(server) || own(server, 'enabled') === false) continue;
    const command = text(own(server, 'command'));
    const url = text(own(server, 'url'));
    if (command !== null) transports.set(name, { key: 'command', value: command });
    else if (url !== null) transports.set(name, { key: 'url', value: url });
  }
  return transports;
}

/* The Linear and GitHub servers of an `mcp_servers` map. */
function serversOf(servers: unknown, scope: CodexServerScope): CodexAskServer[] {
  const found: CodexAskServer[] = [];
  for (const [name, server] of isTable(servers) ? Object.entries(servers) : []) {
    if (isTable(server) && asksFirst(name, server)) found.push({ name, tools: keysOf(own(server, 'tools')), scope });
  }
  return found.sort((a, b) => byName(a.name, b.name));
}

/* The apps of an `apps` table, with their tools and links. */
function appsOf(apps: unknown): CodexApp[] {
  const found: CodexApp[] = [];
  for (const [id, app] of isTable(apps) ? Object.entries(apps) : []) {
    if (id !== DEFAULT_APP && isTable(app)) found.push({ id, tools: keysOf(own(app, 'tools')), links: keysOf(own(app, 'links')) });
  }
  return found.sort((a, b) => byName(a.id, b.id));
}

/* projects."<path>".trust_level, or null when Codex refuses the table:
   an entry that isn't a table, or a level other than its two. */
function trustTable(projects: unknown): Map<string, 'trusted' | 'untrusted'> | null {
  const trust = new Map<string, 'trusted' | 'untrusted'>();
  if (!isTable(projects)) return trust;
  for (const [path, entry] of Object.entries(projects)) {
    if (!isTable(entry)) return null;
    const level = own(entry, 'trust_level');
    if (level === undefined) continue;
    if (level !== 'trusted' && level !== 'untrusted') return null;
    trust.set(path, level);
  }
  return trust;
}

/* `<plugin>@<marketplace>`, or null for an id Codex 0.175.0 skips. */
function pluginParts(id: string): { plugin: string; marketplace: string } | null {
  const at = id.lastIndexOf('@');
  const plugin = id.slice(0, at);
  const marketplace = id.slice(at + 1);
  const fine = (part: string) => part !== '' && part !== '.' && part !== '..' && !part.includes('/');
  return at > 0 && fine(plugin) && fine(marketplace) ? { plugin, marketplace } : null;
}

/* The file's plugin entries, on or off, or null when Codex refuses the
   table: an entry that isn't a table, or an `enabled` that isn't true or
   false. */
function pluginsOf(plugins: unknown): CodexPluginEntry[] | null {
  const entries: CodexPluginEntry[] = [];
  for (const [id, entry] of isTable(plugins) ? Object.entries(plugins) : []) {
    if (!isTable(entry)) return null;
    const enabled = own(entry, 'enabled');
    if (enabled !== undefined && typeof enabled !== 'boolean') return null;
    const parts = pluginParts(id);
    if (parts === null) continue;
    entries.push({
      id, ...parts, enabled: enabled ?? null, serverTools: toolsByServer(own(entry, 'mcp_servers')), apps: appsOf(own(entry, 'apps')),
    });
  }
  return entries;
}

function parsed(source: string): Record<string, unknown> | null {
  try {
    return parseToml(source);
  } catch {
    return null;
  }
}

/* What a config file's text says, or null when it doesn't parse or holds a
   [projects] or [plugins] entry Codex refuses to start on. */
export function codexLaunchConfig(source: string): CodexConfigFile | null {
  const table = parsed(source);
  if (table === null) return null;
  const otel = own(table, 'otel');
  const userExporter = isTable(otel) && USER_EXPORTER_KEYS.some((key) => {
    const exporter = own(otel, key);
    return exporter !== undefined && exporter !== 'none';
  });
  const trust = trustTable(own(table, 'projects'));
  const plugins = pluginsOf(own(table, 'plugins'));
  if (trust === null || plugins === null) return null;
  const servers = own(table, 'mcp_servers');
  return {
    userExporter,
    askServers: serversOf(servers, { kind: 'config' }),
    serverTools: toolsByServer(servers),
    transports: transportsOf(servers),
    apps: appsOf(own(table, 'apps')),
    plugins,
    trust,
    reservedServers: isTable(servers) ? RESERVED_SERVERS.filter((name) => Object.hasOwn(servers, name)) : [],
  };
}

/* Codex's trust for the folder: the folder's own entry first, then the
   main checkout root's. Both paths are resolved, as Codex resolves them. */
export function codexFolderTrust(trust: ReadonlyMap<string, 'trusted' | 'untrusted'>, folder: CodexTabFolder): CodexFolderTrust {
  return trust.get(folder.cwd) ?? (folder.mainCheckoutRoot === null ? undefined : trust.get(folder.mainCheckoutRoot)) ?? 'unknown';
}

function union(...lists: (readonly string[] | undefined)[]): string[] {
  return [...new Set(lists.flatMap((list) => list ?? []))].sort(byName);
}

/* Each app once, with the tools and links every entry for its id names. */
function mergeApps(apps: readonly CodexApp[]): CodexApp[] {
  const merged = new Map<string, CodexApp>();
  for (const app of apps) {
    const before = merged.get(app.id);
    merged.set(app.id, { id: app.id, tools: union(before?.tools, app.tools), links: union(before?.links, app.links) });
  }
  return [...merged.values()].sort((a, b) => byName(a.id, b.id));
}

function mergeToolTables(
  lower: ReadonlyMap<string, readonly string[]>, higher: ReadonlyMap<string, readonly string[]>,
): Map<string, readonly string[]> {
  const merged = new Map(lower);
  for (const [name, tools] of higher) merged.set(name, union(merged.get(name), tools));
  return merged;
}

/* The plugins the layers leave on, as Codex 0.175.0 merges their entries:
   the highest layer that sets a plugin's `enabled` decides, either way, and
   a plugin no layer sets it for is on. Each keeps the tools tables and the
   apps every layer names for it. */
function enabledPlugins(layers: readonly CodexConfigFile[]): CodexPluginEntry[] {
  const merged = new Map<string, CodexPluginEntry>();
  for (const entry of layers.flatMap((layer) => layer.plugins)) {
    const before = merged.get(entry.id);
    merged.set(entry.id, before === undefined ? entry : {
      ...entry,
      enabled: entry.enabled ?? before.enabled,
      serverTools: mergeToolTables(before.serverTools, entry.serverTools),
      apps: mergeApps([...before.apps, ...entry.apps]),
    });
  }
  return [...merged.values()].filter((entry) => entry.enabled !== false);
}

/* projects."<path>".trust_level of the layers Codex reads trust from, the
   system file then the user's: a later layer's entry for a path wins. */
function trustOf(layers: readonly CodexConfigFile[]): Map<string, 'trusted' | 'untrusted'> {
  return new Map(layers.flatMap((layer) => [...layer.trust]));
}

/* Merges the layers' servers. Codex merges a table of the same name key by
   key, so a server any layer makes a Linear or GitHub one asks first with
   the tools every layer names. Config servers come first, then each
   plugin's, by name. */
function mergeServers(servers: readonly CodexAskServer[], layers: readonly CodexConfigFile[]): CodexAskServer[] {
  const key = (server: CodexAskServer) => JSON.stringify([server.scope.kind === 'plugin' ? server.scope.plugin : '', server.name]);
  const merged = new Map<string, CodexAskServer>();
  for (const server of servers) {
    const layerTools = server.scope.kind === 'config' ? layers.map((layer) => layer.serverTools.get(server.name)) : [];
    merged.set(key(server), { ...server, tools: union(merged.get(key(server))?.tools, server.tools, ...layerTools) });
  }
  return [...merged.values()].sort((a, b) => byName(key(a), key(b)));
}

class Unreadable extends Error {}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

/* A missing file, or a path through something that isn't a folder, as a
   plugin cache's stray file gives. */
function isMissing(error: unknown): boolean {
  return isMissingConfig(error) || errorCode(error) === 'ENOTDIR';
}

async function readOptional(files: ConfigFiles, path: string, followLinks: boolean): Promise<string | null> {
  try {
    return await files.readText(path, CODEX_CONFIG_MAX_BYTES, { followLinks, strictUtf8: true });
  } catch (error) {
    if (isMissing(error)) return null;
    throw new Unreadable();
  }
}

/* A plugin's JSON file, from the user's own Codex folder: missing, a link
   (which only a read that follows none finds), an object, or text that
   isn't UTF-8 or a JSON object. */
type PluginJson =
  | { readonly kind: 'missing' }
  | { readonly kind: 'link' }
  | { readonly kind: 'object'; readonly value: Record<string, unknown> }
  | { readonly kind: 'unparsed' };

/* A file it can't read stops the launch, as a config file does. A read
   with no link followed takes a path whose folders are resolved, so a link
   it finds is the file itself. A leading byte-order mark stays in the text,
   so the file doesn't parse, as Codex 0.175.0's serde_json parse refuses
   it. */
async function readPluginJson(files: ConfigFiles, path: string, followLinks = true): Promise<PluginJson> {
  let value: unknown;
  try {
    value = JSON.parse(await files.readText(path, CODEX_CONFIG_MAX_BYTES, { followLinks, strictUtf8: true, keepBom: true }));
  } catch (error) {
    if (isMissing(error)) return { kind: 'missing' };
    if (!followLinks && errorCode(error) === 'ELOOP') return { kind: 'link' };
    if (!(error instanceof SyntaxError) && errorCode(error) !== 'EILSEQ') throw new Unreadable();
  }
  return isTable(value) ? { kind: 'object', value } : { kind: 'unparsed' };
}

/* Codex 0.175.0 loads nothing from a plugin's manifest or server file that
   isn't UTF-8 or a JSON object, so the read takes none of its servers and
   logs it. */
function noServers(): null {
  diagnostic(LOGGER, 'WARNING', 'factory_codex_plugin_file_unparsed', { reason: 'not_json' });
  return null;
}

/* Whether a root plugin.json makes its version an Agent Plugins plugin. */
function isAgentPluginManifest(manifest: Record<string, unknown>): boolean {
  const schema = own(manifest, '$schema');
  return typeof schema === 'string' && schema.startsWith(AGENT_PLUGIN_SCHEMA_PREFIX);
}

/* The file a manifest's `mcpServers` path names, or null for a path Codex
   0.175.0 ignores: one that doesn't start with `./`, names the plugin's
   folder itself, or leaves it. */
function declaredFile(folder: string, declared: string): string | null {
  if (!declared.startsWith('./')) return null;
  const relative = declared.slice(2);
  if (relative === '' || relative.startsWith('/') || relative.split('/').includes('..')) return null;
  return join(folder, relative);
}

/* A server file's or an inline manifest object's `mcpServers` map, or else
   the object itself as the map: Codex 0.175.0's parse_plugin_mcp_config()
   reads both shapes, a wrapping `mcpServers` table first. */
function serverMap(file: Record<string, unknown>): Record<string, unknown> {
  const servers = own(file, 'mcpServers');
  return isTable(servers) ? servers : file;
}

async function listOptional(files: ConfigFiles, folder: string): Promise<string[]> {
  if (!files.listDirectory) return [];
  try {
    return (await files.listDirectory(folder)).filter((name) => !name.startsWith('.'));
  } catch (error) {
    if (isMissing(error)) return [];
    throw new Unreadable();
  }
}

/* One installed version's server map, from the manifest Codex 0.175.0's
   find_plugin_manifest_path() picks. It looks at the root plugin.json
   first, with no link followed in `folder`, whose path is resolved:
   - A link there leaves the version with no manifest, so no servers.
   - A JSON object whose `$schema` starts with AGENT_PLUGIN_SCHEMA_PREFIX
     makes the version an Agent Plugins plugin. Its servers are the
     `mcpServers` map of the root mcp.json, a file read with no link
     followed, and nothing else.
   - Any other root plugin.json, or none, leaves the first manifest
     PLUGIN_MANIFEST_FOLDERS holds. Its inline `mcpServers` object, or the
     file its `./` path names, or else the root .mcp.json, gives the map,
     in either of Codex's two shapes (serverMap()).
   A version with no manifest, or whose manifest or server file isn't a JSON
   object, has none. Taking a server Codex skips, as for a schema Codex
   doesn't support, is harmless: a plugin's override for a server Codex
   hasn't loaded never stops it. */
async function versionServers(files: ConfigFiles, folder: string): Promise<Record<string, unknown> | null> {
  const root = await readPluginJson(files, join(folder, 'plugin.json'), false);
  if (root.kind === 'link') return null;
  if (root.kind === 'object' && isAgentPluginManifest(root.value)) {
    const file = await readPluginJson(files, join(folder, 'mcp.json'), false);
    if (file.kind === 'unparsed') return noServers();
    const servers = file.kind === 'object' ? own(file.value, 'mcpServers') : undefined;
    return isTable(servers) ? servers : null;
  }
  for (const manifestFolder of PLUGIN_MANIFEST_FOLDERS) {
    const manifest = await readPluginJson(files, join(folder, manifestFolder, 'plugin.json'));
    if (manifest.kind === 'unparsed') return noServers();
    if (manifest.kind !== 'object') continue;
    const declared = own(manifest.value, 'mcpServers');
    if (isTable(declared)) return serverMap(declared);
    const named = typeof declared === 'string' ? declaredFile(folder, declared) : null;
    const file = await readPluginJson(files, named ?? join(folder, '.mcp.json'));
    if (file.kind === 'unparsed') return noServers();
    return file.kind === 'object' ? serverMap(file.value) : null;
  }
  return null;
}

/* The path with its links resolved, or as it is when it can't be. */
async function resolved(files: ConfigFiles, path: string): Promise<string> {
  try {
    return await files.resolveFolder?.(path) ?? path;
  } catch {
    return path;
  }
}

/* Each enabled plugin's Linear and GitHub servers, from every version under
   the marketplace's cache folder and its `-remote` folder. */
async function pluginServers(files: ConfigFiles, codexHome: string, plugins: readonly CodexPluginEntry[]): Promise<CodexAskServer[]> {
  const found: CodexAskServer[] = [];
  for (const entry of plugins) {
    for (const cache of [entry.marketplace, `${entry.marketplace}-remote`]) {
      const folder = await resolved(files, join(codexHome, 'plugins', 'cache', cache, entry.plugin));
      for (const version of await listOptional(files, folder)) {
        const servers = await versionServers(files, await resolved(files, join(folder, version)));
        for (const server of serversOf(servers, { kind: 'plugin', plugin: entry.id })) {
          found.push({ ...server, tools: union(server.tools, entry.serverTools.get(server.name)) });
        }
      }
    }
  }
  return found;
}

/* The system file and the user's config.toml, with the user file's text. A
   missing file reads as empty; null when one doesn't parse or holds a table
   Codex refuses to start on. Throws Unreadable for a file it can't read. */
async function readBaseLayers(files: ConfigFiles, userFile: string, systemFile: string): Promise<{
  readonly system: CodexConfigFile; readonly user: CodexConfigFile; readonly userSource: string | null;
} | null> {
  const system = codexLaunchConfig(await readOptional(files, systemFile, true) ?? '');
  const userSource = await readOptional(files, userFile, true);
  const user = codexLaunchConfig(userSource ?? '');
  return system === null || user === null ? null : { system, user, userSource };
}

/* Git readers for a launch that reads no folder at a ref: any read fails,
   so a ref read without them refuses the launch. */
const NO_GIT: GitBlobReader = () => Promise.reject(new Error('No Git reader'));
const NO_INCLUDE_READER: IncludedFileReader = () => Promise.reject(new Error('No Git reader'));

/* The Git reads of a checkout that a read at a ref takes. */
interface CheckoutGitReads {
  readonly blob: GitBlobReader;
  readonly included: IncludedFileReader;
}

/* The folder's trust and its project file: the file's label, and its text,
   or null when there is none or Codex doesn't trust the folder. A folder
   that is there opens <cwd>/.codex/config.toml with no link followed. A
   worktree the go will make at a ref reads the file that ref holds, through
   Git as the Claude Code permission read does (sharedSettingsSource() in
   permission-reading.ts). A ref whose commit has no such file has the one
   the go copies from the checkout, by the sidecar's .worktreeinclude rule
   (IncludedFileReader), opened in the checkout with no link followed, or
   none. A ref that names no commit (ENOREF) has none, and the spawn reads
   the worktree after the go. Any other failure, a ref git wouldn't take as
   a ref name included, can't be read. */
async function readProjectFile(
  env: Readonly<Record<string, string>>, files: ConfigFiles, git: CheckoutGitReads,
  trust: ReadonlyMap<string, 'trusted' | 'untrusted'>, folder: CodexTabFolder | CodexRefFolder,
): Promise<{ readonly folderTrust: CodexFolderTrust; readonly file: string; readonly source: string | null }> {
  if ('ref' in folder) {
    const folderTrust = codexFolderTrust(trust, { cwd: await resolved(files, folder.mainCheckoutRoot), mainCheckoutRoot: null });
    const file = `${folder.ref}:${PROJECT_CONFIG_PATH}`;
    if (folderTrust === 'untrusted') return { folderTrust, file, source: null };
    if (!validBaseRef(folder.ref)) throw new Unreadable();
    try {
      return { folderTrust, file, source: await git.blob(folder.checkout, folder.ref, PROJECT_CONFIG_PATH, CODEX_CONFIG_MAX_BYTES, env) };
    } catch (error) {
      if (errorCode(error) === 'ENOREF') return { folderTrust, file, source: null };
      if (errorCode(error) !== 'ENOENT') throw new Unreadable();
    }
    if (!folder.includeCopy) return { folderTrust, file, source: null };
    const checkout = await resolved(files, folder.checkout);
    let copied: string | null;
    try {
      copied = await git.included(checkout, PROJECT_CONFIG_PATH, env);
    } catch {
      throw new Unreadable();
    }
    if (copied === null) return { folderTrust, file, source: null };
    return { folderTrust, file: copied, source: await readOptional(files, copied, false) };
  }
  const cwd = await resolved(files, folder.cwd);
  const root = folder.mainCheckoutRoot === null ? null : await resolved(files, folder.mainCheckoutRoot);
  const folderTrust = codexFolderTrust(trust, { cwd, mainCheckoutRoot: root });
  const file = join(cwd, PROJECT_CONFIG_PATH);
  return { folderTrust, file, source: folderTrust === 'untrusted' ? null : await readOptional(files, file, false) };
}

/* The launch's read: the system file and the user's config.toml once each,
   the enabled plugins' servers, and, when `folder` names the tab's folder or
   the worktree the go will make, its trust and its .codex/config.toml unless
   Codex doesn't trust it. null when a file it needs can't be read or doesn't
   parse. */
export async function readCodexLaunchConfig(
  env: Readonly<Record<string, string>>, homeDir: string, folder: CodexTabFolder | CodexRefFolder | null,
  files: ConfigFiles = diskConfigFiles, systemFile: string = CODEX_SYSTEM_CONFIG_FILE, readGitBlob: GitBlobReader = NO_GIT,
  readIncluded: IncludedFileReader = NO_INCLUDE_READER,
): Promise<CodexLaunchConfig | null> {
  const where = codexLocations(env, homeDir);
  try {
    const base = await readBaseLayers(files, where.configFile, systemFile);
    if (base === null) return null;
    const { system, user, userSource } = base;
    /* Keys Codex refuses read as unknown, as the Start box reads them. */
    const keys = userSource === null ? NO_CODEX_KEYS : codexPermissionKeys(userSource);
    const layers: CodexConfigFile[] = [system, user];
    let folderTrust: CodexFolderTrust | null = null;
    let unloadedServer: CodexProjectServer | null = null;
    let privateUrlServer: CodexProjectServer | null = null;
    if (folder !== null) {
      const read = await readProjectFile(env, files, { blob: readGitBlob, included: readIncluded }, trustOf(layers), folder);
      const { file, source } = read;
      folderTrust = read.folderTrust;
      const project = source === null ? null : codexLaunchConfig(source);
      if (source !== null && project === null) return null;
      /* The server names the system and user layers define, which every
         load of Codex holds. */
      const lower = new Set(layers.flatMap((layer) => [...layer.serverTools.keys()]));
      if (project !== null && folderTrust === 'trusted') {
        /* A server only this file defines passes the file's transport key
           ahead of its prompts, unless its url may hold a secret, which
           refuses the launch. One the file turns off, or one with neither
           key, which Codex refuses, takes no override. */
        const askServers: CodexAskServer[] = [];
        for (const server of project.askServers) {
          const transport = project.transports.get(server.name);
          if (lower.has(server.name)) askServers.push(server);
          else if (transport?.key === 'url' && codexUrlMayHoldSecret(transport.value)) privateUrlServer ??= { file, name: server.name };
          else if (transport !== undefined) askServers.push({ ...server, transport });
        }
        layers.push({ ...project, askServers });
      }
      if (project !== null && folderTrust === 'unknown') {
        /* "Trust and continue" loads this file with the launch's overrides.
           A server a lower layer defines takes them now; one only this file
           defines and loads can't, and refuses the launch. One the file turns
           off, or one with neither key, never loads, so it refuses nothing. */
        const unloaded = project.askServers.find((server) => !lower.has(server.name) && project.transports.has(server.name));
        if (unloaded) unloadedServer = { file, name: unloaded.name };
        layers.push({ ...project, askServers: project.askServers.filter((server) => lower.has(server.name)) });
      }
    }
    const plugins = enabledPlugins(layers);
    const codexHome = await resolved(files, dirname(where.configFile));
    const servers = [...layers.flatMap((layer) => layer.askServers), ...await pluginServers(files, codexHome, plugins)];
    return {
      userExporter: system.userExporter || user.userExporter,
      askServers: mergeServers(servers, layers),
      apps: mergeApps([...layers.flatMap((layer) => layer.apps), ...plugins.flatMap((plugin) => plugin.apps)]),
      folderTrust,
      unloadedServer,
      privateUrlServer,
      reservedServers: union(...layers.map((layer) => layer.reservedServers)),
      reading: codexPermissionReading(keys, where),
    };
  } catch (error) {
    if (error instanceof Unreadable) return null;
    throw error;
  }
}

/* Codex's trust for each repository main checkout root a first launch makes
   its worktrees from, read before the go. A new worktree has no entry of its
   own, so Codex reads its main checkout root's (codexFolderTrust()). Each
   root is resolved, as Codex resolves it. null when the system file or the
   user's config.toml can't be read, isn't UTF-8 or holds a table Codex
   refuses to start on. */
export async function readCodexCheckoutTrust(
  env: Readonly<Record<string, string>>, homeDir: string, roots: readonly string[], files: ConfigFiles = diskConfigFiles,
  systemFile: string = CODEX_SYSTEM_CONFIG_FILE,
): Promise<CodexFolderTrust[] | null> {
  const where = codexLocations(env, homeDir);
  try {
    const base = await readBaseLayers(files, where.configFile, systemFile);
    if (base === null) return null;
    const trust = trustOf([base.system, base.user]);
    const found: CodexFolderTrust[] = [];
    for (const root of roots) found.push(codexFolderTrust(trust, { cwd: await resolved(files, root), mainCheckoutRoot: null }));
    return found;
  } catch (error) {
    if (error instanceof Unreadable) return null;
    throw error;
  }
}

const TRUST_UNKNOWN: LaunchCheck = { code: 'codex_folder_trust_unknown', level: 'warning' };

/* What a first launch's checkouts say before the go: a refusal when Codex
   doesn't trust one, since it would load none of its rules, and a warning
   when one has no entry, since Codex then asks "Trust this folder?" itself
   and loads Cowork's rules only once the user picks "Trust and continue". */
export function codexCheckoutChecks(trust: readonly CodexFolderTrust[]): LaunchCheck[] {
  const checks: LaunchCheck[] = [];
  if (trust.includes('untrusted')) checks.push({ code: 'codex_folder_untrusted', level: 'refusal' });
  if (trust.includes('unknown')) checks.push(TRUST_UNKNOWN);
  return checks;
}

/* The first name of the read that a `-c` path can't address, or null. */
function unaddressable(config: CodexLaunchConfig): string | null {
  const names = [
    ...config.askServers.flatMap((server) => [...(server.scope.kind === 'plugin' ? [server.scope.plugin] : []), server.name, ...server.tools]),
    ...config.apps.flatMap((app) => [app.id, ...app.links, ...app.tools]),
  ];
  return names.find((name) => !isCodexKeyPart(name)) ?? null;
}

/* What keeps a Codex launch from starting, with its config read: a folder
   Codex doesn't trust, whose rules never load, a Linear or GitHub server
   that only the project file of a folder with no trust entry defines, one
   that only a trusted folder's project file defines at a url that may hold
   a secret, a name the launch can't make ask first, or a server that would
   merge into Cowork's own. Each is a refusal. */
export function codexConfigChecks(config: CodexLaunchConfig): LaunchCheck[] {
  const checks: LaunchCheck[] = [];
  if (config.folderTrust === 'untrusted') checks.push({ code: 'codex_folder_untrusted', level: 'refusal' });
  if (config.unloadedServer !== null) {
    checks.push({ code: 'codex_project_config_untrusted', level: 'refusal', detail: { file: config.unloadedServer.file, name: config.unloadedServer.name } });
  }
  if (config.privateUrlServer !== null) {
    checks.push({ code: 'codex_project_server_url_private', level: 'refusal', detail: { file: config.privateUrlServer.file, name: config.privateUrlServer.name } });
  }
  const name = unaddressable(config);
  if (name !== null) checks.push({ code: 'codex_server_name_unaddressable', level: 'refusal', detail: { name } });
  const reserved = config.reservedServers[0];
  if (reserved !== undefined) checks.push({ code: 'codex_server_name_reserved', level: 'refusal', detail: { name: reserved } });
  return checks;
}

/* What a first launch's one checkout says before the go, from the read of
   the folder the tab will start in (codexFirstRead() in launcher.ts):
   codexConfigChecks(), and the warning that Codex will ask "Trust this
   folder?" when that folder has no trust entry and its project file adds
   no server the launch refuses. */
export function codexCheckoutConfigChecks(config: CodexLaunchConfig): LaunchCheck[] {
  const checks = codexConfigChecks(config);
  if (config.folderTrust === 'unknown' && config.unloadedServer === null) checks.push(TRUST_UNKNOWN);
  return checks;
}
