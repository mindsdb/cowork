import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PERMISSION_MODE_FLAGS } from '../../shared/factory-contract';
import {
  ARGS_REFUSAL_REASONS,
  CLAUDE_ARGV_FLAG_WORDS,
  CLAUDE_COMMAND_WORDS,
  CLAUDE_EFFORT_LEVELS,
  buildClaudeArgs,
  buildClaudeSessionArgs,
  claudeBypassAvailable,
  type ClaudeArgsInput,
} from './launch-args';
import { buildClaudeFreshArgs, buildClaudeResumeArgs } from './resume-args';

const FOLDER = '/Users/tester/.cowork/factory/sessions/9e4a6b1c-2d3e-4f50-8a61-7b8c9d0e1f23';
const HARNESS_ID = '3b2f6a9e-1c44-4d5e-9e8a-6f0b2a1c7d55';

it('records when an actual launch offers bypass, even in plan mode', () => {
  const plan = ['--permission-mode', 'plan'];
  expect(claudeBypassAvailable(plan, 'plan')).toBe(false);
  expect(claudeBypassAvailable([...plan, '--allow-dangerously-skip-permissions'], 'plan')).toBe(true);
  expect(claudeBypassAvailable(['--dangerously-skip-permissions'], null)).toBe(true);
  expect(claudeBypassAvailable([], 'bypassPermissions')).toBe(true);
  expect(claudeBypassAvailable([...plan, '--', '--allow-dangerously-skip-permissions'], 'plan')).toBe(false);
});

function input(overrides: Partial<ClaudeArgsInput> = {}): ClaudeArgsInput {
  return {
    name: 'build-12b',
    harnessSessionId: HARNESS_ID,
    sessionFolder: FOLDER,
    model: null,
    effort: null,
    ultracode: false,
    permissionMode: null,
    extraDirs: [],
    coworkTools: 'flags',
    sendGateHolds: true,
    refusedEdits: [],
    startLine: 'Start work on the linked issue',
    ...overrides,
  };
}

function args(overrides: Partial<ClaudeArgsInput> = {}): readonly string[] {
  const result = buildClaudeArgs(input(overrides));
  if (!result.ok) throw new Error(`refused: ${result.refused}`);
  return result.args;
}

/* Claude Code 2.1.335's option parser (parseOptions in its bundle, copied in
   the analysis's claude-2.1.335-parseOptions.txt), for the options a launch
   passes: an option that takes a value takes the next argument whatever it
   is, a variadic one also takes each following argument that isn't an
   option, `--` makes every later argument an operand, and any other
   argument that starts with `-` is an option. The operands are what claude
   reads as the prompt. */
const VALUE_OPTIONS = new Set([
  '--name', '-n', '--session-id', '--resume', '-r', '--settings', '--plugin-dir', '--append-system-prompt-file', '--model',
  '--effort', '--permission-mode',
]);
const VARIADIC_OPTIONS = new Set(['--mcp-config', '--add-dir', '--disallowedTools']);

function operands(argv: readonly string[]): string[] {
  const found: string[] = [];
  for (let at = 0; at < argv.length; at++) {
    const arg = argv[at];
    if (arg === '--') return [...found, ...argv.slice(at + 1)];
    if (VALUE_OPTIONS.has(arg)) {
      at++;
      continue;
    }
    if (VARIADIC_OPTIONS.has(arg)) {
      at++;
      while (at + 1 < argv.length && !(argv[at + 1].length > 1 && argv[at + 1].startsWith('-'))) at++;
      continue;
    }
    if (arg.length > 1 && arg.startsWith('-')) continue;
    found.push(arg);
  }
  return found;
}

/* Each command name and alias in claude 2.1.335's `claude --help`. */
function helpCommandWords(): string[] {
  const text = readFileSync(join(__dirname, '__fixtures__', 'claude-2.1.335-help-commands.txt'), 'utf8');
  const words: string[] = [];
  for (const line of text.split('\n')) {
    const match = /^ {2}([a-z][a-z|-]*)(?=\s)/.exec(line);
    if (match) words.push(...match[1].split('|'));
  }
  return words;
}

describe('buildClaudeArgs', () => {
  it('passes the session flags in order, each file in the session folder, and the start line last after --', () => {
    expect(args()).toEqual([
      '--name', 'build-12b',
      '--session-id', HARNESS_ID,
      '--settings', `${FOLDER}/settings.json`,
      '--mcp-config', `${FOLDER}/mcp.json`,
      '--plugin-dir', `${FOLDER}/plugin`,
      '--append-system-prompt-file', `${FOLDER}/memory.md`,
      '--', 'Start work on the linked issue',
    ]);
  });

  /* Claude Code exits 1 on either flag under disableSideloadFlags. */
  it.each(['local_entry', 'none'] as const)('leaves out --plugin-dir and --mcp-config and keeps every other flag for %s', (coworkTools) => {
    const full = { model: 'opus', effort: 'high', permissionMode: 'default', extraDirs: ['/w/two'] };
    const locked = args({ ...full, coworkTools });
    expect(locked).not.toContain('--plugin-dir');
    expect(locked).not.toContain('--mcp-config');
    expect(locked).toEqual(args(full).filter((arg, at, all) => ![arg, all[at - 1]].some((a) => a === '--plugin-dir' || a === '--mcp-config')));
    expect(operands(locked)).toEqual(['Start work on the linked issue']);
  });

  /* --disallowedTools takes every argument after it up to the next option, so
     a flag follows it whatever else a launch passes. */
  it.each(['flags', 'local_entry', 'none'] as const)('takes both send tools away where the send gate can’t hold, and swallows nothing, for %s', (coworkTools) => {
    for (const picks of [{}, { model: 'opus', effort: 'high', permissionMode: 'default', extraDirs: ['/w/one', '/w/two'] }]) {
      const held = args({ ...picks, coworkTools });
      const denied = args({ ...picks, coworkTools, sendGateHolds: false });
      expect(held).not.toContain('--disallowedTools');
      const at = denied.indexOf('--disallowedTools');
      expect(denied.slice(at, at + 3)).toEqual(['--disallowedTools', 'SendMessage,SendFile', '--append-system-prompt-file']);
      expect([...denied.slice(0, at), ...denied.slice(at + 2)]).toEqual(held);
      expect(operands(denied)).toEqual(['Start work on the linked issue']);
    }
  });

  it("refuses a sub-session's edits in its parent's folders on the command line too, beside the send tools", () => {
    const refusedEdits = ['Edit(//w/the parent/**)', 'Edit(//w/a?b/**)'];
    const denied = (sendGateHolds: boolean) => {
      const argv = args({ refusedEdits, sendGateHolds });
      expect(operands(argv)).toEqual(['Start work on the linked issue']);
      return argv.slice(argv.indexOf('--disallowedTools') + 1, argv.indexOf('--append-system-prompt-file'));
    };
    expect(denied(true)).toEqual(refusedEdits);
    expect(denied(false)).toEqual(['SendMessage,SendFile', ...refusedEdits]);
  });

  it('adds model, effort, permission mode and one --add-dir per extra repository before --', () => {
    const result = args({
      model: 'claude-sonnet-5-5',
      effort: 'high',
      permissionMode: 'default',
      extraDirs: ['/w/one', '/w/two'],
    });
    expect(result.slice(12)).toEqual([
      '--model', 'claude-sonnet-5-5',
      '--effort', 'high',
      '--permission-mode', 'default',
      '--add-dir', '/w/one',
      '--add-dir', '/w/two',
      '--', 'Start work on the linked issue',
    ]);
  });

  it('passes no model, effort or permission flag for the harness default and the user own setting', () => {
    const result = args();
    for (const flag of ['--model', '--effort', '--permission-mode', '--add-dir']) expect(result).not.toContain(flag);
  });

  describe('the start line', () => {
    const hostile = [
      "it's a quote",
      'say "hi"',
      '$(id)',
      'run `id` now',
      'first line\nsecond line with $(id) and `id`',
      '--dangerously-skip-permissions',
      '--allow-dangerously-skip-permissions',
      '-p',
      '--bg',
      '--',
      '--permission-mode=bypassPermissions',
      '; rm -rf ~',
    ];

    it.each(hostile)('arrives byte for byte as the one prompt after --: %j', (startLine) => {
      const result = args({ startLine });
      expect(result.at(-2)).toBe('--');
      expect(result.at(-1)).toBe(startLine);
      expect(Buffer.from(result.at(-1)!, 'utf8').equals(Buffer.from(startLine, 'utf8'))).toBe(true);
      expect(operands(result)).toEqual([startLine]);
    });

    it('reaches claude as the prompt, not as an option, for every option claude has', () => {
      for (const startLine of ['--dangerously-skip-permissions', '--permission-mode', '--settings', '-p']) {
        expect(operands(args({ startLine, extraDirs: ['/w/one'] }))).toEqual([startLine]);
      }
    });

    it.each(helpCommandWords())('refuses the claude --help command word %s', (word) => {
      expect(buildClaudeArgs(input({ startLine: word }))).toEqual({ ok: false, refused: 'start_line' });
      expect(buildClaudeArgs(input({ startLine: `  ${word}\n` }))).toEqual({ ok: false, refused: 'start_line' });
    });

    it('covers every word of claude --help in its list', () => {
      expect(CLAUDE_COMMAND_WORDS).toEqual(expect.arrayContaining(helpCommandWords()));
      expect(helpCommandWords()).toEqual(expect.arrayContaining(['update', 'upgrade', 'install', 'doctor', 'mcp', 'auth', 'rm', 'kill', 'plugins']));
    });

    it.each([...CLAUDE_COMMAND_WORDS, ...CLAUDE_ARGV_FLAG_WORDS])('refuses %s', (word) => {
      expect(buildClaudeArgs(input({ startLine: word }))).toEqual({ ok: false, refused: 'start_line' });
    });

    it('lets a line of several words through, even one that starts with a command word', () => {
      for (const startLine of ['update the README', 'rm the stale fixtures', 'install deps and run the tests', 'help me plan']) {
        expect(args({ startLine }).at(-1)).toBe(startLine);
      }
    });

    it('lets a line that starts with - through', () => {
      for (const startLine of ['- fix the bug', '-h is not help here', '--continue the plan']) {
        expect(args({ startLine }).at(-1)).toBe(startLine);
      }
    });

    it('refuses an empty line and one that claude could not receive as written', () => {
      for (const startLine of ['', '   ', '\n\t', 'a\0b', 'half an emoji \ud83d']) {
        expect(buildClaudeArgs(input({ startLine }))).toEqual({ ok: false, refused: 'start_line' });
      }
      expect(args({ startLine: 'a whole emoji 😀' }).at(-1)).toBe('a whole emoji 😀');
    });
  });

  describe('the model', () => {
    it.each(['claude-sonnet-5-5', 'opus', 'claude-opus-5-5[1m]', 'us.anthropic.claude-haiku-4-5-20251001-v1:0'])('passes %s', (model) => {
      expect(args({ model })).toContain(model);
    });

    it('passes a model id of 256 characters, the sidecar bound', () => {
      const model = `c${'x'.repeat(255)}`;
      expect(args({ model })).toContain(model);
    });

    it.each(['-p', '--dangerously-skip-permissions', '1opus', 'opus 5', "opus'", 'opus$(id)', '', 'claude-haiku-4-5@20251001', 'a/b', `c${'x'.repeat(256)}`])(
      'refuses %j',
      (model) => {
        expect(buildClaudeArgs(input({ model }))).toEqual({ ok: false, refused: 'model' });
      },
    );
  });

  describe('effort and Ultracode', () => {
    it.each(CLAUDE_EFFORT_LEVELS)('passes the CLI level %s', (effort) => {
      const result = buildClaudeArgs(input({ effort }));
      expect(result).toMatchObject({ ok: true, ultracode: 'off' });
      expect(result.ok && result.args.slice(12, 14)).toEqual(['--effort', effort]);
    });

    it.each(['ultracode', 'extreme', 'High', '-p', ''])('refuses %j', (effort) => {
      expect(buildClaudeArgs(input({ effort }))).toEqual({ ok: false, refused: 'effort' });
    });

    it('carries Ultracode at xhigh as --effort ultracode', () => {
      const result = buildClaudeArgs(input({ effort: 'xhigh', ultracode: true }));
      expect(result).toMatchObject({ ok: true, ultracode: 'effort_flag' });
      expect(result.ok && result.args.slice(12, 14)).toEqual(['--effort', 'ultracode']);
    });

    it('carries Ultracode at any other level, or the default, in settings.json', () => {
      const high = buildClaudeArgs(input({ effort: 'high', ultracode: true }));
      expect(high).toMatchObject({ ok: true, ultracode: 'settings' });
      expect(high.ok && high.args.slice(12, 14)).toEqual(['--effort', 'high']);
      const none = buildClaudeArgs(input({ effort: null, ultracode: true }));
      expect(none).toMatchObject({ ok: true, ultracode: 'settings' });
      expect(none.ok && none.args).not.toContain('--effort');
    });
  });

  describe('the permission mode', () => {
    it.each(PERMISSION_MODE_FLAGS)('passes %s', (permissionMode) => {
      expect(args({ permissionMode }).slice(12, 14)).toEqual(['--permission-mode', permissionMode]);
    });

    it.each(['manual', 'bypass', 'Default', '--dangerously-skip-permissions', ''])('refuses %j', (permissionMode) => {
      expect(buildClaudeArgs(input({ permissionMode }))).toEqual({ ok: false, refused: 'permission_mode' });
    });
  });

  it('maps each refusal to the launch-failed reason', () => {
    expect(ARGS_REFUSAL_REASONS).toEqual({
      start_line: 'start_line_refused',
      model: 'model_refused',
      effort: 'effort_refused',
      permission_mode: 'permission_mode_refused',
    });
  });

  it("copies a parent's conversation under its own id, and starts a new one without a parent", () => {
    const forkOf = '5d2c1b0a-9f8e-4d7c-8b6a-5f4e3d2c1b0a';
    expect(args({ forkOf }).slice(0, 7)).toEqual(['--name', 'build-12b', '--resume', forkOf, '--fork-session', '--session-id', HARNESS_ID]);
    expect(operands(args({ forkOf }))).toEqual(['Start work on the linked issue']);
    expect(args({ forkOf: null })).toEqual(args());
    expect(() => buildClaudeArgs(input({ forkOf: 'not-a-uuid' }))).toThrow();
  });

  it('throws on a value desktop main made wrong', () => {
    expect(() => buildClaudeArgs(input({ name: '' }))).toThrow();
    expect(() => buildClaudeArgs(input({ harnessSessionId: 'not-a-uuid' }))).toThrow();
    expect(() => buildClaudeArgs(input({ extraDirs: ['relative/dir'] }))).toThrow();
    expect(() => buildClaudeArgs(input({ sessionFolder: 'relative' }))).toThrow();
  });
});

/* A relaunch's lists end on an option's value, so claude reads no prompt
   and waits at its own: nothing starts a turn until the user types. */
describe("a relaunch's argument lists", () => {
  const relaunch = {
    name: 'build-12b', harnessSessionId: HARNESS_ID, sessionFolder: FOLDER, permissionMode: 'default', extraDirs: ['/w/one', '/w/two'], coworkTools: 'flags',
    sendGateHolds: true,
    refusedEdits: [],
  } as const;

  it('give claude no prompt on a resume', () => {
    for (const resumeEffort of ['xhigh', null]) {
      const result = buildClaudeResumeArgs({ ...relaunch, resumeEffort, resumeModel: null, ultracode: true });
      if (!result.ok) throw new Error(result.refused);
      expect(result.args).not.toContain('--');
      expect(operands(result.args)).toEqual([]);
    }
  });

  it('give claude no prompt on a fresh session', () => {
    const result = buildClaudeFreshArgs({ ...relaunch, model: 'opus', effort: 'high', ultracode: false });
    if (!result.ok) throw new Error(result.refused);
    expect(result.args).not.toContain('--');
    expect(operands(result.args)).toEqual([]);
  });

  it('throw on a resume id desktop main made wrong', () => {
    expect(() => buildClaudeSessionArgs({
      ...relaunch, conversation: { kind: 'resume', harnessSessionId: 'not-a-uuid' }, model: null, effort: null, ultracode: false,
    })).toThrow('--resume needs a lowercase UUID');
  });
});
