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
import { agent, ask, minutesAgo, NOW } from '../inbox/inboxFixtures';
import type { InboxAgent } from '../inbox/inboxModel';
import { AgentRow, CoordinatorRow, type AgentRowProps } from './AgentRow';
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

function rowOf(row: InboxAgent, props: Partial<AgentRowProps> = {}) {
  return <ListGroup aria-label="Agents">
    <AgentRow agent={row} work={agentWork(row, null, [])} step={null} attempts={[]} attemptsOpen={false} onToggleAttempts={vi.fn()} listId="agents" cost={undefined}
      showCost={false} ask={undefined} now={NOW} models={undefined} artifacts={[]} onEnd={vi.fn()} onDeleteRecords={vi.fn()} onOpenPage={vi.fn()}
      onOpenArtifact={vi.fn()} onOpenAgent={vi.fn()} {...props} />
  </ListGroup>;
}

const ANSWER = 'Answer whether Claude Code may work in mindsdb/anton';
const item = () => screen.getByRole('listitem');
const answerButton = (name: string | RegExp = ANSWER) => within(item()).getByRole('button', { name });
/* The row's own line: a path in code type is its child. */
const line = () => item().querySelector<HTMLElement>('.factory-agents__line')!;

async function openMenu(name = 'Build') {
  await userEvent.click(within(item()).getByRole('button', { name: `More for ${name}` }));
  return screen.findByRole('menu', { name: `More for ${name}` });
}
const pickTerminal = async (name?: string) => userEvent.click(within(await openMenu(name)).getByRole('menuitem', { name: 'Open Terminal' }));

beforeEach(() => { platform.id = 'darwin'; shell.readsTrust = true; });

describe("the Agents row of a Claude Code agent waiting to trust a folder", () => {
  it('names the folder on its line, with Answer as its button and Open Terminal in its menu', async () => {
    const onOpenAgent = vi.fn();
    render(rowOf(waiting(ANTON), { onOpenAgent }));
    expect(line()).toHaveTextContent(/^Needs you to trust mindsdb\/anton$/);
    expect(answerButton()).toHaveTextContent(/^Answer$/);
    expect(within(item()).queryByRole('button', { name: 'Open Terminal' })).toBeNull();
    await pickTerminal();
    expect(onOpenAgent).toHaveBeenCalledExactlyOnceWith('n1', true);
  });

  it('counts the folders after the first', () => {
    render(rowOf(waiting({ ...ANTON, name: 'mindsdb/cowork-server' }, 2)));
    expect(within(item()).getByText('Needs you to trust mindsdb/cowork-server and 2 more folders')).toBeVisible();
    expect(within(item()).getByRole('button', { name: 'Answer whether Claude Code may work in mindsdb/cowork-server' })).toBeVisible();
  });

  /* Answers no question reaches: a folder the Project's question can't
     answer, Windows, and a shell with no trust read, whose answers would
     reach no launch. */
  it.each([
    ["for a folder the Project's question can't answer", DOCS, 'darwin', true, '~/code/cowork/docs'],
    ['on Windows', ANTON, 'win32', true, 'mindsdb/anton'],
    ['in a shell that reads no Claude Code trust', ANTON, 'darwin', false, 'mindsdb/anton'],
  ])('opens the terminal from Answer %s', async (_case, folder, os, readsTrust, name) => {
    platform.id = os;
    shell.readsTrust = readsTrust;
    const onOpenAgent = vi.fn();
    render(rowOf(waiting(folder, 1), { onOpenAgent }));
    expect(line().textContent).toBe(`Needs you to trust ${name} and 1 more folder`);
    expect(within(item()).queryByRole('button', { name: /^Answer whether/ })).toBeNull();
    await userEvent.click(answerButton('Answer Build'));
    expect(onOpenAgent).toHaveBeenCalledExactlyOnceWith('n1', true);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('sets the path of a folder inside a repository in code type, and names the repository it sits inside', () => {
    render(rowOf(waiting({ ...DOCS, inside: '/Users/me/code/cowork', inside_name: 'mindsdb/cowork' })));
    expect(within(line()).getByText('~/code/cowork/docs').tagName).toBe('CODE');
    expect(line().textContent).toBe('Needs you to trust ~/code/cowork/docs, inside mindsdb/cowork');
    /* The hover holds a line cut short. */
    expect(line()).toHaveAttribute('title', 'Needs you to trust ~/code/cowork/docs, inside mindsdb/cowork');
    expect(answerButton('Answer Build')).toBeVisible();
  });

  /* The sidecar names only the first folder, so whether the question
     answers any of them rides on the row (answerable_any). */
  it('opens the question from Answer when it answers a later folder though not the first, and the terminal when it answers no folder', async () => {
    const onOpenAgent = vi.fn();
    const view = render(rowOf(waiting({ ...DOCS, inside: '/Users/me/code/cowork', inside_name: 'mindsdb/cowork' }, 1, {}, true), { onOpenAgent }));
    expect(line().textContent).toBe('Needs you to trust ~/code/cowork/docs, inside mindsdb/cowork, and 1 more folder');
    /* Its name says the agent, since the question it opens doesn't list the
       first folder. */
    await userEvent.click(answerButton('Answer whether Claude Code may work in the folders Build waits on'));
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Question for Build' })).getByRole('button', { name: 'Close question' }));
    expect(onOpenAgent).not.toHaveBeenCalled();
    /* A wait on declined or inside folders alone: only the terminal answers. */
    for (const folder of [DOCS, ANTON]) {
      view.rerender(rowOf(waiting(folder, 2, {}, false), { onOpenAgent }));
      await userEvent.click(answerButton('Answer Build'));
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(onOpenAgent).toHaveBeenLastCalledWith('n1', true);
    }
    expect(onOpenAgent).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['a row whose spawn named no folder', waiting(null)],
    ['a Codex row', waiting(ANTON, 0, { harness: 'codex_tab' })],
  ])('names no folder for %s, and Answer opens its terminal', async (_case, row) => {
    const onOpenAgent = vi.fn();
    render(rowOf(row, { onOpenAgent }));
    expect(line().textContent).toBe('Answer the trust prompt in its terminal');
    await userEvent.click(answerButton('Answer Build'));
    expect(onOpenAgent).toHaveBeenCalledExactlyOnceWith('n1', true);
  });

  it('keeps its line, its Answer and the focus when what Answer opens changes', () => {
    const view = render(rowOf(waiting(ANTON)));
    const shown = line();
    const answer = answerButton();
    act(() => answer.focus());
    view.rerender(rowOf(waiting(ANTON, 0, {}, false)));
    expect(answerButton('Answer Build')).toBe(answer);
    expect(line()).toBe(shown);
    expect(answer).toHaveFocus();
    view.rerender(rowOf(waiting(ANTON, 2)));
    expect(answerButton()).toBe(answer);
    expect(line()).toBe(shown);
    expect(answer).toHaveFocus();
  });

  it("opens the Project's question before the page of an ask the agent also has", async () => {
    const onOpenWorkItem = vi.fn();
    render(rowOf(waiting(ANTON), { ask: ask('ask-1', { session_id: 'n1', work_item_id: '00000001-0000-4000-8000-000000000001' }), onOpenWorkItem }));
    await userEvent.click(answerButton());
    expect(screen.getByRole('dialog', { name: 'Question for Build' })).toBeVisible();
    expect(onOpenWorkItem).not.toHaveBeenCalled();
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
  const onOpen = vi.fn();
  const onOpenAgent = vi.fn();
  beforeEach(() => { onOpen.mockClear(); onOpenAgent.mockClear(); });
  const coordinatorRow = (row: InboxAgent) => <ListGroup aria-label="The coordinator">
    <CoordinatorRow onEnd={vi.fn()} onDeleteRecords={vi.fn()} agent={row} now={NOW} models={undefined} onOpen={onOpen} onOpenAgent={onOpenAgent} />
  </ListGroup>;

  it("names the folder on its line, with Answer as its button, which opens the Project's question for the coordinator", async () => {
    render(coordinatorRow(coordinator(ANTON)));
    expect(line().textContent).toBe('Needs you to trust mindsdb/anton and 16 more folders');
    await userEvent.click(answerButton());
    const dialog = screen.getByRole('dialog', { name: 'Question for Coordinator' });
    expect([dialog.dataset.project, dialog.dataset.session]).toEqual(['p1', 'c1']);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close question' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect([onOpen.mock.calls, onOpenAgent.mock.calls]).toEqual([[], []]);
    await pickTerminal('Coordinator');
    expect(onOpenAgent).toHaveBeenCalledExactlyOnceWith('c1', true);
  });

  it('names a folder only its terminal answers by its path, or the trust prompt for a spawn that named no folder, and Answer opens its terminal', async () => {
    const view = render(coordinatorRow(coordinator({ ...DOCS, inside: '/Users/me/code/cowork', inside_name: 'mindsdb/cowork' })));
    expect(within(line()).getByText('~/code/cowork/docs').tagName).toBe('CODE');
    expect(line().textContent).toBe('Needs you to trust ~/code/cowork/docs, inside mindsdb/cowork, and 16 more folders');
    await userEvent.click(answerButton('Answer Coordinator'));
    view.rerender(coordinatorRow(coordinator(null)));
    expect(line().textContent).toBe('Answer the trust prompt in its terminal');
    await userEvent.click(answerButton('Answer Coordinator'));
    expect(onOpenAgent.mock.calls).toEqual([['c1', true], ['c1', true]]);
    expect(onOpen).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
