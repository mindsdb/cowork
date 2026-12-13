import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';
import { projectFolders } from './factory/permission-keys';
import { repositoryKey } from './coding-workspace';
import { claudeSettingsBlockProxy, managedSettingsDir, managedSettingsFiles, readHostedSettings } from './coding-resume';

const run = promisify(execFile);
const sizeLimit = 1024 * 1024;

/* Claude skips unreadable or malformed project settings. A file beyond the
   desktop's byte limit might still apply, so it blocks the launch. Unreadable
   device policy always blocks the launch. */
async function readSettingsFile(file: string, project = false): Promise<unknown> {
  try {
    return await readHostedSettings(file);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR' || (project && code !== 'EFBIG')) return null;
    throw new Error('Could not check the Claude Code settings.', { cause: error });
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
  readonly proxyPort?: number | null;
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
    const gitDir = await repositoryKey(check.projectDir);
    const project = projectFolders({
      workingFolder: check.projectDir, home: os.homedir(),
      mainCheckoutRoot: path.basename(gitDir) === '.git' ? path.dirname(gitDir) : null,
    })!;
    const files = new Set([
      path.join(project.localRoot, '.claude', 'settings.local.json'),
      path.join(project.folder, '.claude', 'settings.local.json'),
      path.join(project.folder, '.claude', 'settings.json'),
    ]);
    for (const file of files) {
      const settings = await readSettingsFile(file, true);
      if (claudeSettingsBlockProxy(settings, platform, check.proxyPort)) return true;
    }
  }
  let files: string[];
  try {
    files = managedSettingsFiles(check.managedDir ?? managedSettingsDir(platform), true);
  } catch {
    throw new Error('Could not check managed Claude Code settings.');
  }
  for (const file of files) {
    if (claudeSettingsBlockProxy(await readSettingsFile(file), platform, check.proxyPort)) return true;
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
      if (claudeSettingsBlockProxy(JSON.parse(await stores.plistAsJson(file)), platform, check.proxyPort)) return true;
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
      if (claudeSettingsBlockProxy(JSON.parse(json), platform, check.proxyPort)) return true;
    }
  }
  return false;
}
