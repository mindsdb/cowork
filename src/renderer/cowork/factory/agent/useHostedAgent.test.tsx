import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { HostedAgentInfo } from '../../../../shared/factory-launch';
import { factoryLaunch } from '../../../platform/host';
import { useHostedAgent } from './useHostedAgent';

const launch = (changes: Partial<HostedAgentInfo>): HostedAgentInfo => ({
  sessionId: 's1', launchSeq: 1, name: 'build', flowAgent: 'build', workItemId: 'w1', cliVersion: '2.1.355',
  model: null, effort: null, ultracode: false, permissionMode: 'default', cwd: '/work', commit: null, running: true, exitCode: null,
  ...changes,
} as HostedAgentInfo);

afterEach(() => { vi.restoreAllMocks(); });

it('drops what only the launch before a restart had', async () => {
  let registry = launch({});
  const receipt = launch({ setupOutput: 'Set up complete' });
  const relaunched = new Set<(id: string) => void>();
  let exited: (id: string, code: number | null, resumable?: boolean) => void = () => {};
  vi.spyOn(factoryLaunch, 'agents').mockImplementation(async () => [registry]);
  vi.spyOn(factoryLaunch, 'onData').mockReturnValue(() => {});
  vi.spyOn(factoryLaunch, 'onOpened').mockReturnValue(() => {});
  vi.spyOn(factoryLaunch, 'onExit').mockImplementation((listener) => { exited = listener; return () => {}; });
  vi.spyOn(factoryLaunch, 'onRelaunched').mockImplementation((listener) => {
    relaunched.add(listener);
    return () => { relaunched.delete(listener); };
  });
  const changed = async (next: HostedAgentInfo) => {
    registry = next;
    await act(async () => { for (const listener of [...relaunched]) listener('s1'); });
  };
  const { result } = renderHook(() => useHostedAgent('s1', true, receipt));
  await act(async () => {});

  await changed(launch({ picksRestart: true, currentMode: 'auto' }));
  expect(result.current.hosted).toMatchObject({ picksRestart: true, currentMode: 'auto', setupOutput: 'Set up complete' });
  await act(async () => { exited('s1', null, false); });
  expect(result.current.hosted).toMatchObject({ running: false, picksRestart: true });

  const next = launch({ launchSeq: 2, model: 'claude-opus-5-6', effort: 'low', ultracode: true });
  await changed(next);
  expect(result.current.hosted).toEqual(next);
});
