import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { platform, shell } = vi.hoisted(() => ({ platform: { id: 'darwin' }, shell: { readsTrust: true } }));

/* Cowork's desktop app, whose launcher reads Claude Code's trust, on the
   platform each test sets. An older shell has no trust read (`shell`). */
vi.mock('../../../platform/host', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../platform/host')>();
  return {
    ...actual, host: { ...actual.host, isElectron: true, homeDir: '/Users/me', getPlatform: () => platform.id },
    factoryLaunch: { ...actual.factoryLaunch, get readClaudeTrust() { return shell.readsTrust ? async () => null : undefined; } },
  };
});
/* The question itself is tested beside it (ClaudeTrustWait.test.tsx). */
vi.mock('../projects/ClaudeTrustWait', async (importOriginal) => ({
  ...await importOriginal<typeof import('../projects/ClaudeTrustWait')>(),
  ClaudeTrustWaitQuestion: ({ projectId, sessionId, agentName, onClose }: {
    projectId: string; sessionId: string; agentName: string; onClose: () => void;
  }) => <div role="dialog" aria-label={`Question for ${agentName}`} data-project={projectId} data-session={sessionId}>
    <button type="button" onClick={onClose}>Close question</button>
  </div>,
}));

import type { ClaudeTrustWaitFolder } from '../../../../shared/factory-contract';
import { ListGroup } from '../../components/collection';
import { agent, minutesAgo, NOW } from '../inbox/inboxFixtures';
import type { InboxAgent } from '../inbox/inboxModel';
import { AgentRow, CoordinatorRow } from './AgentRow';
import { agentWork } from '../inbox/stageState';

const ANTON: ClaudeTrustWaitFolder = {
  kind: 'repository', target: 'anton-1', name: 'mindsdb/anton', folder: '/Users/me/wt/anton', library: false, working: true, answerable: true,
};
const DOCS: ClaudeTrustWaitFolder = {
  kind: 'extra_folder', target: '/Users/me/code/cowork/docs', name: 'docs', folder: '/Users/me/code/cowork/docs', library: false, working: false,
  answerable: false,
};

/* A row at Claude Code's folder-trust prompt, first waiting on
   `trust_folder`. The sidecar says the Project's question answers some
   folder it waits on (`answerable_any`) whenever it answers the first. */
function waiting(
  trust_folder: ClaudeTrustWaitFolder | null, more_folders = 0, fields: Partial<InboxAgent> = {}, answerable_any = trust_folder?.answerable === true,
): InboxAgent {
  return agent('n1', '00000001-0000-4000-8000-000000000001', {
    group: 'needs_you', state: 'waiting_on_trust', line_code: 'waiting_on_trust', action_code: 'open_terminal', watch_level: 'agent_list',
    state_since: minutesAgo(3), ...fields,
    line_args: { exit_code: null, background_tasks: 0, recurring_crons: 0, reason: null, until: null, cause: null, trust_folder, more_folders, answerable_any },
  });
}

function rowOf(row: InboxAgent) {
  return <ListGroup aria-label="Agents">
    <AgentRow agent={row} work={agentWork(row, null, [])} step={null} attempts={[]} attemptsOpen={false} onToggleAttempts={vi.fn()} listId="agents" cost={undefined}
      showCost={false} asks={0} now={NOW} models={undefined} artifacts={[]} onEnd={vi.fn()} onDeleteRecords={vi.fn()} onOpenPage={vi.fn()}
      onOpenArtifact={vi.fn()} onOpenAgent={vi.fn()} />
  </ListGroup>;
}

const ANSWER = 'Answer whether Claude Code may work in mindsdb/anton';
const item = () => screen.getByRole('listitem');
/* The line's own words: a path in code type is its child. */
const lineWrapper = () => within(item()).getByText(/^Needs you to trust/).parentElement;

beforeEach(() => { platform.id = 'darwin'; shell.readsTrust = true; });

describe("the Agents row of a Claude Code agent waiting to trust a folder", () => {
  it('names the folder, with Answer beside it and Open Terminal in its place', () => {
    render(rowOf(waiting(ANTON)));
    const line = within(item()).getByText('Needs you to trust mindsdb/anton');
    expect(line.parentElement).toContainElement(within(item()).getByRole('button', { name: ANSWER }));
    expect(within(item()).getByRole('button', { name: ANSWER })).toHaveTextContent(/^Answer$/);
    expect(within(item()).getByRole('button', { name: 'Open Terminal' })).toBeVisible();
  });

  it('counts the folders after the first', () => {
    render(rowOf(waiting({ ...ANTON, name: 'mindsdb/cowork-server' }, 2)));
    expect(within(item()).getByText('Needs you to trust mindsdb/cowork-server and 2 more folders')).toBeVisible();
    expect(within(item()).getByRole('button', { name: 'Answer whether Claude Code may work in mindsdb/cowork-server' })).toBeVisible();
  });

  it("offers only Open Terminal for a folder the Project's question can't answer, and on Windows", () => {
    const view = render(rowOf(waiting(DOCS)));
    expect(within(item()).getByText('~/code/cowork/docs').parentElement).toHaveTextContent(/^Needs you to trust ~\/code\/cowork\/docs$/);
    expect(within(item()).queryByRole('button', { name: /^Answer/ })).toBeNull();
    expect(within(item()).getByRole('button', { name: 'Open Terminal' })).toBeVisible();
    platform.id = 'win32';
    view.rerender(rowOf(waiting(ANTON)));
    expect(within(item()).queryByRole('button', { name: /^Answer/ })).toBeNull();
  });

  it('offers only Open Terminal in a shell that reads no Claude Code trust, since its answers would reach no launch', () => {
    shell.readsTrust = false;
    render(rowOf(waiting(ANTON, 1)));
    expect(within(item()).getByText('Needs you to trust mindsdb/anton and 1 more folder')).toBeVisible();
    expect(within(item()).queryByRole('button', { name: /^Answer/ })).toBeNull();
    expect(within(item()).getByRole('button', { name: 'Open Terminal' })).toBeVisible();
  });

  it('sets the path of a folder inside a repository in code type, and names the repository it sits inside', () => {
    render(rowOf(waiting({ ...DOCS, inside: '/Users/me/code/cowork', inside_name: 'mindsdb/cowork' })));
    const path = within(item()).getByText('~/code/cowork/docs');
    expect(path.tagName).toBe('CODE');
    expect(path.parentElement).toHaveTextContent(/^Needs you to trust ~\/code\/cowork\/docs, inside mindsdb\/cowork$/);
    expect(within(item()).queryByRole('button', { name: /^Answer/ })).toBeNull();
    expect(within(item()).getByRole('button', { name: 'Open Terminal' })).toBeVisible();
  });

  /* The sidecar names only the first folder, so whether the question
     answers any of them rides on the row (answerable_any). */
  it("offers Answer when the question answers a later folder though not the first, and none when it answers no folder", () => {
    const view = render(rowOf(waiting({ ...DOCS, inside: '/Users/me/code/cowork', inside_name: 'mindsdb/cowork' }, 1, {}, true)));
    expect(within(item()).getByText('~/code/cowork/docs').parentElement)
      .toHaveTextContent(/^Needs you to trust ~\/code\/cowork\/docs, inside mindsdb\/cowork, and 1 more folder$/);
    /* Its name says the agent, since the question it opens doesn't list the
       first folder. */
    expect(within(item()).getByRole('button', { name: 'Answer whether Claude Code may work in the folders Build waits on' })).toBeVisible();
    /* A wait on declined or inside folders alone: only the terminal answers. */
    view.rerender(rowOf(waiting(DOCS, 2, {}, false)));
    expect(within(item()).queryByRole('button', { name: /^Answer/ })).toBeNull();
    view.rerender(rowOf(waiting(ANTON, 0, {}, false)));
    expect(within(item()).queryByRole('button', { name: /^Answer/ })).toBeNull();
    expect(within(item()).getByRole('button', { name: 'Open Terminal' })).toBeVisible();
  });

  it("keeps today's line, with no Answer, for a row whose spawn named no folder and for a Codex row", () => {
    const view = render(rowOf(waiting(null)));
    expect(within(item()).getByText('Answer the trust prompt in its terminal')).toBeVisible();
    expect(within(item()).queryByRole('button', { name: /^Answer/ })).toBeNull();
    view.rerender(rowOf(waiting(ANTON, 0, { harness: 'codex_tab' })));
    expect(within(item()).getByText('Answer the trust prompt in its terminal')).toBeVisible();
    expect(within(item()).queryByRole('button', { name: /^Answer/ })).toBeNull();
  });

  it('keeps the line and its wrapper, and the focus, when Answer comes and goes', () => {
    const view = render(rowOf(waiting(ANTON)));
    const wrapper = lineWrapper();
    const terminal = within(item()).getByRole('button', { name: 'Open Terminal' });
    act(() => terminal.focus());
    view.rerender(rowOf(waiting(ANTON, 0, {}, false)));
    expect(within(item()).queryByRole('button', { name: /^Answer/ })).toBeNull();
    expect(lineWrapper()).toBe(wrapper);
    expect(terminal).toHaveFocus();
    view.rerender(rowOf(waiting(ANTON)));
    const answer = within(item()).getByRole('button', { name: ANSWER });
    expect(lineWrapper()).toBe(wrapper);
    expect(terminal).toHaveFocus();
    act(() => answer.focus());
    view.rerender(rowOf(waiting(ANTON, 2)));
    expect(within(item()).getByRole('button', { name: ANSWER })).toBe(answer);
    expect(answer).toHaveFocus();
  });

  it("opens the Project's question for the agent, which stays open after the agent stops waiting", async () => {
    const user = userEvent.setup();
    const view = render(rowOf(waiting(ANTON)));
    await user.click(within(item()).getByRole('button', { name: ANSWER }));
    const dialog = screen.getByRole('dialog', { name: 'Question for Build' });
    expect([dialog.dataset.project, dialog.dataset.session]).toEqual(['p1', 'n1']);
    view.rerender(rowOf(waiting(ANTON, 0, { group: 'working', state: 'working', line_code: 'working', action_code: null })));
    expect(screen.getByRole('dialog', { name: 'Question for Build' })).toBe(dialog);
    await user.click(within(dialog).getByRole('button', { name: 'Close question' }));
    expect(screen.queryByRole('dialog', { name: 'Question for Build' })).toBeNull();
  });
});

describe("the coordinator's row while it waits to trust a folder", () => {
  const coordinator = (trust_folder: ClaudeTrustWaitFolder | null, answerable_any = trust_folder?.answerable === true) => waiting(
    trust_folder, 16, { session_id: 'c1', work_item_id: null, name: 'coordinator', flow_agent: 'coordinator' }, answerable_any,
  );
  const coordinatorRow = (row: InboxAgent) => <ListGroup aria-label="The coordinator">
    <CoordinatorRow agent={row} now={NOW} models={undefined} onOpen={vi.fn()} onOpenAgent={vi.fn()} />
  </ListGroup>;

  it("names the folder, with Answer beside it, which opens the Project's question for the coordinator", async () => {
    const user = userEvent.setup();
    render(coordinatorRow(coordinator(ANTON)));
    const line = within(item()).getByText('Needs you to trust mindsdb/anton and 16 more folders');
    const answer = within(item()).getByRole('button', { name: ANSWER });
    expect(line.parentElement).toContainElement(answer);
    expect(within(item()).getByRole('button', { name: 'Open Terminal' })).toBeVisible();
    await user.click(answer);
    const dialog = screen.getByRole('dialog', { name: 'Question for Coordinator' });
    expect([dialog.dataset.project, dialog.dataset.session]).toEqual(['p1', 'c1']);
    await user.click(within(dialog).getByRole('button', { name: 'Close question' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it("names a folder only its terminal answers by its path, with no Answer, and keeps no line for a spawn that named no folder", () => {
    const view = render(coordinatorRow(coordinator({ ...DOCS, inside: '/Users/me/code/cowork', inside_name: 'mindsdb/cowork' })));
    const path = within(item()).getByText('~/code/cowork/docs');
    expect(path.tagName).toBe('CODE');
    expect(path.parentElement).toHaveTextContent(/^Needs you to trust ~\/code\/cowork\/docs, inside mindsdb\/cowork, and 16 more folders$/);
    expect(within(item()).queryByRole('button', { name: /^Answer/ })).toBeNull();
    view.rerender(coordinatorRow(coordinator(null)));
    expect(within(item()).queryByText(/^Needs you to trust|trust prompt/)).toBeNull();
    expect(within(item()).getByRole('button', { name: 'Open Terminal' })).toBeVisible();
  });
});
