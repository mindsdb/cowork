import { act, render, waitFor } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FactoryNotificationTarget } from '../../../../shared/factory-notifications';
import { authFetch } from '../../api';
import { onOpenFactoryAgentPage } from '../agent/agentPage';
import { agent, ask, fourGroups, workItemUuid } from './inboxFixtures';
import type { InboxSnapshot } from './inboxModel';
import { useFactoryInbox, type FactoryInbox } from './useFactoryInbox';

vi.mock('../../api', () => ({ authFetch: vi.fn(), BASE: 'http://localhost/api/v1' }));

class Stream extends EventTarget {
  onopen?: () => void;
  onerror?: () => void;
  close = vi.fn();
}

/* As cowork-server's anton_stream adapter opens a question on an Anton
   agent's chat, whose conversation is the agent's session. */
const antonRow = agent('conv-1', workItemUuid(9), { harness: 'anton', name: 'Anton' });
const antonQuestion = ask('anton-1', {
  kind: 'question', source: 'anton_stream', harness: 'anton', session_id: 'conv-1', work_item_id: workItemUuid(9),
  conversation_id: 'conv-1', question_id: 'ask:1', summary: 'Which database?', expiry_effect: 'model_told',
  questions: [{ text: 'Which database?', multi_select: false, is_other: true, options: [] }],
});
const claudeRow = agent('claude-1', workItemUuid(9));
const claudeQuestion = ask('claude-ask', { kind: 'question', source: 'mcp', harness: 'claude_code', session_id: 'claude-1', work_item_id: workItemUuid(9),
  expiry_effect: 'no_answer', summary: 'Ship it?', questions: [{ text: 'Ship it?', multi_select: false, is_other: true, options: [] }] });

let current: InboxSnapshot;
let inbox: FactoryInbox | undefined;
const onOpen = vi.fn();
const opened = vi.fn();
let stopListening = () => {};

beforeEach(() => {
  const base = fourGroups();
  current = { ...base, sessions: [...base.sessions, antonRow, claudeRow], open_asks: [...base.open_asks, antonQuestion, claudeQuestion] };
  inbox = undefined;
  vi.stubGlobal('EventSource', Stream);
  vi.mocked(authFetch).mockImplementation(async () => new Response(JSON.stringify(current), { status: 200 }));
  stopListening = onOpenFactoryAgentPage(opened);
});
afterEach(() => { stopListening(); vi.resetAllMocks(); vi.unstubAllGlobals(); });

function Probe() {
  const next = useFactoryInbox({ enabled: true, storeKey: 'account-1', onOpen });
  useEffect(() => { inbox = next; });
  return null;
}

async function mount() {
  render(<Probe />);
  await waitFor(() => expect(inbox?.load.snapshot?.sessions.some(row => row.session_id === 'conv-1')).toBe(true));
}

const click = (target: FactoryNotificationTarget) => act(() => { inbox!.showNotification(target); });

/* Desktop main marks an Anton agent's ask (ask-notifier.ts), and the window
   hands the agent to its workspace (useFactoryWindow), which opens it where
   its Chat shows the ask. The Inbox's own view stays as it was. */
it("hands an Anton agent's ask to the workspace with its work item, never its work item's page", async () => {
  await mount();
  const target: FactoryNotificationTarget = {
    kind: 'agent', workItemId: workItemUuid(9), sessionId: 'conv-1', askId: 'anton-1', storeEpoch: current.epoch, anton: true,
  };
  click(target);
  expect(onOpen).toHaveBeenCalledExactlyOnceWith({ kind: 'agent', sessionId: 'conv-1', workItemId: workItemUuid(9), notification: target });
  expect(inbox!.view).toEqual({ kind: 'list', tab: 'open' });
  expect(opened).not.toHaveBeenCalled();
});

it("hands an Anton agent's ask on no work item to the workspace, rather than the coordinator's view", async () => {
  await mount();
  const target: FactoryNotificationTarget = {
    kind: 'coordinator', projectId: 'p1', sessionId: 'conv-1', askId: 'anton-1', storeEpoch: current.epoch, anton: true,
  };
  click(target);
  expect(onOpen).toHaveBeenCalledExactlyOnceWith({ kind: 'agent', sessionId: 'conv-1', workItemId: null, notification: target });
  expect(inbox!.view).toEqual({ kind: 'list', tab: 'open' });
});

it.each([
  ["another agent's ask", { kind: 'agent', workItemId: workItemUuid(9), sessionId: 'claude-1', askId: 'claude-ask' }],
  /* The window doesn't read the snapshot to tell an Anton ask: a target
     desktop main didn't mark opens the work item's page. */
  ['an unmarked ask on an Anton row', { kind: 'agent', workItemId: workItemUuid(9), sessionId: 'conv-1', askId: 'anton-1' }],
] as const)('opens %s on its work item’s page, as before', async (_, fields) => {
  await mount();
  const target: FactoryNotificationTarget = { ...fields, storeEpoch: current.epoch };
  click(target);
  expect(onOpen).toHaveBeenCalledExactlyOnceWith({ kind: 'item', id: workItemUuid(9), notification: target });
  expect(opened).not.toHaveBeenCalled();
});

/* An activity notifier's failure on an Anton coordinator names its session
   and no ask (activity-notifier.ts), which the coordinator's view shows. */
it("opens the coordinator's view for a failure on an Anton coordinator, which names no ask", async () => {
  current = { ...current, sessions: [...current.sessions.filter(row => row.session_id !== 'conv-1'), { ...antonRow, work_item_id: null }],
    open_asks: current.open_asks.filter(row => row.ask_id !== 'anton-1') };
  await mount();
  const target: FactoryNotificationTarget = { kind: 'coordinator', projectId: 'p1', sessionId: 'conv-1' };
  click(target);
  expect(onOpen).toHaveBeenCalledExactlyOnceWith({ kind: 'coordinator', notification: target });
  expect(opened).not.toHaveBeenCalled();
});

it("opens the Inbox's list for an Anton ask from a store that has since restarted", async () => {
  await mount();
  click({ kind: 'agent', workItemId: workItemUuid(9), sessionId: 'conv-1', askId: 'anton-1', storeEpoch: current.epoch + 1, anton: true });
  expect(onOpen).toHaveBeenCalledExactlyOnceWith({ kind: 'list', tab: 'open' });
  expect(opened).not.toHaveBeenCalled();
});

describe('a notification clicked before the first snapshot', () => {
  /* Desktop main hands the window a click while the sidecar or the window still
     starts (useNotificationClicks), so the click can come before the Inbox's
     first read answers. */
  let answerRead: () => void = () => {};
  beforeEach(() => {
    const read = new Promise<void>(resolve => { answerRead = resolve; });
    vi.mocked(authFetch).mockImplementation(async () => {
      await read;
      return new Response(JSON.stringify(current), { status: 200 });
    });
  });

  async function mountUnread() {
    render(<Probe />);
    await waitFor(() => expect(inbox).toBeDefined());
    expect(inbox!.load.snapshot).toBeNull();
  }

  async function firstSnapshot() {
    await act(async () => { answerRead(); });
    await waitFor(() => expect(inbox?.load.snapshot?.sessions.some(row => row.session_id === 'conv-1')).toBe(true));
  }

  it("hands an Anton agent's ask to the workspace at once, and the snapshot opens nothing more", async () => {
    await mountUnread();
    const target: FactoryNotificationTarget = {
      kind: 'agent', workItemId: workItemUuid(9), sessionId: 'conv-1', askId: 'anton-1', storeEpoch: current.epoch, anton: true,
    };
    click(target);
    expect(onOpen).toHaveBeenCalledExactlyOnceWith({ kind: 'agent', sessionId: 'conv-1', workItemId: workItemUuid(9), notification: target });
    await firstSnapshot();
    expect(onOpen).toHaveBeenCalledOnce();
    expect(opened).not.toHaveBeenCalled();
  });

  it("keeps another agent's ask on its work item's page", async () => {
    await mountUnread();
    const target: FactoryNotificationTarget = { kind: 'agent', workItemId: workItemUuid(9), sessionId: 'claude-1', askId: 'claude-ask', storeEpoch: current.epoch };
    click(target);
    await firstSnapshot();
    expect(onOpen).toHaveBeenCalledExactlyOnceWith({ kind: 'item', id: workItemUuid(9), notification: target });
    expect(opened).not.toHaveBeenCalled();
  });
});
