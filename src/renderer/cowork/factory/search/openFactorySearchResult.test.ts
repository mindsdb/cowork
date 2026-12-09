import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { FactoryAgentHit, FactoryMessageHit, FactoryPageHit, FactoryWorkItemHit } from '../../../../shared/factory-contract';
import { useWorkspaceTabs } from '../workspace/useWorkspaceTabs';
import { openFactorySearchResult } from './openFactorySearchResult';

const item: FactoryWorkItemHit = {
  type: 'work_item', id: 'wi_09ab', number: 12, title: 'Fix the login flake', item_type: 'work_item',
  state: 'done', work_kind: 'small_fix', flow_step: null, agent_step: null, needs_you: false, running: false,
  created_at: '2026-12-01T12:00:00Z', updated_at: '2026-12-02T12:00:00Z', snoozed_until: null,
};
const agent: FactoryAgentHit = {
  type: 'agent', id: 'session-34', title: 'start-12', work_item_title: item.title,
  harness: 'codex_engine', model: null, effort: null, state: 'idle', group: 'idle',
};
const page: FactoryPageHit = { type: 'page', id: 'p8', title: 'Findings', kind: 'finding', writer: 'build', work_item_title: item.title };
const message: FactoryMessageHit = {
  type: 'message', id: 'msg-36', title: 'Login flake', sender_id: agent.id, sender_name: agent.title,
  recipient_name: 'User', created_at: item.created_at, work_item_title: item.title,
};

describe('opening Factory search results in the workspace', () => {
  it('returns a Done item to its root across a split and keeps its child in Forward history', () => {
    const { result } = renderHook(() => useWorkspaceTabs('account'));
    act(() => {
      openFactorySearchResult(item, result.current.open);
      result.current.open({ kind: 'agent', id: agent.id }, { inPlace: true });
      result.current.open({ kind: 'page', id: page.id }, { otherPane: true });
    });
    act(() => openFactorySearchResult(item, result.current.open));
    expect(result.current.route).toEqual({ kind: 'workItem', id: item.id });
    expect(result.current.layout.activePane).toBe(0);
    expect(result.current.layout.panes.map(pane => pane.tabs.map(tab => tab.key))).toEqual([
      ['welcome', 'workItem:' + item.id], ['page:' + page.id],
    ]);
    act(() => result.current.history(1));
    expect(result.current.route).toEqual({ kind: 'agent', id: agent.id });
    act(() => openFactorySearchResult(page, result.current.open));
    expect(result.current.layout.activePane).toBe(1);
    expect(result.current.route).toEqual({ kind: 'page', id: page.id });
  });

  it('uses the original ID for a combined item and opens a to-do in its own page', () => {
    const { result } = renderHook(() => useWorkspaceTabs('account'));
    act(() => openFactorySearchResult({ ...item, state: 'combined' }, result.current.open));
    expect(result.current.route).toEqual({ kind: 'workItem', id: item.id });
    act(() => openFactorySearchResult({ ...item, id: 'todo-2', state: 'draft', item_type: 'todo' }, result.current.open));
    expect(result.current.route).toEqual({ kind: 'workItem', id: 'todo-2' });
  });

  it.each(['codex_engine', 'anton'] as const)('reopens the closed %s agent tab, including for a stopped agent', harness => {
    const { result } = renderHook(() => useWorkspaceTabs('account'));
    const stopped: FactoryAgentHit = { ...agent, harness, state: 'stopped', group: 'stopped' };
    act(() => openFactorySearchResult(stopped, result.current.open));
    act(() => result.current.close());
    expect(result.current.route?.kind).toBe('welcome');
    act(() => openFactorySearchResult(stopped, result.current.open));
    expect(result.current.route).toEqual({ kind: 'agent', id: stopped.id });
  });

  it('reveals an ended agent in Agents and opens a message from that agent in its sender tab', () => {
    const { result } = renderHook(() => useWorkspaceTabs('account'));
    act(() => openFactorySearchResult({ ...agent, state: 'done', group: 'ended' }, result.current.open));
    expect(result.current.route).toEqual({ kind: 'agents', revealAgent: { id: agent.id } });
    act(() => openFactorySearchResult(message, result.current.open));
    expect(result.current.route).toEqual({ kind: 'agent', id: agent.id });
    act(() => result.current.open({ kind: 'agents' }));
    expect(result.current.route).toEqual({ kind: 'agents' });
  });
});
