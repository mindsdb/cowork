import { describe, expect, it, vi } from 'vitest';

vi.mock('../server-process', () => ({ getServerOrigin: () => 'http://127.0.0.1:26866' }));

import type { ResumeTarget } from '../../shared/factory-resume';
import type { TrayReopenIpcRequest } from '../../shared/factory-tray';
import type { ReopenTargetRead } from './agent-resume';
import type { FactoryLauncher } from './launcher';
import { createTrayReopen, readTrayReopenCheckRequest, readTrayReopenRequest, type TrayReopenDeps } from './tray-reopen';

const SESSION = '3b2f6a9e-1c44-4d5e-9e8a-000000000001';
const HARNESS_ID = '3b2f6a9e-1c44-4d5e-9e8a-000000000002';
/* The conversation a `/clear` moved the writer to after this run's tab started. */
const CLEARED_ID = '3b2f6a9e-1c44-4d5e-9e8a-000000000003';
const CODEX_ID = '019b2f6a-9e1c-7d44-9e8a-6f0b2a1c7d55';
/* The note the reader found again on version 3 at the Reopen. */
const FOUND = [{ note_id: 'tn_1', resolved_version: 3, line: 12 }];
const REQUEST: TrayReopenIpcRequest = {
  harness: 'claude_code', sendId: 'ts_1', sessionId: SESSION, pageId: 'pg_1', noteCount: 2, notes: FOUND, launchSeq: 41,
};
const CODEX_REQUEST: TrayReopenIpcRequest = { ...REQUEST, harness: 'codex_tab' };
const TYPED = { kind: 'typed', sendId: 'ts_1', agentName: 'build-12b', state: 'typed' } as const;
const RELAUNCH = { intent: 'reopen', harness: 'claude_code', announce: false, seq: 41, reopen: { sendId: 'ts_1', notes: FOUND } } as const;

/* `target` is the preview's changes to a Claude Code writer's target of
   launch 41, or the read's `refused` or `failed`. */
function deps(options: {
  relaunch?: Awaited<ReturnType<FactoryLauncher['relaunch']>>;
  held?: ReturnType<FactoryLauncher['heldConversation']>;
  liveTab?: boolean;
  missing?: boolean;
  reported?: boolean;
  target?: Partial<ResumeTarget> | 'refused' | 'failed';
} = {}) {
  const order: string[] = [];
  const target = options.target ?? {};
  const made = {
    launcher: {
      relaunch: vi.fn<FactoryLauncher['relaunch']>(async () => {
        order.push('relaunch');
        return options.relaunch ?? { ok: true as const };
      }),
      heldConversation: vi.fn(() => (options.held === undefined ? null : options.held)),
      liveTab: vi.fn(() => options.liveTab ?? false),
    },
    tray: {
      reopenSend: vi.fn(async () => { order.push('reopenSend'); return TYPED; }),
    },
    missingTranscript: vi.fn(async () => { order.push('missingTranscript'); return options.missing ?? false; }),
    missingRollout: vi.fn(async () => { order.push('missingRollout'); return options.missing ?? false; }),
    reportMissingTranscript: vi.fn(async () => { order.push('reportMissingTranscript'); return options.reported ?? true; }),
    readReopenTarget: vi.fn(async (): Promise<ReopenTargetRead> => {
      order.push('readReopenTarget');
      if (target === 'refused' || target === 'failed') return { kind: target };
      return { kind: 'target', target: {
        harness: 'claude_code', launch_seq: 41, harness_session_id: HARNESS_ID, conversation_empty: false,
        claude_config_dir: '/Users/me/claude-config', launch_mode: 'own_login', project_id: 'p1', ...target,
      } as ResumeTarget };
    }),
  } satisfies TrayReopenDeps;
  const { check, reopen } = createTrayReopen(made);
  return { ...made, order, check, reopen };
}

describe("desktop main's hosted reopen", () => {
  it("checks the transcript of the conversation the resume preview names, then relaunches the writer with the send and the notes the reader found again, quietly, on the launch the window names", async () => {
    const h = deps();
    expect(await h.reopen(REQUEST)).toEqual({ kind: 'reopened' });
    expect(h.order).toEqual(['readReopenTarget', 'missingTranscript', 'relaunch']);
    expect(h.readReopenTarget).toHaveBeenCalledExactlyOnceWith(SESSION);
    expect(h.missingTranscript).toHaveBeenCalledExactlyOnceWith({
      harness: 'claude_code', harness_session_id: HARNESS_ID, claude_config_dir: '/Users/me/claude-config', codex_home: null,
    });
    expect(h.launcher.relaunch).toHaveBeenCalledExactlyOnceWith(SESSION, RELAUNCH);
    expect(h.tray.reopenSend).not.toHaveBeenCalled();
  });

  it('reports a missing transcript for the launch and conversation it checked, and launches nothing', async () => {
    const h = deps({ missing: true });
    expect(await h.reopen(REQUEST)).toEqual({ kind: 'transcript_missing' });
    expect(h.reportMissingTranscript).toHaveBeenCalledExactlyOnceWith({ session_id: SESSION, launch_seq: 41, harness_session_id: HARNESS_ID });
    expect(h.launcher.relaunch).not.toHaveBeenCalled();
  });

  it("checks the conversation the preview names, not the one this run's tab started with, in the tab's profile when the preview names none", async () => {
    const h = deps({ missing: true, held: { launchSeq: 41, claudeConfigDir: '/Users/me/held-config', codexHome: null },
      target: { harness_session_id: CLEARED_ID, claude_config_dir: null } });
    expect(await h.reopen(REQUEST)).toEqual({ kind: 'transcript_missing' });
    expect(h.missingTranscript).toHaveBeenCalledExactlyOnceWith({
      harness: 'claude_code', harness_session_id: CLEARED_ID, claude_config_dir: '/Users/me/held-config', codex_home: null,
    });
    expect(h.reportMissingTranscript).toHaveBeenCalledExactlyOnceWith({ session_id: SESSION, launch_seq: 41, harness_session_id: CLEARED_ID });
  });

  it("takes no folder from this run's tab of another launch", async () => {
    const h = deps({ held: { launchSeq: 40, claudeConfigDir: '/Users/me/held-config', codexHome: '/Users/me/.codex' }, target: { claude_config_dir: null } });
    expect(await h.reopen(REQUEST)).toEqual({ kind: 'reopened' });
    expect(h.missingTranscript).toHaveBeenCalledExactlyOnceWith({
      harness: 'claude_code', harness_session_id: HARNESS_ID, claude_config_dir: null, codex_home: null,
    });
  });

  it("checks a Codex tab's rollout under the held tab's Codex home, reports it missing, and launches nothing", async () => {
    const h = deps({ missing: true, held: { launchSeq: 41, claudeConfigDir: null, codexHome: '/Users/me/.codex' },
      target: { harness: 'codex_tab', harness_session_id: CODEX_ID, claude_config_dir: null, launch_mode: null } });
    expect(await h.reopen(CODEX_REQUEST)).toEqual({ kind: 'transcript_missing' });
    expect(h.missingRollout).toHaveBeenCalledExactlyOnceWith({
      harness: 'codex_tab', harness_session_id: CODEX_ID, claude_config_dir: null, codex_home: '/Users/me/.codex',
    });
    expect(h.missingTranscript).not.toHaveBeenCalled();
    expect(h.reportMissingTranscript).toHaveBeenCalledExactlyOnceWith({ session_id: SESSION, launch_seq: 41, harness_session_id: CODEX_ID });
    expect(h.launcher.relaunch).not.toHaveBeenCalled();
  });

  it("reopens a Codex tab writer whose rollout is there, under the Codex home the preview names, with the send's id", async () => {
    const h = deps({ target: { harness: 'codex_tab', harness_session_id: CODEX_ID, claude_config_dir: null, codex_home: '/Volumes/data/codex' } });
    expect(await h.reopen(CODEX_REQUEST)).toEqual({ kind: 'reopened' });
    expect(h.order).toEqual(['readReopenTarget', 'missingRollout', 'relaunch']);
    expect(h.missingRollout).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ codex_home: '/Volumes/data/codex' }));
    expect(h.launcher.relaunch).toHaveBeenCalledExactlyOnceWith(SESSION, { ...RELAUNCH, harness: 'codex_tab' });
  });

  it("answers unavailable when the sidecar didn't take the missing-transcript report, and launches nothing", async () => {
    const h = deps({ missing: true, reported: false });
    expect(await h.reopen(REQUEST)).toEqual({ kind: 'not_reopened', reason: 'unavailable' });
    expect(h.launcher.relaunch).not.toHaveBeenCalled();
  });

  it("launches nothing when the resume preview couldn't be read, since no one checked the conversation", async () => {
    const h = deps({ target: 'failed' });
    expect(await h.reopen(REQUEST)).toEqual({ kind: 'not_reopened', reason: 'unavailable' });
    expect(h.missingTranscript).not.toHaveBeenCalled();
    expect(h.launcher.relaunch).not.toHaveBeenCalled();
  });

  it("checks nothing when the sidecar refuses the resume preview, and leaves the refusal to the relaunch's route", async () => {
    const h = deps({ target: 'refused' });
    expect(await h.reopen(REQUEST)).toEqual({ kind: 'reopened' });
    expect(h.order).toEqual(['readReopenTarget', 'relaunch']);
    expect(h.launcher.relaunch).toHaveBeenCalledExactlyOnceWith(SESSION, RELAUNCH);
  });

  it.each([
    ['another launch', { launch_seq: 40 }],
    ['an empty conversation', { conversation_empty: true }],
    ['no conversation', { harness_session_id: null }],
    ['another harness', { harness: 'codex_tab' }],
  ] as const)('checks no conversation when the resume preview names %s, and relaunches', async (_, target) => {
    const h = deps({ missing: true, target });
    expect(await h.reopen(REQUEST)).toEqual({ kind: 'reopened' });
    expect(h.missingTranscript).not.toHaveBeenCalled();
    expect(h.missingRollout).not.toHaveBeenCalled();
  });

  it.each([
    ['passes the MindsHub project', { launch_mode: 'mindshub' }, { hostedProjectId: 'p1' }],
    ['passes no project for the own sign-in', { launch_mode: 'own_login' }, {}],
    ['passes no project from a preview of another launch', { launch_mode: 'mindshub', launch_seq: 40 }, {}],
  ] as const)("%s to a Claude Code writer's relaunch", async (_, target, project) => {
    const h = deps({ target });
    await h.reopen(REQUEST);
    expect(h.launcher.relaunch).toHaveBeenCalledExactlyOnceWith(SESSION, { ...project, ...RELAUNCH });
  });

  it.each([
    ['not_reopenable', false],
    ['running', true],
  ] as const)(
    'sends the notes through the reopen send route, as a Retry, when the relaunch refuses %s for a writer whose tab is live (%s)',
    async (reason, liveTab) => {
      const h = deps({ relaunch: { ok: false, reason }, liveTab });
      expect(await h.reopen(REQUEST)).toEqual(TYPED);
      expect(h.order).toEqual(['readReopenTarget', 'missingTranscript', 'relaunch', 'reopenSend']);
      expect(h.tray.reopenSend).toHaveBeenCalledExactlyOnceWith({
        harness: 'claude_code', sendId: 'ts_1', sessionId: SESSION, pageId: 'pg_1', noteCount: 2, notes: FOUND,
      });
    },
  );

  it("keeps the go when the relaunch refuses running while another Reopen still starts the writer, and sends nothing", async () => {
    const h = deps({ relaunch: { ok: false, reason: 'running' }, liveTab: false });
    expect(await h.reopen(REQUEST)).toEqual({ kind: 'not_reopened', reason: 'running' });
    expect(h.launcher.liveTab).toHaveBeenCalledExactlyOnceWith(SESSION);
    expect(h.tray.reopenSend).not.toHaveBeenCalled();
  });

  it.each(['reopen_unavailable', 'go_used', 'branch_not_held', 'checkout_unavailable'] as const)(
    "gives the route's %s refusal of the go as reopen_refused, as the reopen send route does, and sends nothing",
    async (reason) => {
      const h = deps({ relaunch: { ok: false, reason } });
      expect(await h.reopen(REQUEST)).toEqual({ kind: 'reopen_refused', reason });
      expect(h.tray.reopenSend).not.toHaveBeenCalled();
    },
  );

  it.each(['restore_checkout_failed', 'page_check_failed'] as const)("names the relaunch's other refusals, as %s, and sends nothing", async (reason) => {
    const h = deps({ relaunch: { ok: false, reason } });
    expect(await h.reopen(REQUEST)).toEqual({ kind: 'not_reopened', reason });
    expect(h.tray.reopenSend).not.toHaveBeenCalled();
  });

  it.each([[['tn_1']], [[]]])("gives the route's stale_passage as the send returned to the tray, with the notes it named (%j), and sends nothing",
    async (staleNoteIds) => {
      const h = deps({ relaunch: { ok: false, reason: 'stale_passage', staleNoteIds } });
      expect(await h.reopen(REQUEST)).toEqual({ kind: 'returned', sendId: 'ts_1', agentName: null, reason: 'stale_passage', staleNoteIds });
      expect(h.tray.reopenSend).not.toHaveBeenCalled();
    });

  it.each(['claude_code', 'codex_tab'] as const)(
    "passes on both folders when a Library folder over a %s writer's config folder stopped the relaunch, and sends nothing",
    async (harness) => {
      const overlap = { libraryFolder: '/Users/me/notes', configFolder: '/Users/me/notes/claude' };
      const h = deps({ relaunch: { ok: false, reason: 'library_folder_overlaps_config', overlap } });
      expect(await h.reopen({ ...REQUEST, harness })).toEqual({ kind: 'not_reopened', reason: 'library_folder_overlaps_config', overlap });
      expect(h.tray.reopenSend).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['an extra folder', { ok: false, reason: 'extra_folder_unavailable', folder: '/Users/me/factory-notes' }],
    ['an extra folder the refusal names none of', { ok: false, reason: 'extra_folder_unavailable', folder: null }],
    ['a skill', { ok: false, reason: 'skill_unavailable', skill: { name: 'findings-format', layer: 'yours' } }],
    ['a missing skill', { ok: false, reason: 'skill_missing', slug: 'review-rules', chain: ['findings-format', 'review-rules'] }],
    ['a circular skill', { ok: false, reason: 'skill_cycle', slug: 'a', chain: ['a', 'b', 'a'] }],
  ] as const)("passes on %s that stopped the relaunch, for the send's row, and sends nothing", async (_, relaunch) => {
    const h = deps({ relaunch });
    const { ok: _ok, ...refusal } = relaunch;
    expect(await h.reopen(REQUEST)).toEqual({ kind: 'not_reopened', ...refusal });
    expect(h.tray.reopenSend).not.toHaveBeenCalled();
  });

  it('names no skill and an empty chain for a skill refusal whose headers named none', async () => {
    const h = deps({ relaunch: { ok: false, reason: 'skill_missing' } });
    expect(await h.reopen(REQUEST)).toEqual({ kind: 'not_reopened', reason: 'skill_missing', slug: null, chain: [] });
  });

  it("reads the window's request with its notes, and refuses an engine or Anton writer, a launch that is not a positive integer, or notes that don't read", () => {
    expect(readTrayReopenRequest({ ...REQUEST, extra: 1 })).toEqual(REQUEST);
    expect(readTrayReopenRequest({ ...REQUEST, notes: [] })).toEqual({ ...REQUEST, notes: [] });
    for (const bad of [{ ...REQUEST, harness: 'codex_engine' }, { ...REQUEST, harness: 'anton' }, { ...REQUEST, harness: undefined },
      { ...REQUEST, launchSeq: 0 }, { ...REQUEST, launchSeq: 4.2 }, { ...REQUEST, launchSeq: '41' }, { ...REQUEST, sessionId: 'tab-1' },
      { ...REQUEST, notes: undefined }, { ...REQUEST, notes: [{ note_id: 'tn_1' }] }]) {
      expect(readTrayReopenRequest(bad)).toBeNull();
    }
  });
});

describe("the check before a Reopen's go", () => {
  const CHECK = { harness: 'claude_code', sessionId: SESSION, launchSeq: 41 } as const;
  const expectNothingLaunched = (h: ReturnType<typeof deps>) => {
    expect(h.launcher.relaunch).not.toHaveBeenCalled();
    expect(h.tray.reopenSend).not.toHaveBeenCalled();
  };

  it("finds the conversation the resume preview names, and launches nothing", async () => {
    const h = deps();
    expect(await h.check(CHECK)).toEqual({ kind: 'checked' });
    expect(h.order).toEqual(['readReopenTarget', 'missingTranscript']);
    expect(h.missingTranscript).toHaveBeenCalledExactlyOnceWith({
      harness: 'claude_code', harness_session_id: HARNESS_ID, claude_config_dir: '/Users/me/claude-config', codex_home: null,
    });
    expectNothingLaunched(h);
  });

  it("reports a Codex tab's missing rollout for the launch it checked, and launches nothing", async () => {
    const h = deps({ missing: true, target: { harness: 'codex_tab', harness_session_id: CODEX_ID, claude_config_dir: null, codex_home: '/Users/me/.codex' } });
    expect(await h.check({ ...CHECK, harness: 'codex_tab' })).toEqual({ kind: 'transcript_missing' });
    expect(h.reportMissingTranscript).toHaveBeenCalledExactlyOnceWith({ session_id: SESSION, launch_seq: 41, harness_session_id: CODEX_ID });
    expectNothingLaunched(h);
  });

  it.each([
    ['a preview that could not be read', { target: 'failed' }, { kind: 'not_reopened', reason: 'unavailable' }],
    ['a report the sidecar did not take', { missing: true, reported: false }, { kind: 'not_reopened', reason: 'unavailable' }],
    ['a preview the sidecar refused, which the relaunch route answers', { target: 'refused' }, { kind: 'checked' }],
    ['a preview of another launch', { missing: true, target: { launch_seq: 40 } }, { kind: 'checked' }],
  ] as const)('answers %s, and launches nothing', async (_, options, outcome) => {
    const h = deps(options);
    expect(await h.check(CHECK)).toEqual(outcome);
    expectNothingLaunched(h);
  });

  it("reads the window's request, and refuses an engine or Anton writer, a session that isn't one, or a launch that is not a positive integer", () => {
    expect(readTrayReopenCheckRequest({ ...CHECK, sendId: 'ts_1' })).toEqual(CHECK);
    for (const bad of [null, { ...CHECK, harness: 'codex_engine' }, { ...CHECK, harness: 'anton' }, { ...CHECK, harness: undefined },
      { ...CHECK, launchSeq: 0 }, { ...CHECK, launchSeq: 4.2 }, { ...CHECK, launchSeq: '41' }, { ...CHECK, sessionId: 'tab-1' }]) {
      expect(readTrayReopenCheckRequest(bad)).toBeNull();
    }
  });
});
