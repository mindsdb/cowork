import { act, renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { AgentOpening } from '../inbox/useFactoryInbox';
import { openAgentOpening } from './useFactoryWindow';
import { selectedTab } from './workspaceModel';
import { useWorkspaceTabs } from './useWorkspaceTabs';

const notification = { kind: 'agent' as const, workItemId: '12', sessionId: 'start', askId: 'ask-1', storeEpoch: 1, openedSeq: 4 };
const opening: AgentOpening = { kind: 'agent', sessionId: 'start', workItemId: '12', notification };

it("opens the agent in place in its work item's tab, on its Terminal, and Back shows the work item's page", () => {
  const { result } = renderHook(() => useWorkspaceTabs('account'));
  act(() => openAgentOpening(result.current, opening));
  const tab = selectedTab(result.current.layout);
  expect(tab?.key).toBe('workItem:12');
  expect(tab?.history).toEqual([
    { kind: 'workItem', id: '12', notification },
    { kind: 'agent', id: 'start', section: 'terminal', notification },
  ]);
  act(() => result.current.history(-1));
  expect(result.current.route).toEqual({ kind: 'workItem', id: '12', notification });
});

it('focuses the agent’s own tab, on its Terminal, when one is open', () => {
  const { result } = renderHook(() => useWorkspaceTabs('account'));
  act(() => result.current.open({ kind: 'agent', id: 'start' }));
  act(() => result.current.open({ kind: 'library' }));
  act(() => openAgentOpening(result.current, opening));
  expect(selectedTab(result.current.layout)?.key).toBe('agent:start');
  expect(result.current.route).toEqual({ kind: 'agent', id: 'start', section: 'terminal', notification });
  expect(result.current.layout.panes.flatMap(pane => pane.tabs).some(tab => tab.key === 'workItem:12')).toBe(false);
});
