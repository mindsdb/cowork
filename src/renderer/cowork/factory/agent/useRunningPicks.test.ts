import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { HostedAgentInfo } from '../../../../shared/factory-launch';

const host = vi.hoisted(() => ({ restartForPicks: vi.fn(async () => ({ kind: 'restarted' })) }));
vi.mock('../../../platform/host', async importActual => ({
  ...await importActual<typeof import('../../../platform/host')>(), factoryLaunch: { restartForPicks: host.restartForPicks },
}));
vi.mock('../../api', async importActual => ({ ...await importActual<typeof import('../../api')>(), authFetch: vi.fn() }));

import { authFetch } from '../../api';
import { agent } from '../inbox/inboxFixtures';
import type { InboxAgent } from '../inbox/inboxModel';
import { lineShowsPicks, picksControl, useRunningPicks, type PicksControl } from './useRunningPicks';

const SESSION = '3b2f6a9e-1c44-4d5e-9e8a-6f0b2a1c7d55';
const RUNNING: HostedAgentInfo = {
  sessionId: SESSION, launchSeq: 41, name: 'Build', flowAgent: 'build', workItemId: null, cliVersion: '2.1.355',
  model: 'claude-opus-5-5', effort: 'high', ultracode: false, permissionMode: null, cwd: '/work', commit: null, running: true, exitCode: null,
};
const RESUMABLE: HostedAgentInfo = { ...RUNNING, running: false, resumable: true, exitCode: 137 };
const DONE: HostedAgentInfo = { ...RUNNING, running: false, exitCode: 0 };
const PLAN = { effort: 'high', ultracode: false } as const;
const row = (fields: Partial<InboxAgent> = {}) => agent(SESSION, null, fields);
const stopped = row({ group: 'stopped', state: 'stopped' });
const coordinator = row({ flow_agent: 'coordinator' });

describe('whether an agent takes a pick', () => {
  it.each<[string, Parameters<typeof picksControl>[0], PicksControl]>([
    ['a running agent', { harness: 'claude_code', row: row(), hosted: RUNNING }, 'on'],
    ['a running agent that waits on the user', { harness: 'claude_code', row: row({ group: 'needs_you', state: 'needs_you' }), hosted: RUNNING }, 'on'],
    ['a stopped agent that can resume', { harness: 'claude_code', row: stopped, hosted: RESUMABLE }, 'on'],
    ['a stopped agent with no tab in this run', { harness: 'claude_code', row: stopped, hosted: null }, 'on'],
    ['an agent whose process ended for good', { harness: 'claude_code', row: row(), hosted: DONE }, 'none'],
    ['an agent whose row says it ended, with a tab that could resume', { harness: 'claude_code', row: row({ group: 'ended' }), hosted: RESUMABLE }, 'none'],
    ['an agent whose row says it ended, with no tab', { harness: 'claude_code', row: row({ group: 'ended' }), hosted: null }, 'none'],
    ['an agent whose row has not loaded', { harness: 'claude_code', row: undefined, hosted: RUNNING }, 'none'],
    ['an agent that restarts on its picks', { harness: 'claude_code', row: row(), hosted: { ...DONE, picksRestart: true } }, 'off'],
    ['an agent that restarts for its plan', { harness: 'claude_code', row: row(), hosted: { ...RUNNING, planRestart: PLAN } }, 'off'],
    ['an agent that Restart now is out for', { harness: 'claude_code', row: row(), hosted: RUNNING, restarting: true }, 'off'],
    ['a running coordinator', { harness: 'claude_code', row: coordinator, hosted: RUNNING }, 'off'],
    ['a stopped coordinator', { harness: 'claude_code', row: coordinator, hosted: RESUMABLE }, 'on'],
    ['a Codex tab', { harness: 'codex_tab', row: row({ harness: 'codex_tab' }), hosted: RUNNING }, 'none'],
    ['an agent with no Terminal', { harness: null, row: row({ harness: 'codex_engine' }), hosted: null }, 'none'],
  ])('%s', (_who, state, control) => {
    expect(picksControl(state)).toBe(control);
  });

  it('shows the control on every line that takes or holds a pick, but a stopped coordinator’s', () => {
    expect((['on', 'off', 'none'] as const).map(control => [lineShowsPicks(control, 'build'), lineShowsPicks(control, 'coordinator')]))
      .toEqual([[true, false], [true, true], [false, false]]);
  });
});

/* The menus stay closed then, so only a caller that skips them gets here. */
describe('a pick or a restart asked for while the control is not on', () => {
  it.each([
    ['a running coordinator', coordinator, RUNNING], ['an agent that restarts', row(), { ...RUNNING, picksRestart: true as const }],
    ['an agent that ended for good', row({ group: 'ended' }), DONE],
  ])('saves nothing and restarts nothing for %s', async (_who, shown, hosted) => {
    const { result } = renderHook(() => useRunningPicks({ sessionId: SESSION, harness: 'claude_code', row: shown, hosted }));
    await act(async () => {
      await result.current.change({ ...result.current.pick, model: 'sonnet' });
      await result.current.restartNow();
    });
    expect(authFetch).not.toHaveBeenCalled();
    expect(host.restartForPicks).not.toHaveBeenCalled();
    expect(result.current.failure).toBeNull();
  });
});
