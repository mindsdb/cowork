import { describe, expect, it, vi } from 'vitest';

vi.mock('../server-process', () => ({ getServerOrigin: () => 'http://127.0.0.1:26866' }));

import type { ResumeTarget } from '../../shared/factory-resume';
import type { TrayReopenIpcRequest } from '../../shared/factory-tray';
import type { FactoryLauncher, RelaunchOptions } from './launcher';
import { createTrayReopen, readTrayReopenRequest, type TrayReopenDeps } from './tray-reopen';

const SESSION = '3b2f6a9e-1c44-4d5e-9e8a-000000000001';
const HARNESS_ID = '3b2f6a9e-1c44-4d5e-9e8a-000000000002';
const FENCE = { scope: 'account:org', switches: 0, ends: 0 };
const REQUEST: TrayReopenIpcRequest = { harness: 'claude_code', sendId: 'ts_1', sessionId: SESSION, pageId: 'pg_1', noteCount: 2, launchSeq: 41 };
const TYPED = { kind: 'typed', sendId: 'ts_1', agentName: 'build-12b', state: 'typed' } as const;

function deps(options: {
  relaunch?: Awaited<ReturnType<FactoryLauncher['relaunch']>>;
  held?: ReturnType<FactoryLauncher['heldConversation']>;
  missing?: boolean;
  target?: Partial<ResumeTarget> | null;
} = {}) {
  const order: string[] = [];
  const made = {
    launcher: {
      relaunch: vi.fn<FactoryLauncher['relaunch']>(async () => {
        order.push('relaunch');
        return options.relaunch ?? { ok: true as const };
      }),
      heldConversation: vi.fn(() => (options.held === undefined
        ? { launchSeq: 41, harnessSessionId: HARNESS_ID, claudeConfigDir: null } : options.held)),
    },
    tray: {
      reopenSend: vi.fn(async () => { order.push('reopenSend'); return TYPED; }),
      joinReopened: vi.fn(async () => true),
    },
    fence: vi.fn(() => FENCE),
    missingTranscript: vi.fn(async () => { order.push('missingTranscript'); return options.missing ?? false; }),
    reportMissingTranscript: vi.fn(async () => { order.push('reportMissingTranscript'); return true; }),
    readReopenTarget: vi.fn(async () => (options.target ? {
      harness: 'claude_code', launch_seq: 41, harness_session_id: HARNESS_ID, conversation_empty: false,
      claude_config_dir: '/Users/me/claude-config', ...options.target,
    } as ResumeTarget : null)),
  } satisfies TrayReopenDeps;
  return { ...made, order, reopen: createTrayReopen(made) };
}

describe("desktop main's hosted reopen", () => {
  it("checks a Claude Code writer's transcript, then relaunches it with the send, quietly, on the launch the window names", async () => {
    const h = deps();
    expect(await h.reopen(REQUEST)).toEqual({ kind: 'reopened' });
    expect(h.order).toEqual(['missingTranscript', 'relaunch']);
    expect(h.missingTranscript).toHaveBeenCalledExactlyOnceWith({ claude_config_dir: null, harness_session_id: HARNESS_ID });
    expect(h.launcher.relaunch).toHaveBeenCalledExactlyOnceWith(SESSION, {
      intent: 'reopen', harness: 'claude_code', announce: false, seq: 41, reopen: { sendId: 'ts_1', queue: expect.any(Function) },
    });
    expect(h.tray.reopenSend).not.toHaveBeenCalled();
  });

  it('reports a missing transcript for the launch and conversation it checked, and launches nothing', async () => {
    const h = deps({ missing: true, held: { launchSeq: 41, harnessSessionId: HARNESS_ID, claudeConfigDir: '/Users/me/claude-config' } });
    expect(await h.reopen(REQUEST)).toEqual({ kind: 'transcript_missing' });
    expect(h.missingTranscript).toHaveBeenCalledExactlyOnceWith({ claude_config_dir: '/Users/me/claude-config', harness_session_id: HARNESS_ID });
    expect(h.reportMissingTranscript).toHaveBeenCalledExactlyOnceWith({ session_id: SESSION, launch_seq: 41, harness_session_id: HARNESS_ID });
    expect(h.launcher.relaunch).not.toHaveBeenCalled();
  });

  it("checks no transcript when this run holds no tab of the launch the window names, nor for a Codex tab", async () => {
    const other = deps({ missing: true, held: { launchSeq: 40, harnessSessionId: HARNESS_ID, claudeConfigDir: null } });
    expect(await other.reopen(REQUEST)).toEqual({ kind: 'reopened' });
    const none = deps({ missing: true, held: null });
    expect(await none.reopen(REQUEST)).toEqual({ kind: 'reopened' });
    const codex = deps({ missing: true });
    expect(await codex.reopen({ ...REQUEST, harness: 'codex_tab' })).toEqual({ kind: 'reopened' });
    for (const h of [other, none, codex]) {
      expect(h.missingTranscript).not.toHaveBeenCalled();
      expect(h.reportMissingTranscript).not.toHaveBeenCalled();
    }
  });

  it("after a restart, checks the conversation the sidecar's resume preview names for the launch the window names", async () => {
    const h = deps({ missing: true, held: null, target: {} });
    expect(await h.reopen(REQUEST)).toEqual({ kind: 'transcript_missing' });
    expect(h.readReopenTarget).toHaveBeenCalledExactlyOnceWith(SESSION);
    expect(h.missingTranscript).toHaveBeenCalledExactlyOnceWith({ claude_config_dir: '/Users/me/claude-config', harness_session_id: HARNESS_ID });
    expect(h.reportMissingTranscript).toHaveBeenCalledExactlyOnceWith({ session_id: SESSION, launch_seq: 41, harness_session_id: HARNESS_ID });
    expect(h.launcher.relaunch).not.toHaveBeenCalled();
  });

  it.each([
    ['another launch', { launch_seq: 40 }],
    ['an empty conversation', { conversation_empty: true }],
    ['no conversation', { harness_session_id: null }],
    ['another harness', { harness: 'codex_tab' }],
  ] as const)("after a restart, checks no transcript when the resume preview names %s, and relaunches", async (_, target) => {
    const h = deps({ missing: true, held: null, target });
    expect(await h.reopen(REQUEST)).toEqual({ kind: 'reopened' });
    expect(h.missingTranscript).not.toHaveBeenCalled();
  });

  it("reads no resume preview while this run holds the writer's tab", async () => {
    const h = deps({ target: {} });
    await h.reopen(REQUEST);
    expect(h.readReopenTarget).not.toHaveBeenCalled();
  });

  it("puts a reopened Codex tab writer's queued send in its queue under the fence taken before the relaunch", async () => {
    const h = deps();
    await h.reopen({ ...REQUEST, harness: 'codex_tab' });
    const { reopen } = h.launcher.relaunch.mock.calls[0][1];
    const send = { send_id: 'ts_1' } as Parameters<NonNullable<RelaunchOptions['reopen']>['queue']>[0];
    expect(await reopen!.queue(send)).toBe(true);
    expect(h.tray.joinReopened).toHaveBeenCalledExactlyOnceWith(send, { pageId: 'pg_1', noteCount: 2 }, FENCE);
  });

  it.each(['not_reopenable', 'running'] as const)(
    'sends the notes through the reopen send route, as a Retry, when the relaunch refuses %s for a writer whose tab is live',
    async (reason) => {
      const h = deps({ relaunch: { ok: false, reason } });
      expect(await h.reopen(REQUEST)).toEqual(TYPED);
      expect(h.order).toEqual(['missingTranscript', 'relaunch', 'reopenSend']);
      expect(h.tray.reopenSend).toHaveBeenCalledExactlyOnceWith({ harness: 'claude_code', sendId: 'ts_1', sessionId: SESSION, pageId: 'pg_1', noteCount: 2 });
    },
  );

  it("names the relaunch's other refusals, and sends nothing", async () => {
    const h = deps({ relaunch: { ok: false, reason: 'restore_checkout_failed' } });
    expect(await h.reopen(REQUEST)).toEqual({ kind: 'not_reopened', reason: 'restore_checkout_failed' });
    expect(h.tray.reopenSend).not.toHaveBeenCalled();
  });

  it("reads the window's request, and refuses an engine or Anton writer or a launch that is not a positive integer", () => {
    expect(readTrayReopenRequest({ ...REQUEST, extra: 1 })).toEqual(REQUEST);
    for (const bad of [{ ...REQUEST, harness: 'codex_engine' }, { ...REQUEST, harness: 'anton' }, { ...REQUEST, harness: undefined },
      { ...REQUEST, launchSeq: 0 }, { ...REQUEST, launchSeq: 4.2 }, { ...REQUEST, launchSeq: '41' }, { ...REQUEST, sessionId: 'tab-1' }]) {
      expect(readTrayReopenRequest(bad)).toBeNull();
    }
  });
});
