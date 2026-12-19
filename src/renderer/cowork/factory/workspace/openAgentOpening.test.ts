import { act, renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { AgentOpening } from '../inbox/useFactoryInbox';
import { openAgentOpening } from './useFactoryWindow';
import { useWorkspacePanes } from './useWorkspacePanes';

const notification = { kind: 'agent' as const, workItemId: '12', sessionId: 'start', askId: 'ask-1', storeEpoch: 1, openedSeq: 4 };
const opening: AgentOpening = { kind: 'agent', sessionId: 'start', workItemId: '12', notification };

it('opens the agent on its Terminal as one step, and Back shows the view before it', () => {
  const { result } = renderHook(() => useWorkspacePanes('account'));
  act(() => openAgentOpening(result.current, opening));
  expect(result.current.layout.panes[0].history).toEqual([
    { kind: 'welcome' },
    { kind: 'agent', id: 'start', section: 'terminal', notification },
  ]);
  act(() => result.current.history(-1));
  expect(result.current.route).toEqual({ kind: 'welcome' });
});

it('opens an Anton agent on its own page, where its asks are answered', () => {
  const { result } = renderHook(() => useWorkspacePanes('account'));
  act(() => openAgentOpening(result.current, { ...opening, notification: { ...notification, anton: true } }));
  expect(result.current.route).toEqual({ kind: 'agent', id: 'start', notification: { ...notification, anton: true } });
});

it('shows the agent where it already shows, on its Terminal, with no second copy', () => {
  const { result } = renderHook(() => useWorkspacePanes('account'));
  act(() => result.current.open({ kind: 'agent', id: 'start' }));
  act(() => result.current.split());
  act(() => openAgentOpening(result.current, opening));
  expect(result.current.layout.activePane).toBe(0);
  expect(result.current.route).toEqual({ kind: 'agent', id: 'start', section: 'terminal', notification });
  expect(result.current.layout.panes[1].history.some(route => route.kind === 'agent')).toBe(false);
});
