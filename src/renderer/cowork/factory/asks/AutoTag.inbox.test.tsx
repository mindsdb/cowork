/*
 * The Auto tag where the Inbox draws asks: a hand-off's row on the work
 * item's page takes the work item's mode from the Inbox's snapshot
 * (FactoryInboxMain), so a switch to Manual takes the tag away. The Inbox's
 * list shows the work item's own row, with no card for the hand-off and no
 * tag. The tag's own cases are in AutoTag.test.tsx. This file
 * mocks the API module, as the Inbox's own tests do, so it stands apart.
 */
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authFetch } from '../../api';
import { FactoryInboxMain, useFactoryInbox } from '../inbox/FactoryInbox';
import { ask, fourGroups, NOW, workItemUuid } from '../inbox/inboxFixtures';
import type { InboxSnapshot } from '../inbox/inboxModel';
import type { WorkItemMode } from '../../../../shared/factory-contract';

vi.mock('../../api', () => ({ authFetch: vi.fn(), submitAnswer: vi.fn(), fetchFactoryProjectConnections: vi.fn(() => new Promise(() => {})),
  BASE: 'http://localhost/api/v1' }));
vi.mock('../agent/AgentTerminal', () => ({ AgentTerminal: ({ sessionId }: { sessionId: string }) => <div data-testid="terminal">{sessionId}</div> }));

class Stream extends EventTarget {
  static instances: Stream[] = [];
  onopen?: () => void;
  onerror?: () => void;
  close = vi.fn();
  constructor(readonly url: string) { super(); Stream.instances.push(this); }
  frame(kind: string, seq: number) {
    this.dispatchEvent(new MessageEvent('factory-event', { data: JSON.stringify({ kind, seq, data: {}, project_id: 'p1' }) }));
  }
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
let state: InboxSnapshot;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  Stream.instances = [];
  vi.stubGlobal('EventSource', Stream);
  vi.mocked(authFetch).mockImplementation(async (url: RequestInfo | URL) => {
    const path = String(url);
    if (path.split('?')[0].endsWith('/factory/state')) return json(state);
    if (path.endsWith('/security/events')) return json({ events: [] });
    return json({ detail: 'not_found' }, 404);
  });
});
afterEach(() => { vi.restoreAllMocks(); vi.resetAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

function Inbox() {
  const inbox = useFactoryInbox({ enabled: true, storeKey: 'account-1', onOpen: () => {} });
  return <main><FactoryInboxMain inbox={inbox} storeKey="account-1" /></main>;
}

async function openStream() {
  await waitFor(() => expect(Stream.instances[0]).toBeDefined());
  await act(async () => { Stream.instances.forEach(stream => stream.onopen?.()); });
}

/* Work item "A asks" in the given mode, with Build's sign-off waiting on it.
   The sidecar gives a sign-off on your own Claude sign-in no answer for Auto. */
function signOffOn(mode: WorkItemMode): InboxSnapshot {
  const snapshot = fourGroups();
  return {
    ...snapshot,
    work_items: snapshot.work_items.map(item => item.id === workItemUuid(1) ? { ...item, mode } : item),
    open_asks: [ask('signoff', { kind: 'sign_off', session_id: 'a1', work_item_id: workItemUuid(1), opened_seq: 39,
      summary: 'Review the parser change.', handoff: { kind: 'sign_off', flow_agent: 'build', report_written: true } })],
  };
}

/* The list's group reads "Needs you" too, so the tag is found by its class. */
const tag = () => document.querySelector('.factory-ask__auto-tag');

describe('the Auto tag in the Inbox', () => {
  it("tags the hand-off's row on the work item's page from the work item's mode, drops the tag in Manual, and draws no card in the list", async () => {
    state = signOffOn('auto');
    render(<Inbox />);
    await openStream();
    const title = await screen.findByRole('button', { name: 'A asks' });
    expect(screen.queryByRole('article')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sign off' })).toBeNull();
    expect(tag()).toBeNull();
    await userEvent.click(title);
    /* The work item's page shows the sign-off as a row, which shows the tag. */
    await waitFor(() => expect(tag()).toHaveTextContent(/^Needs you$/));
    expect(tag()!.closest('.factory-ask-row')).not.toBeNull();
    /* The work item switches to Manual. */
    state = { ...signOffOn('manual'), as_of_seq: state.as_of_seq + 1 };
    await act(async () => { Stream.instances.forEach(stream => stream.frame('work_item.changed', state.as_of_seq)); });
    await waitFor(() => expect(tag()).toBeNull());
    expect(screen.getByRole('button', { name: 'Sign off' })).toBeVisible();
  });
});
