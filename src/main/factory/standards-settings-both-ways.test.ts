import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { ANY_CONNECTOR_WRITE_RULES, CLAUDE_AI_CONNECTOR_RULES, ghAskRules, readGate, serverWriteRules } from './ask-rules';
import {
  OTHER_TOOLS_MATCHER, PLAN_STOP_HOOK_TIMEOUT_SECONDS, PLAN_STOP_MATCHER, SEND_GATE_HOOK_TIMEOUT_SECONDS, SEND_GATE_MATCHER, sendGateCommand,
  type SessionSettings,
} from './session-settings';

import {
  MEMORY_FOLDER, MEMORY_FOLDER_STATES, SETTINGS_SHAPES, captureStandardsSettings, type CapturedFolderWrite, type MemoryFolderState,
  type SettingsCase, type SettingsShape, type StandardsSettingsCapture,
} from '../../../tests/helpers/standardsSettingsBothWays';

/* Claude Code's memory folder in settings.json, both ways
   (tests/helpers/standardsSettingsBothWays.ts). The base column is the same
   module's run at e45d2fda7, the cowork commit this branch builds on, in the
   fixture below. That commit's parsers drop the sidecar's
   auto_memory_directory, so its two columns match. The head must write the
   base's settings.json plus the Stop mail wait, the Linear update approval
   and ExitPlanMode's own PostToolUse entry on Claude, with the read gate in
   place of claude.ai's connector rules, since the recorded agents start in
   Claude Code 2.1.337's built-in auto mode, and the send gate, and add only
   autoMemoryDirectory, last, when a folder is in effect. */
const base = JSON.parse(
  readFileSync(join(__dirname, '__fixtures__', 'standards-settings-e45d2fda7.json'), 'utf8'),
) as StandardsSettingsCapture;

/* settings.json's text, as session-files.ts writes it. */
function settingsText(settings: object): string {
  return JSON.stringify(settings, null, 2) + '\n';
}

/* Each write of the session folder, as its kind and its settings.json text. */
function texts(writes: readonly CapturedFolderWrite[]): [string, string][] {
  return writes.map((write) => [write.kind, settingsText(write.settings)]);
}

function isClaudeSettings(settings: CapturedFolderWrite['settings']): settings is SessionSettings {
  return Boolean(settings.hooks);
}

/* Add the mail wait, the Linear update approval and ExitPlanMode's own
   PostToolUse entry, introduced since this recording: the recorded entry
   keeps its hook under a matcher for every other tool, and ExitPlanMode's
   runs the same command with its long timeout. The recorded agents start in
   auto mode and configure no Linear or GitHub server, so the read gate for
   claude.ai's connectors follows the tool gate, `disableAllHooks: false`
   follows the hooks, and a rule for each known write of the connectors,
   then one for each write that asks on every connector, take the place of
   their wildcards. The send gate comes after the read
   gate, with `isolatePeerMachines: true` after disableAllHooks. */
function withCurrentSettings(writes: readonly CapturedFolderWrite[]): CapturedFolderWrite[] {
  return writes.map((write) => {
    const settings = write.settings;
    if (!isClaudeSettings(settings)) return write; // Codex writes an empty settings file.
    const stop = settings.hooks.Stop!;
    const [postToolUse] = settings.hooks.PostToolUse!;
    const planStop = { type: 'command' as const, command: postToolUse.hooks[0].command, timeout: PLAN_STOP_HOOK_TIMEOUT_SECONDS };
    const config = '<root>/home/.claude';
    const sendGate = { matcher: SEND_GATE_MATCHER, hooks: [{ type: 'command' as const,
      command: sendGateCommand('<root>/account', '<root>/account/factory/sessions/3b2f6a9e-1c44-4d5e-9e8a-000000000001', { tab: config, personal: config }),
      timeout: SEND_GATE_HOOK_TIMEOUT_SECONDS, onFailure: 'block' as const }] };
    const mail = { type: 'command' as const, command: '<root>/account/bin/cowork-mail',
      args: ['wait', '<root>/account/factory/sessions/3b2f6a9e-1c44-4d5e-9e8a-000000000001'], asyncRewake: true as const, timeout: 86_400 };
    /* The gh rules, the list's last, follow today's gh lists. */
    const ask = settings.permissions.ask.filter(rule => !rule.startsWith('Bash(gh ')).flatMap(rule => rule === 'mcp__cowork__linear_issue_create'
      ? [rule, 'mcp__cowork__linear_issue_update'] : [rule]).flatMap(rule => rule === CLAUDE_AI_CONNECTOR_RULES[0]
      ? [...serverWriteRules([]), ...ANY_CONNECTOR_WRITE_RULES] : CLAUDE_AI_CONNECTOR_RULES.includes(rule) ? [] : [rule]).concat(ghAskRules());
    const { hooks, permissions, ...rest }: Omit<SessionSettings, 'isolatePeerMachines'> = settings;
    return { ...write, settings: { hooks: { ...hooks,
      PreToolUse: [...hooks.PreToolUse!, readGate([]), sendGate],
      PostToolUse: [{ matcher: OTHER_TOOLS_MATCHER, ...postToolUse }, { matcher: PLAN_STOP_MATCHER, hooks: [planStop] }],
      Stop: [{ hooks: [...stop[0].hooks, mail] }] }, disableAllHooks: false, isolatePeerMachines: true, permissions: { ...permissions, ask }, ...rest } };
  });
}

function find(capture: StandardsSettingsCapture, shape: SettingsShape, memoryFolder: MemoryFolderState): SettingsCase {
  const found = capture.cases.find((entry) => entry.shape === shape && entry.memoryFolder === memoryFolder);
  if (!found) throw new Error(`${capture.commit} holds no ${shape} case with ${memoryFolder}`);
  return found;
}

describe('Claude Code’s memory folder in settings.json, both ways', () => {
  let head: StandardsSettingsCapture;
  beforeAll(async () => {
    head = await captureStandardsSettings('head');
  }, 30_000);

  it('holds every case at the base, where the folder the sidecar names changes no settings.json', () => {
    expect(base.commit).toBe('e45d2fda7');
    expect(base.cases.map((entry) => [entry.shape, entry.memoryFolder, entry.result]))
      .toEqual(SETTINGS_SHAPES.flatMap((shape) => MEMORY_FOLDER_STATES.map((state) => [shape, state, 'launched'])));
    for (const shape of SETTINGS_SHAPES) {
      expect(find(base, shape, 'none').writes.length).toBeGreaterThan(0);
      expect(texts(find(base, shape, 'folder').writes)).toEqual(texts(find(base, shape, 'none').writes));
    }
  });

  it("adds the mail wait, the Linear update approval, ExitPlanMode's PostToolUse entry, the read gate, the connectors' write rules and the send gate to the recorded Claude settings when no folder is in effect", () => {
    for (const shape of SETTINGS_SHAPES) {
      expect(find(head, shape, 'none').result).toBe('launched');
      expect(texts(find(head, shape, 'none').writes)).toEqual(texts(withCurrentSettings(find(base, shape, 'none').writes)));
    }
  });

  it('adds only autoMemoryDirectory, last, to a Claude Code agent’s settings.json when a folder is in effect, and keeps a Codex tab’s empty', () => {
    for (const shape of SETTINGS_SHAPES) {
      const before = withCurrentSettings(find(base, shape, 'folder').writes);
      const after = find(head, shape, 'folder');
      const codex = shape.startsWith('codex_');
      expect(after.result).toBe('launched');
      expect(texts(after.writes)).toEqual(before.map((write) => [
        write.kind, settingsText(codex ? write.settings : { ...write.settings, autoMemoryDirectory: MEMORY_FOLDER }),
      ]));
      if (codex) expect(after.writes.map((write) => settingsText(write.settings))).toEqual(after.writes.map(() => '{}\n'));
    }
  });
});
