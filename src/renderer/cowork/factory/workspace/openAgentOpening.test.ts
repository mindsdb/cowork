import { act, renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { AgentOpening } from '../inbox/useFactoryInbox';
import { openAgentOpening } from './useFactoryWindow';
import { useWorkspaceTabs } from './useWorkspaceTabs';

const notification = { kind: 'agent' as const, workItemId: '12', sessionId: 'start', askId: 'ask-1', storeEpoch: 1, openedSeq: 4 };
const opening: AgentOpening = { kind: 'agent', sessionId: 'start', workItemId: '12', notification };

it('opens the agent on its Terminal as one step, and Back shows the view before it', () => {
  const { result } = renderHook(() => useWorkspaceTabs('account'));
  act(() => openAgentOpening(result.current, opening));
  expect(result.current.layout.tabs[1].history).toEqual([
    { kind: 'workItem', id: '12', notification },
    { kind: 'agent', id: 'start', workItemId: '12', section: 'terminal', notification },
  ]);
  act(() => result.current.history(-1));
  expect(result.current.route).toEqual({ kind: 'workItem', id: '12', notification });
});

it('opens an Anton agent on its own page, where its asks are answered', () => {
  const { result } = renderHook(() => useWorkspaceTabs('account'));
  act(() => openAgentOpening(result.current, { ...opening, notification: { ...notification, anton: true } }));
  expect(result.current.route).toEqual({ kind: 'agent', id: 'start', workItemId: '12', notification: { ...notification, anton: true } });
});

it('shows the agent where it already shows, on its Terminal, with no second copy', () => {
  const { result } = renderHook(() => useWorkspaceTabs('account'));
  act(() => result.current.open({ kind: 'agent', id: 'start', workItemId: '12' }));
  act(() => result.current.focus('home'));
  act(() => openAgentOpening(result.current, opening));
  expect(result.current.layout.activeTab).toBe('workItem:12');
  expect(result.current.route).toEqual({ kind: 'agent', id: 'start', workItemId: '12', section: 'terminal', notification });
  expect(result.current.layout.tabs[0].history.some(route => route.kind === 'agent')).toBe(false);
});
