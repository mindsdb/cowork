// A Code task's live stream across a switch to Factory and back. Factory hides
// the Code workspace the way Cowork does, so the task's hook sees `active`
// turn false, then true. The stream closes while hidden and reopens on return,
// and the output the task wrote meanwhile shows.
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { CodingEvent, CodingSession } from '../../code/api';

const api = vi.hoisted(() => ({
  session: vi.fn(),
  events: vi.fn(),
  git: vi.fn(),
  diff: vi.fn(),
  cancel: vi.fn(),
  openStream: vi.fn(() => () => {}),
}));

vi.mock('../../code/api', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../code/api')>();
  return {
    ...original,
    codingApi: api,
    openCodingEventStream: api.openStream,
  };
});

import { useCodingSession } from '../../code/useCodingSession';

function session(id: string): CodingSession {
  return {
    schema_version: 1,
    id,
    title: id,
    engine_id: 'codex',
    engine_adapter_version: '1',
    model: 'fable',
    permission_mode: 'supervised',
    status: 'running',
    source_path: `/work/${id}`,
    workspace_path: `/work/${id}-task`,
    workspace_kind: 'git_worktree',
    source_dirty: false,
    event_count: 0,
    created_at: '2026-08-21T09:00:00Z',
    updated_at: '2026-08-21T09:05:00Z',
  };
}

function event(seq: number, text: string): CodingEvent {
  return {
    schema_version: 1,
    seq,
    timestamp: '',
    type: 'agent_message',
    title: '',
    text,
    phase: 'completed',
    data: {},
  };
}

describe('a Code stream across a switch to Factory', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.session.mockResolvedValue(session('a'));
    api.git.mockResolvedValue({
      is_git: true, detached: true, dirty: false, status_lines: [],
      worktree_path: '/work/a-task', source_path: '/work/a',
    });
    api.diff.mockResolvedValue({ files: [] });
  });

  it('shows the output written while Factory was on screen', async () => {
    const close = vi.fn();
    api.openStream.mockReturnValueOnce(close);
    api.events.mockResolvedValue({ items: [event(1, 'Before the switch')], next_seq: 1 });
    const view = renderHook(
      ({ active }: { active: boolean }) => useCodingSession('a', active),
      { initialProps: { active: true } },
    );
    await waitFor(() => expect(view.result.current.events.map((item) => item.text)).toEqual(['Before the switch']));

    view.rerender({ active: false });
    expect(close).toHaveBeenCalledOnce();

    // The task keeps running while Factory is on screen.
    api.events.mockResolvedValue({
      items: [event(1, 'Before the switch'), event(2, 'While Factory was on screen')],
      next_seq: 2,
    });
    await act(async () => { view.rerender({ active: true }); });

    await waitFor(() => expect(view.result.current.events.map((item) => item.text))
      .toEqual(['Before the switch', 'While Factory was on screen']));
    expect(api.openStream).toHaveBeenCalledTimes(2);
  });
});
