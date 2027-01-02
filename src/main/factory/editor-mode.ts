import {
  ConfigReader,
  diskConfigFiles,
  settingsFiles,
  type ConfigFiles,
  type SettingsFile,
  type SettingsFolders,
} from './permission-keys';
import type { EditorMode } from './redirects';

/*
 * The editor mode Claude Code 2.1.337 reads for a writer's tab. Its reader
 * takes `editorMode` from the first settings layer that sets it, highest
 * first: managed (policy) settings, the --settings file (flag), local,
 * project, then the user's settings.json in the config folder
 * ($CLAUDE_CONFIG_DIR, else ~/.claude). The local and project layers are
 * the files settingsFiles() in permission-keys.ts lists: the local file at
 * the repository root, then at the working folder when that differs, the one
 * at the root ranking higher. When the root is the home folder, the local
 * file sits beside the working folder's project file, and when the working
 * folder's project file is the user's own, Claude Code reads no local or
 * project file. Only when no layer sets it does the global config file
 * count: ~/.claude.json, or .claude.json in $CLAUDE_CONFIG_DIR. /config's
 * "Editor mode" writes the user's settings.json.
 *
 * Each settings file is read as permission-keys.ts's settingsFiles() reads
 * it: the user's settings.json through its links, and a shared project file
 * through its label, and an empty or whitespace-only settings file reads as
 * {}, as Claude Code's parseSettingsContent reads it.
 *
 * A value other than "normal" or "vim" counts as unset, as Claude Code's
 * schema reads it. A missing file adds nothing. A file that can't be read or
 * parsed before a layer sets the key, or a managed drop-in folder that can't
 * be listed, answers unknown, which the tray send reads as vim. Policy that
 * Claude Code reads from an MDM profile or from the server is not read here.
 */

export interface EditorModeSources extends SettingsFolders {
  readonly globalConfigFile: string;
  /* The settings file Cowork passes `claude` with --settings. */
  readonly flagSettingsFile: string;
  readonly files?: ConfigFiles;
}

const MODES: readonly EditorMode[] = ['normal', 'vim'];

function modeOf(value: unknown): EditorMode | null {
  return MODES.find((mode) => mode === value) ?? null;
}

/* A settings layer: a settings file, or the --settings file, which has no
   scope of its own. */
type Layer = Pick<SettingsFile, 'path' | 'readText'> & { readonly scope?: SettingsFile['scope'] };

/* The settings layers in Claude Code's order, highest first. */
async function editorModeLayers(reader: ConfigReader, sources: EditorModeSources): Promise<Layer[]> {
  const files = await settingsFiles(reader, sources);
  const at = (scope: SettingsFile['scope']) => files.filter((file) => file.scope === scope);
  return [...at('managed'), { path: sources.flagSettingsFile }, ...at('local'), ...at('project'), ...at('user')];
}

export async function readClaudeEditorMode(sources: EditorModeSources): Promise<EditorMode> {
  const reader = new ConfigReader(sources.files ?? diskConfigFiles);
  const layers = await editorModeLayers(reader, sources);
  if (reader.unreadable.length > 0) return 'unknown';
  for (const layer of layers) {
    const read = await reader.object(layer.path, layer.scope, layer.readText);
    if (read === null) return 'unknown';
    const mode = read.kind === 'read' ? modeOf(read.value.editorMode) : null;
    if (mode) return mode;
  }
  const global = await reader.object(sources.globalConfigFile);
  if (global === null) return 'unknown';
  return global.kind === 'read' && global.value.editorMode === 'vim' ? 'vim' : 'normal';
}
