import { createHash } from 'node:crypto';
import { render, screen } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CodingEvent, CodingSession } from '../../code/api';

// A spy that leaves a marker, so the test sees both the call and its output.
const mocks = vi.hoisted(() => ({
  messageMermaid: vi.fn(({ source }: { source: string }) => <div data-testid="message-mermaid">{source}</div>),
}));

vi.mock('../../components/markdown/MessageMermaid', () => ({ MessageMermaid: mocks.messageMermaid }));
// A resolved bundle, so a fence sent to the reader's frame by mistake would show one.
vi.mock('../library/mermaid/bundle', () => ({ loadMermaidBundle: vi.fn() }));

import { EventTimeline } from '../../code/EventTimeline';
import { indexLatestEvents } from '../../code/useCodingSession';
import { MarkdownContent } from '../../components/markdown/MarkdownContent';
import { loadMermaidBundle } from '../library/mermaid/bundle';

const scriptText = 'void 0;';
const scriptSha256 = createHash('sha256').update(scriptText).digest('base64');

const MERMAID = 'flowchart TD\n  A[Scope] --> B[Build]';
const REPLY = ['Here is the flow.', '', '```mermaid', MERMAID, '```'].join('\n');

function session(status: CodingSession['status']): CodingSession {
  return {
    schema_version: 1,
    id: 'task-1',
    title: 'Draw the release flow',
    engine_id: 'codex',
    engine_adapter_version: '1',
    model: 'fable',
    permission_mode: 'supervised',
    status,
    source_path: '/work/shop',
    workspace_path: '/work/shop-cowork',
    workspace_kind: 'git_worktree',
    source_dirty: false,
    event_count: 0,
    created_at: '2026-08-21T09:00:00Z',
    updated_at: '2026-08-21T09:05:00Z',
  };
}

function event(seq: number, type: CodingEvent['type'], text: string): CodingEvent {
  return {
    schema_version: 1,
    seq,
    timestamp: `2026-08-21T09:00:0${seq}Z`,
    type,
    title: '',
    text,
    phase: 'completed',
    data: {},
  };
}

beforeAll(() => {
  // The timeline's scroller calls this, and happy-dom doesn't provide it.
  HTMLElement.prototype.scrollTo = vi.fn();
});

beforeEach(() => {
  vi.mocked(loadMermaidBundle).mockReset().mockResolvedValue({ scriptText, scriptSha256 });
  mocks.messageMermaid.mockClear();
});

function expectChatDiagram() {
  expect(mocks.messageMermaid).toHaveBeenCalled();
  expect(mocks.messageMermaid.mock.calls.at(-1)?.[0]).toEqual({ source: MERMAID });
  expect(screen.getByTestId('message-mermaid').textContent).toBe(MERMAID);
  expect(document.querySelector('iframe')).toBeNull();
  expect(screen.queryByTitle('Diagram')).toBeNull();
  expect(loadMermaidBundle).not.toHaveBeenCalled();
}

// The reader's sandboxed frame is for the Library and skills; chat keeps its own diagram path.
describe('Mermaid in chat replies', () => {
  it('draws an assistant reply\'s mermaid fence with MessageMermaid', () => {
    render(<MarkdownContent text={REPLY} id="reply-1" isAssistant complete />);
    expectChatDiagram();
  });

  it('draws a Code mode answer\'s mermaid fence with MessageMermaid', () => {
    const events = [event(1, 'user_message', 'Draw the release flow'), event(2, 'agent_message', REPLY)];
    render(<EventTimeline events={events} latestEvents={indexLatestEvents(events)} session={session('completed')} />);
    expectChatDiagram();
  });
});
