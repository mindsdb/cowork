import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';
import { managedSettingsDir, managedSettingsFiles } from './coding-resume';

const run = promisify(execFile);
const sizeLimit = 1024 * 1024;

/* The keys that pin how Claude Code signs in. Claude Code reads them from any
   settings file, the repository's included. */
const LOGIN_PINS = ['forceLoginMethod', 'forceLoginOrgUUID', 'forceLoginGatewayUrl'];
/* The variables a managed "env" block can set over the base URL and token a
   MindsHub launch gives Claude Code, and the switches that move Claude Code to
   another provider, which then ignores that base URL and token. The switches
   are the ones Claude Code 2.1.334 counts as a third-party provider. */
const PROVIDER_VARIABLES = new Set([
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_API_KEY',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  'CLAUDE_CODE_USE_ANTHROPIC_AWS',
  'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD',
  'CLAUDE_CODE_USE_MANTLE',
  'CLAUDE_CODE_USE_GATEWAY',
]);

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSet(value: unknown): boolean {
  return value !== undefined && value !== null;
}

/* Any value but null counts as a pin, an array included: Claude Code takes
   forceLoginOrgUUID as one UUID or a list, and an empty list lets no
   organization sign in. */
function pinsLogin(settings: Record<string, unknown>): boolean {
  return LOGIN_PINS.some((key) => isSet(settings[key]));
}

/* Device policy also keeps a MindsHub launch off Cowork's proxy when it
   lists the providers Claude Code may use, or when its "env" block sets the
   provider's base URL or key over Cowork's or switches to another provider.
   Windows variable names ignore case. */
function managedBlocksProxy(settings: unknown, platform: NodeJS.Platform): boolean {
  if (!isObject(settings)) return false;
  if (pinsLogin(settings) || isSet(settings.allowedProviders)) return true;
  const env = settings.env;
  if (!isObject(env)) return false;
  return Object.keys(env).some((name) => PROVIDER_VARIABLES.has(platform === 'win32' ? name.toUpperCase() : name));
}

/* The JSON a settings file holds, or null when the file isn't there. Anything
   else that keeps it from being read, such as a file that isn't a regular
   file, is over the size limit or isn't JSON, throws, so the check fails
   closed. */
async function readSettingsFile(file: string): Promise<unknown> {
  try {
    const stat = await fs.stat(file);
    if (!stat.isFile() || stat.size > sizeLimit) throw new Error('Unreadable settings file.');
    return JSON.parse(await fs.readFile(file, 'utf8') || '{}');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw new Error('Could not check the Claude Code settings.', { cause: error });
  }
}

/* The JSON a project settings file holds, or null when it holds none Claude
   Code would apply. Claude Code skips a project file it can't read or parse
   whole, so a pin in such a file never takes effect, and the file reads as
   holding no pin. */
async function readProjectSettingsFile(file: string): Promise<unknown> {
  try {
    return await readSettingsFile(file);
  } catch {
    return null;
  }
}

/* How the check reads the operating system's policy stores, so a test can
   hand it fixtures. */
export interface PolicyStores {
  /* The managed preferences plist at `file`, as JSON text. */
  readonly plistAsJson: (file: string) => Promise<string>;
  /* reg.exe's output for `args`. A failure carries reg.exe's exit code in `code`. */
  readonly queryRegistry: (args: readonly string[]) => Promise<string>;
}

export const systemPolicyStores: PolicyStores = {
  async plistAsJson(file) {
    const { stdout } = await run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', file], { timeout: 3_000, maxBuffer: sizeLimit });
    return stdout;
  },
  async queryRegistry(args) {
    const reg = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe');
    const { stdout } = await run(reg, [...args], { windowsHide: true, timeout: 3_000, maxBuffer: sizeLimit });
    return stdout;
  },
};

export interface LoginPinCheck {
  /* The folder Claude Code runs in. Its .claude/settings.json and
     .claude/settings.local.json can pin a login too. */
  readonly projectDir?: string;
  readonly managedDir?: string;
  readonly platform?: NodeJS.Platform;
  /* The folder macOS keeps managed preferences profiles in. */
  readonly preferencesDir?: string;
  readonly stores?: PolicyStores;
}

/** Whether Claude Code's settings keep a MindsHub launch from using Cowork's
 *  proxy: a login pin in device policy or in the project's own settings, or
 *  device policy that limits the providers, sets the provider's base URL or
 *  key, or switches to another provider. User settings play no part, since a
 *  MindsHub launch runs on Cowork's own config folder. A policy file that
 *  can't be read fails the check closed. A project file that can't be read
 *  holds no pin, since Claude Code skips it. */
export async function claudeLoginPinned(check: LoginPinCheck = {}): Promise<boolean> {
  const platform = check.platform ?? process.platform;
  const stores = check.stores ?? systemPolicyStores;
  if (check.projectDir) {
    for (const name of ['settings.local.json', 'settings.json']) {
      const settings = await readProjectSettingsFile(path.join(check.projectDir, '.claude', name));
      if (isObject(settings) && pinsLogin(settings)) return true;
    }
  }
  let files: string[];
  try {
    files = managedSettingsFiles(check.managedDir ?? managedSettingsDir(platform), true);
  } catch {
    throw new Error('Could not check managed Claude Code settings.');
  }
  for (const file of files) {
    if (managedBlocksProxy(await readSettingsFile(file), platform)) return true;
  }
  if (platform === 'darwin') {
    const base = check.preferencesDir ?? '/Library/Managed Preferences';
    for (const folder of [path.join(base, os.userInfo().username), base]) {
      const file = path.join(folder, 'com.anthropic.claudecode.plist');
      try {
        await fs.access(file);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw new Error('Could not check the managed Claude Code profile.', { cause: error });
      }
      if (managedBlocksProxy(JSON.parse(await stores.plistAsJson(file)), platform)) return true;
    }
  } else if (platform === 'win32') {
    for (const hive of ['HKLM', 'HKCU']) {
      let stdout;
      try {
        stdout = await stores.queryRegistry(['query', hive + '\\SOFTWARE\\Policies\\ClaudeCode', '/v', 'Settings']);
      } catch (error) {
        if ((error as { code?: number }).code === 1) continue; // No such value.
        throw new Error('Could not check the managed Claude Code registry settings.', { cause: error });
      }
      const json = /^\s*Settings\s+REG_(?:EXPAND_)?SZ\s+(.+)$/im.exec(stdout)?.[1];
      if (!json) throw new Error('Could not read the managed Claude Code registry settings.');
      if (managedBlocksProxy(JSON.parse(json), platform)) return true;
    }
  }
  return false;
}
