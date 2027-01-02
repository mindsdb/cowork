import { describe, expect, expectTypeOf, it } from 'vitest';
import { NO_CLAUDE_TRUST, type ClaudeRelaunchAnswer } from '../../shared/factory-contract';
import {
  buildClaudeFreshArgs,
  buildClaudeResumeArgs,
  buildRelaunchArgs,
  resumePermissionMode,
  type ClaudeFreshArgsInput,
  type ClaudeResumeArgsInput,
  type RelaunchArgsInput,
} from './resume-args';
import type { TranscriptMode } from './transcript-mode';

const FOLDER = '/Users/tester/.cowork/factory/sessions/9e4a6b1c-2d3e-4f50-8a61-7b8c9d0e1f23';
const HARNESS_ID = '3b2f6a9e-1c44-4d5e-9e8a-6f0b2a1c7d55';
const NEW_ID = '0b6c9d1e-2f3a-4b5c-8d6e-7f8091a2b3c4';
const FILE_FLAGS = [
  '--settings', `${FOLDER}/settings.json`,
  '--mcp-config', `${FOLDER}/mcp.json`,
  '--plugin-dir', `${FOLDER}/plugin`,
  '--append-system-prompt-file', `${FOLDER}/memory.md`,
];

function resume(overrides: Partial<ClaudeResumeArgsInput> = {}): ClaudeResumeArgsInput {
  return {
    name: 'build-12b', harnessSessionId: HARNESS_ID, sessionFolder: FOLDER, resumeEffort: null, resumeModel: null,
    ultracode: false, permissionMode: null, extraDirs: [], coworkTools: 'flags', sendGateHolds: true, refusedEdits: [], ...overrides,
  };
}

function resumeArgs(overrides: Partial<ClaudeResumeArgsInput> = {}): readonly string[] {
  const result = buildClaudeResumeArgs(resume(overrides));
  if (!result.ok) throw new Error(`refused: ${result.refused}`);
  return result.args;
}

function fresh(overrides: Partial<ClaudeFreshArgsInput> = {}): ClaudeFreshArgsInput {
  return {
    name: 'build-12b', harnessSessionId: NEW_ID, sessionFolder: FOLDER, model: null, effort: null, ultracode: false,
    permissionMode: null, extraDirs: [], coworkTools: 'flags', sendGateHolds: true, refusedEdits: [], ...overrides,
  };
}

function answer(overrides: Partial<ClaudeRelaunchAnswer> = {}): ClaudeRelaunchAnswer {
  return {
    session_id: '9e4a6b1c-2d3e-4f50-8a61-7b8c9d0e1f23', launch_seq: 42, name: 'build-12b', flow_agent: 'build',
    work_item_id: '00000012-0000-4000-8000-000000000012', harness: 'claude_code', harness_session_id: HARNESS_ID, cwd: '/w/main', worktree: 'wt_1', extra_dirs: ['/w/other'], extra_folders: [], claude_trust: NO_CLAUDE_TRUST, library_folders: [], read_folders: [],
    model: 'claude-sonnet-5-5', effort: 'high', ultracode: false, resume_effort: 'high', resume_model: null, permission_pick: null,
    permission_mode: null, conversation_empty: false, memory_md: '', auto_memory_directory: null, plugin_skills: [], sideload_locked: false, hooks_locked: false, tab_open: true, ports: {},
    start_line: null, trust_step: false, ask_first: false, plan_approved: false, pick_hint: null, ...overrides,
  };
}

describe('buildClaudeResumeArgs', () => {
  it('resumes the conversation with the name, the four session-file flags and each extra folder, and no model', () => {
    expect(resumeArgs({ resumeEffort: 'high', permissionMode: 'acceptEdits', extraDirs: ['/w/one', '/w/two'] })).toEqual([
      '--name', 'build-12b',
      '--resume', HARNESS_ID,
      ...FILE_FLAGS,
      '--effort', 'high',
      '--permission-mode', 'acceptEdits',
      '--add-dir', '/w/one',
      '--add-dir', '/w/two',
    ]);
  });

  it('passes no model, no new session id, no start line and no --', () => {
    const args = resumeArgs({ resumeEffort: 'max', ultracode: true, permissionMode: 'default', extraDirs: ['/w/one'] });
    for (const flag of ['--model', '--session-id', '--']) expect(args).not.toContain(flag);
    expect(args.at(-2)).toBe('--add-dir');
  });

  it('passes no effort and no Ultracode once an event reported another level', () => {
    const result = buildClaudeResumeArgs(resume({ resumeEffort: null, ultracode: true }));
    expect(result).toEqual({ ok: true, ultracode: 'off', args: ['--name', 'build-12b', '--resume', HARNESS_ID, ...FILE_FLAGS] });
  });

  it('carries Ultracode with the resume effort: as --effort ultracode at xhigh, else in settings.json', () => {
    const xhigh = buildClaudeResumeArgs(resume({ resumeEffort: 'xhigh', ultracode: true }));
    expect(xhigh).toMatchObject({ ok: true, ultracode: 'effort_flag' });
    expect(xhigh.ok && xhigh.args.slice(-2)).toEqual(['--effort', 'ultracode']);
    const high = buildClaudeResumeArgs(resume({ resumeEffort: 'high', ultracode: true }));
    expect(high).toMatchObject({ ok: true, ultracode: 'settings' });
    expect(high.ok && high.args.slice(-2)).toEqual(['--effort', 'high']);
    expect(buildClaudeResumeArgs(resume({ resumeEffort: 'high', ultracode: false }))).toMatchObject({ ok: true, ultracode: 'off' });
  });

  it('refuses a resume effort the CLI does not take', () => {
    expect(buildClaudeResumeArgs(resume({ resumeEffort: 'ultracode' }))).toEqual({ ok: false, refused: 'effort' });
  });

  it('throws on a value desktop main made wrong', () => {
    expect(() => buildClaudeResumeArgs(resume({ harnessSessionId: 'not-a-uuid' }))).toThrow('--resume needs a lowercase UUID');
    expect(() => buildClaudeResumeArgs(resume({ extraDirs: ['relative'] }))).toThrow();
    expect(() => buildClaudeResumeArgs(resume({ sessionFolder: 'relative' }))).toThrow();
  });
});

describe('buildClaudeFreshArgs', () => {
  it("starts a new session with the agent's current model and effort, and no start line", () => {
    const result = buildClaudeFreshArgs(fresh({ model: 'opus', effort: 'high', permissionMode: 'default', extraDirs: ['/w/one'] }));
    expect(result).toEqual({
      ok: true,
      ultracode: 'off',
      args: [
        '--name', 'build-12b', '--session-id', NEW_ID, ...FILE_FLAGS,
        '--model', 'opus', '--effort', 'high', '--permission-mode', 'default', '--add-dir', '/w/one',
      ],
    });
  });

  it('carries Ultracode with the effort, per the carrier, and not without one', () => {
    const xhigh = buildClaudeFreshArgs(fresh({ effort: 'xhigh', ultracode: true }));
    expect(xhigh).toMatchObject({ ok: true, ultracode: 'effort_flag' });
    expect(xhigh.ok && xhigh.args.slice(-2)).toEqual(['--effort', 'ultracode']);
    expect(buildClaudeFreshArgs(fresh({ effort: 'high', ultracode: true }))).toMatchObject({ ok: true, ultracode: 'settings' });
    expect(buildClaudeFreshArgs(fresh({ effort: null, ultracode: true }))).toMatchObject({ ok: true, ultracode: 'off' });
  });

  it('refuses a model the go would refuse', () => {
    expect(buildClaudeFreshArgs(fresh({ model: '-p' }))).toEqual({ ok: false, refused: 'model' });
  });
});

const NO_MODE: TranscriptMode = { kind: 'none' };
const UNREADABLE: TranscriptMode = { kind: 'unreadable' };
const inTranscript = (mode: string): TranscriptMode => ({ kind: 'mode', mode });

describe('resumePermissionMode', () => {
  it.each([
    /* Plan mode the last hook reported wins over the pick and the
       transcript, whose entry still names the mode before EnterPlanMode
       until Claude Code's next flush: Build waits on its go after a restore. */
    ['default', inTranscript('default'), 'plan', null, 'plan'],
    [null, inTranscript('acceptEdits'), 'plan', null, 'plan'],
    [null, UNREADABLE, 'plan', null, 'plan'],
    /* The transcript can still say plan after the go, so it never sends plan. */
    ['default', inTranscript('plan'), 'default', null, 'default'],
    [null, inTranscript('plan'), 'acceptEdits', null, null],
    /* The mode the user left the agent in wins over its pick. */
    ['default', inTranscript('auto'), 'default', null, 'auto'],
    ['acceptEdits', inTranscript('default'), 'default', null, 'default'],
    ['auto', inTranscript('manual'), 'auto', null, 'default'],
    /* The transcript wins over the hook: Shift+Tab fires no hook. */
    [null, inTranscript('default'), 'acceptEdits', null, 'default'],
    [null, inTranscript('acceptEdits'), 'default', null, 'acceptEdits'],
    /* With no transcript entry, the hook's value decides, then the pick. */
    [null, NO_MODE, 'default', null, 'default'],
    ['default', NO_MODE, 'acceptEdits', null, 'acceptEdits'],
    ['plan', NO_MODE, null, null, 'plan'],
    [null, NO_MODE, null, null, null],
    /* A mode that skips every ask comes back only from the pick or the user's settings. */
    [null, inTranscript('bypassPermissions'), 'bypassPermissions', null, null],
    ['default', inTranscript('dontAsk'), null, null, 'default'],
    ['bypassPermissions', inTranscript('bypassPermissions'), null, null, 'bypassPermissions'],
    /* An unreadable transcript may hide a Shift+Tab into manual mode, so the
       pick decides, else the strictest. */
    ['acceptEdits', UNREADABLE, null, null, 'acceptEdits'],
    [null, UNREADABLE, 'acceptEdits', null, 'default'],
    /* What this run saw last is the newest of all. */
    ['default', inTranscript('default'), 'default', 'auto', 'auto'],
    ['default', inTranscript('auto'), 'auto', 'default', 'default'],
    ['default', inTranscript('default'), 'default', 'plan', 'plan'],
    ['default', inTranscript('default'), 'plan', 'acceptEdits', 'acceptEdits'],
    [null, UNREADABLE, null, 'auto', 'auto'],
  ] as const)('pick %s, transcript %j, hook %s, seen in this run %s: %s', (pick, transcriptMode, hookMode, currentMode, expected) => {
    expect(resumePermissionMode({ pick, transcriptMode, hookMode, currentMode, pickHolds: false, heldPlanGoMode: null })).toBe(expected);
  });

  it("keeps an agent out of auto mode once an approval of its plan took it out, whatever names auto last, and leaves plan mode as it was", () => {
    const left = { pick: 'default', pickHolds: true, heldPlanGoMode: null } as const;
    expect(resumePermissionMode({ ...left, transcriptMode: inTranscript('auto'), hookMode: 'auto', currentMode: null })).toBe('default');
    expect(resumePermissionMode({ ...left, transcriptMode: inTranscript('auto'), hookMode: 'plan', currentMode: null })).toBe('plan');
  });

  /* A held approval of the agent's plan starts it in the go's mode, over a
     plan mode the hook or the transcript still reports from before the hold. */
  it.each(['default', 'acceptEdits'] as const)("starts a held plan's go in %s, whatever the pick, the transcript and the hook say", (held) => {
    for (const [pick, transcriptMode, hookMode] of [
      ['plan', inTranscript('plan'), 'plan'], [null, NO_MODE, null], ['acceptEdits', UNREADABLE, 'default'],
    ] as const) {
      expect(resumePermissionMode({ pick, transcriptMode, hookMode, currentMode: 'plan', pickHolds: true, heldPlanGoMode: held })).toBe(held);
    }
  });
});

describe('buildRelaunchArgs', () => {
  it('takes only a Claude Code answer, whose conversation id is never null', () => {
    expectTypeOf<RelaunchArgsInput['answer']>().toEqualTypeOf<ClaudeRelaunchAnswer>();
    expectTypeOf<RelaunchArgsInput['answer']['harness_session_id']>().toEqualTypeOf<string>();
  });

  it.each([false, true])('leaves out the sideload flags under the lock for a resume and a fresh session (empty %s)', (empty) => {
    const result = buildRelaunchArgs({
      answer: answer({ conversation_empty: empty }), sessionFolder: FOLDER, transcriptMode: NO_MODE, currentMode: null, newHarnessSessionId: NEW_ID, coworkTools: 'local_entry', sendGateHolds: true, refusedEdits: [], extraFolders: [],
    });
    if (!result.ok) throw new Error(result.refused);
    expect(result.args).not.toContain('--plugin-dir');
    expect(result.args).not.toContain('--mcp-config');
    expect(result.args).toContain('--settings');
    expect(result.args).toContain('--append-system-prompt-file');
  });

  it.each([false, true])('takes both send tools away where the send gate can’t hold, and changes nothing else (empty conversation: %s)', (empty) => {
    const base = {
      answer: answer({ conversation_empty: empty }), sessionFolder: FOLDER, transcriptMode: NO_MODE, currentMode: null, newHarnessSessionId: NEW_ID,
      coworkTools: 'flags' as const, extraFolders: [], prompt: 'Notes on the intro',
    };
    const held = buildRelaunchArgs({ ...base, sendGateHolds: true, refusedEdits: [] });
    const denied = buildRelaunchArgs({ ...base, sendGateHolds: false, refusedEdits: [] });
    if (!held.ok || !denied.ok) throw new Error('refused');
    expect(held.args).not.toContain('--disallowedTools');
    const at = denied.args.indexOf('--disallowedTools');
    expect(denied.args.slice(at, at + 3)).toEqual(['--disallowedTools', 'SendMessage,SendFile', '--append-system-prompt-file']);
    expect([...denied.args.slice(0, at), ...denied.args.slice(at + 2)]).toEqual(held.args);
    expect(denied.args.slice(-2)).toEqual(['--', 'Notes on the intro']);
  });

  it("copies the parent's conversation again only while the sub-session's own start line is still owed", () => {
    const forkOf = '5d2c1b0a-9f8e-4d7c-8b6a-5f4e3d2c1b0a';
    const relaunch = (overrides: Partial<ClaudeRelaunchAnswer>) => {
      const built = buildRelaunchArgs({
        answer: answer({ flow_agent: 'sub_session', sub_session: { parent_session_id: 'p1', fork_of: forkOf, fork_config_dir: null, parent_folders: [], may_write: true }, ...overrides }),
        sessionFolder: FOLDER, transcriptMode: NO_MODE, currentMode: null, newHarnessSessionId: NEW_ID, coworkTools: 'flags', sendGateHolds: true, refusedEdits: [], extraFolders: [],
      });
      if (!built.ok) throw new Error(built.refused);
      return built.args.slice(2, 7);
    };
    expect(relaunch({ conversation_empty: true, start_line: 'Check the tests.' })).toEqual(['--resume', forkOf, '--fork-session', '--session-id', NEW_ID]);
    expect(relaunch({ conversation_empty: true })).toEqual(['--session-id', NEW_ID, ...FILE_FLAGS.slice(0, 3)]);
    expect(relaunch({})).toEqual(['--resume', HARNESS_ID, ...FILE_FLAGS.slice(0, 3)]);
  });

  it('resumes the newest conversation when it holds history, as one /resume or /branch opened does before its first turn', () => {
    const result = buildRelaunchArgs({ answer: answer(), sessionFolder: FOLDER, transcriptMode: inTranscript('default'), currentMode: null, newHarnessSessionId: NEW_ID, coworkTools: 'flags', sendGateHolds: true, refusedEdits: [], extraFolders: [] });
    expect(result).toEqual({
      ok: true, fresh: false, harnessSessionId: HARNESS_ID, ultracode: 'off', permissionMode: 'default',
      args: ['--name', 'build-12b', '--resume', HARNESS_ID, ...FILE_FLAGS, '--effort', 'high', '--permission-mode', 'default', '--add-dir', '/w/other'],
    });
  });

  it("passes the model the user picked after the last turn as --model, since --resume takes the last reply's", () => {
    const picked = buildRelaunchArgs({
      answer: answer({ resume_model: 'claude-sonnet-5-5', model: 'claude-sonnet-5-5' }), sessionFolder: FOLDER,
      transcriptMode: NO_MODE, currentMode: null, newHarnessSessionId: NEW_ID, coworkTools: 'flags', sendGateHolds: true, refusedEdits: [], extraFolders: [],
    });
    if (!picked.ok) throw new Error(picked.refused);
    expect(picked.args.slice(0, 6)).toEqual(['--name', 'build-12b', '--resume', HARNESS_ID, '--settings', `${FOLDER}/settings.json`]);
    expect(picked.args).toContain('--model');
    expect(picked.args[picked.args.indexOf('--model') + 1]).toBe('claude-sonnet-5-5');
    const kept = buildRelaunchArgs({ answer: answer({ resume_model: null }), sessionFolder: FOLDER, transcriptMode: NO_MODE, currentMode: null, newHarnessSessionId: NEW_ID, coworkTools: 'flags', sendGateHolds: true, refusedEdits: [], extraFolders: [] });
    if (!kept.ok) throw new Error(kept.refused);
    expect(kept.args).not.toContain('--model');
    expect(buildRelaunchArgs({
      answer: answer({ resume_model: '--dangerously-skip-permissions' }), sessionFolder: FOLDER, transcriptMode: NO_MODE, currentMode: null, newHarnessSessionId: NEW_ID, coworkTools: 'flags', sendGateHolds: true, refusedEdits: [], extraFolders: [],
    })).toEqual({ ok: false, refused: 'model' });
  });

  it("starts a fresh session under the new id when the newest conversation is empty, as after /clear with no turn, at the row's resume effort", () => {
    const result = buildRelaunchArgs({
      answer: answer({ conversation_empty: true, permission_pick: 'plan', effort: 'high', resume_effort: 'low' }), sessionFolder: FOLDER,
      transcriptMode: NO_MODE, currentMode: null, newHarnessSessionId: NEW_ID, coworkTools: 'flags', sendGateHolds: true, refusedEdits: [], extraFolders: [],
    });
    expect(result).toEqual({
      ok: true, fresh: true, harnessSessionId: NEW_ID, ultracode: 'off', permissionMode: 'plan',
      args: [
        '--name', 'build-12b', '--session-id', NEW_ID, ...FILE_FLAGS,
        '--model', 'claude-sonnet-5-5', '--effort', 'low', '--permission-mode', 'plan', '--add-dir', '/w/other',
      ],
    });
  });

  it("passes no effort and no Ultracode to a fresh session once an event cleared the row's resume effort", () => {
    /* The pick's effort is the launch's level after an /effort change, which
       no hook reports, so passing it would undo the user's level. */
    const result = buildRelaunchArgs({
      answer: answer({ conversation_empty: true, effort: 'high', ultracode: true, resume_effort: null }), sessionFolder: FOLDER,
      transcriptMode: NO_MODE, currentMode: null, newHarnessSessionId: NEW_ID, coworkTools: 'flags', sendGateHolds: true, refusedEdits: [], extraFolders: [],
    });
    expect(result).toMatchObject({ ok: true, fresh: true, ultracode: 'off' });
    expect(result.ok && result.args).not.toContain('--effort');
  });

  it("passes a held plan's go mode in place of plan, and plan as before without one", () => {
    const planning = { permission_mode: 'plan', permission_pick: 'plan' } as const;
    for (const mode of ['default', 'acceptEdits'] as const) {
      const held = buildRelaunchArgs({
        answer: answer({ ...planning, held_plan_go: { permission_mode: mode, line: 'Your plan is approved. Go on to Code.', note: null } }), sessionFolder: FOLDER,
        transcriptMode: inTranscript('plan'), currentMode: null, newHarnessSessionId: NEW_ID, coworkTools: 'flags', sendGateHolds: true, refusedEdits: [], extraFolders: [],
      });
      if (!held.ok) throw new Error(held.refused);
      expect(held.permissionMode).toBe(mode);
      expect(held.args[held.args.indexOf('--permission-mode') + 1]).toBe(mode);
    }
    const plain = buildRelaunchArgs({
      answer: answer(planning), sessionFolder: FOLDER, transcriptMode: inTranscript('plan'), currentMode: null, newHarnessSessionId: NEW_ID, coworkTools: 'flags', sendGateHolds: true, refusedEdits: [], extraFolders: [],
    });
    if (!plain.ok) throw new Error(plain.refused);
    expect(plain.permissionMode).toBe('plan');
    expect(plain.args[plain.args.indexOf('--permission-mode') + 1]).toBe('plan');
  });

  it('answers the --permission-mode its list carries, and null when it carries none', () => {
    const cases = [
      answer({ permission_pick: 'acceptEdits' }),
      answer({ permission_mode: 'default' }),
      answer({ permission_mode: 'acceptEdits' }),
      answer({ conversation_empty: true, permission_pick: 'plan' }),
      answer({ conversation_empty: true }),
    ];
    for (const relaunch of cases) {
      const result = buildRelaunchArgs({ answer: relaunch, sessionFolder: FOLDER, transcriptMode: NO_MODE, currentMode: null, newHarnessSessionId: NEW_ID, coworkTools: 'flags', sendGateHolds: true, refusedEdits: [], extraFolders: [] });
      if (!result.ok) throw new Error(`refused: ${result.refused}`);
      const at = result.args.indexOf('--permission-mode');
      expect(result.permissionMode).toBe(at < 0 ? null : result.args[at + 1]);
    }
  });

  it("falls back to the hook's mode when the transcript has no entry, and passes default when it could not be read", () => {
    const result = buildRelaunchArgs({
      answer: answer({ permission_mode: 'default' }), sessionFolder: FOLDER, transcriptMode: NO_MODE, currentMode: null, newHarnessSessionId: NEW_ID, coworkTools: 'flags', sendGateHolds: true, refusedEdits: [], extraFolders: [],
    });
    expect(result.ok && result.args).toContain('--permission-mode');
    const none = buildRelaunchArgs({
      answer: answer({ permission_mode: 'default' }), sessionFolder: FOLDER, transcriptMode: inTranscript('plan'), currentMode: null, newHarnessSessionId: NEW_ID, coworkTools: 'flags', sendGateHolds: true, refusedEdits: [], extraFolders: [],
    });
    expect(none.ok && none.args).not.toContain('--permission-mode');
    const unread = buildRelaunchArgs({
      answer: answer({ permission_mode: 'acceptEdits' }), sessionFolder: FOLDER, transcriptMode: UNREADABLE, currentMode: null, newHarnessSessionId: NEW_ID, coworkTools: 'flags', sendGateHolds: true, refusedEdits: [], extraFolders: [],
    });
    expect(unread).toMatchObject({ ok: true, permissionMode: 'default' });
  });

  it("says where Ultracode goes from the resume effort, so settings.json carries it only while that is set", () => {
    const withEffort = buildRelaunchArgs({
      answer: answer({ ultracode: true, resume_effort: 'high' }), sessionFolder: FOLDER, transcriptMode: NO_MODE, currentMode: null, newHarnessSessionId: NEW_ID, coworkTools: 'flags', sendGateHolds: true, refusedEdits: [], extraFolders: [],
    });
    expect(withEffort).toMatchObject({ ok: true, ultracode: 'settings' });
    const cleared = buildRelaunchArgs({
      answer: answer({ ultracode: true, resume_effort: null }), sessionFolder: FOLDER, transcriptMode: NO_MODE, currentMode: null, newHarnessSessionId: NEW_ID, coworkTools: 'flags', sendGateHolds: true, refusedEdits: [], extraFolders: [],
    });
    expect(cleared).toMatchObject({ ok: true, ultracode: 'off' });
    expect(cleared.ok && cleared.args).not.toContain('--effort');
  });

  it.each([false, true])("passes the Project's extra folders after the worktrees, and none the list no longer names (empty conversation: %s)", (empty) => {
    const tail = (extraFolders: readonly string[]) => {
      const result = buildRelaunchArgs({
        answer: answer({ conversation_empty: empty }), sessionFolder: FOLDER, transcriptMode: NO_MODE, currentMode: null, newHarnessSessionId: NEW_ID, extraFolders, coworkTools: 'flags', sendGateHolds: true, refusedEdits: [],
      });
      if (!result.ok) throw new Error(result.refused);
      return result.args.slice(result.args.indexOf('--add-dir'));
    };
    expect(tail(['/notes', '/prompts'])).toEqual(['--add-dir', '/w/other', '--add-dir', '/notes', '--add-dir', '/prompts']);
    expect(tail(['/prompts'])).toEqual(['--add-dir', '/w/other', '--add-dir', '/prompts']);
    expect(tail([])).toEqual(['--add-dir', '/w/other']);
  });

  it("ends a tray reopen's list with -- and the send's message, which claude's first turn reads", () => {
    const base = { answer: answer(), sessionFolder: FOLDER, transcriptMode: inTranscript('default'), currentMode: null, newHarnessSessionId: NEW_ID, coworkTools: 'flags' as const, sendGateHolds: true, refusedEdits: [], extraFolders: [] };
    const plain = buildRelaunchArgs(base);
    const reopened = buildRelaunchArgs({ ...base, prompt: 'Notes on the intro (ts_1):\n> the intro' });
    if (!plain.ok || !reopened.ok) throw new Error('refused');
    expect(reopened.args).toEqual([...plain.args, '--', 'Notes on the intro (ts_1):\n> the intro']);
  });

  it.each(['', '  ', 'doctor', '--hard-fail', 'notes\0'])("refuses a tray reopen's message %j that the first launch's start line check refuses", (prompt) => {
    expect(buildRelaunchArgs({
      answer: answer(), sessionFolder: FOLDER, transcriptMode: NO_MODE, currentMode: null, newHarnessSessionId: NEW_ID, coworkTools: 'flags', sendGateHolds: true, refusedEdits: [], extraFolders: [], prompt,
    })).toEqual({ ok: false, refused: 'start_line' });
  });

  it('refuses what the builders refuse', () => {
    expect(buildRelaunchArgs({
      answer: answer({ resume_effort: 'turbo' as ClaudeRelaunchAnswer['resume_effort'] }), sessionFolder: FOLDER, transcriptMode: NO_MODE, currentMode: null, newHarnessSessionId: NEW_ID, coworkTools: 'flags', sendGateHolds: true, refusedEdits: [], extraFolders: [],
    })).toEqual({ ok: false, refused: 'effort' });
  });
});
