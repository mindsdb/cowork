import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { useState } from 'react';
import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/* The Project's repositories, which the row names and offers. */
const fetchProject = vi.hoisted(() => vi.fn());
vi.mock('../../code/api', () => ({
  codingApi: { project: fetchProject }, projectResources: (project: { resources: unknown[] }) => project.resources,
}));
const openSettings = vi.hoisted(() => vi.fn());
vi.mock('../projectSettings/FactoryProjectSettings', () => ({ useOpenFactoryProjectSettings: () => openSettings }));
vi.mock('../workItems', async actual => ({ ...await actual<typeof import('../workItems')>(), patchWorkItem: vi.fn() }));
const branchRunServed = vi.hoisted(() => vi.fn(() => true));
vi.mock('../start/branchRun', async actual => ({ ...await actual<typeof import('../start/branchRun')>(), useBranchRunServed: branchRunServed }));

import type { RepositoryResource } from '../../code/api';
import Modal from '../../components/ui/Modal';
import { blurButtonsAfterMouseClick } from '../../lib/clickFocus';
import type { FactoryAsk } from '../asks/types';
import { patchWorkItem, type WorkItemRepository } from '../workItems';
import { ask } from './inboxFixtures';
import { StartCardRepositories, useStartCardRepositories } from './StartCardRepositories';
import { forgetProjectRepositoriesForTests } from './useProjectRepositories';

const WORK_ITEM = '3f9a1c2e-7b4d-4e21-9a0c-5d6e7f8a9b0c';
const resource = (id: string, name: string, fields: Partial<RepositoryResource> = {}): RepositoryResource => ({
  kind: 'repository', id, name, repository: `mindsdb/${name}`, local_path: `/work/${name}`, commands: [], checkout_strategy: 'worktree', ...fields,
});
/* Seventeen repositories with a remote, as on the boards, and two a work item can't take. */
const NAMES = ['cowork-server', 'cowork', 'mindshub_frontend', 'mindsdb', 'factory-skills', 'factory-sample', 'anton',
  'r08', 'r09', 'r10', 'r11', 'r12', 'r13', 'r14', 'r15', 'r16', 'r17'];
const PROJECT = [
  ...NAMES.map((name, index) => resource(`res-${index + 1}`, name)),
  resource('res-local', 'scratch', { repository: null }),
  resource('res-path', 'checkout', { repository: 'work/checkout', source_url: '/Users/me/checkout' }),
];
const held = (repo: string, resourceId: string, baseBranch = 'main'): WorkItemRepository => ({
  resource_id: resourceId, repo, base_branch: baseBranch, branch_created_at: null, tier_key: null,
});
const PICKED = [held('mindsdb/cowork-server', 'res-1', 'staging'), held('mindsdb/cowork', 'res-2')];
const START: FactoryAsk = ask('start-1', { kind: 'next_agent', work_item_id: WORK_ITEM, opened_seq: 12, handoff: null });

/* `saved`: the ask opened again on `repositories`, as a save makes it. */
function Row({ repositories, suggested = [], fixed, needsBranch, saved = false }: {
  repositories: WorkItemRepository[]; suggested?: readonly string[]; fixed?: boolean; needsBranch?: boolean; saved?: boolean;
}) {
  const [asked] = useState(() => new Map<string, FactoryAsk>());
  const key = JSON.stringify(repositories);
  if (saved && !asked.has(key)) asked.set(key, { ...START, opened_seq: 13 + asked.size, launch_failure_reason: 'repositories_changed',
    proposal: { flow_agent: 'start_work', model: null, effort: null, ultracode: false, harness: 'claude_code', launch_mode: 'own_login', start_line: '',
      proposed_by_session_id: null, proposed_by_name: null, repositories } });
  const edits = useStartCardRepositories({ item: { id: WORK_ITEM, project_id: 'p1', repositories }, ask: saved ? asked.get(key)! : START, agent: 'Plan', fixed, needsBranch });
  return <StartCardRepositories projectId="p1" edits={edits} suggested={suggested} disabled={false} />;
}

const row = () => screen.getByRole('group', { name: 'Repositories' });
const chips = () => within(screen.getByRole('list', { name: 'Repositories for this work item' })).getAllByRole('listitem').map(chip => chip.textContent);
const countLine = () => row().querySelector('.factory-wi-repos__count');
const list = () => screen.getByRole('dialog', { name: 'The project’s other repositories' });
const options = () => within(list()).getAllByRole('checkbox').map(option => option.textContent);
async function openList() {
  await waitFor(() => expect(within(row()).getByRole('button', { name: 'Add' })).toBeEnabled());
  await userEvent.click(within(row()).getByRole('button', { name: 'Add' }));
  return screen.findByRole('dialog', { name: 'The project’s other repositories' });
}

beforeEach(() => {
  forgetProjectRepositoriesForTests();
  fetchProject.mockReset().mockResolvedValue({ resources: PROJECT });
  vi.mocked(patchWorkItem).mockReset().mockResolvedValue({} as never);
  branchRunServed.mockReturnValue(true);
  openSettings.mockReset();
});

describe('the Start card’s Repositories row', () => {
  it('shows a chip per repository the project still holds, in the work item’s order, by its short name, with a Remove button', async () => {
    render(<Row repositories={[...PICKED, held('mindsdb/gone', 'res-gone')]} />);
    await waitFor(() => expect(countLine()).not.toBeNull());
    expect(chips()).toEqual(['cowork-server', 'cowork']);
    expect(within(row()).getByRole('button', { name: 'Remove cowork-server' })).toBeVisible();
    /* The whole name shows on hover, past the chip's 180px. */
    expect(within(row()).getByText('cowork-server')).toHaveAttribute('title', 'cowork-server');
  });

  it('counts the Project’s repositories with a remote, and tags the ones the coordinator picked', async () => {
    render(<Row repositories={PICKED} suggested={['res-1']} />);
    await waitFor(() => expect(countLine()).toHaveTextContent(/^2 of 17$/));
    expect(chips()).toEqual(['cowork-serverSuggested', 'cowork']);
  });

  it('shows fixed repositories with no Remove, no Add and no count', async () => {
    render(<Row repositories={PICKED} fixed />);
    await waitFor(() => expect(fetchProject).toHaveBeenCalled());
    expect(chips()).toEqual(['cowork-server', 'cowork']);
    expect(within(row()).queryAllByRole('button')).toHaveLength(0);
    expect(countLine()).toBeNull();
  });

  it('sends the work item’s repositories without the one Remove drops, each with its base branch', async () => {
    render(<Row repositories={PICKED} />);
    await userEvent.click(within(row()).getByRole('button', { name: 'Remove cowork-server' }));
    await waitFor(() => expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith(WORK_ITEM, { repositories: [{ resource_id: 'res-2', base_branch: 'main' }] }));
    expect(chips()).toEqual(['cowork']);
  });

  it('moves the focus to the next chip’s Remove, else the one before it, else + Add', async () => {
    render(<Row repositories={[...PICKED, held('mindsdb/anton', 'res-7')]} />);
    await waitFor(() => expect(within(row()).getByRole('button', { name: 'Add' })).toBeEnabled());
    const remove = (name: string) => within(row()).getByRole('button', { name: 'Remove ' + name });
    remove('cowork').focus();
    await userEvent.keyboard('{Enter}');
    expect(remove('anton')).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(remove('cowork-server')).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(within(row()).getByRole('button', { name: 'Add' })).toHaveFocus();
  });

  it('lists the Project’s other repositories with a remote in name order, five and then the rest on request', async () => {
    render(<Row repositories={PICKED} />);
    await openList();
    expect(within(row()).getByRole('button', { name: 'Add' })).toHaveAttribute('aria-expanded', 'true');
    expect(within(row()).getByRole('button', { name: 'Add' })).toHaveClass('btn', 'subtle', 'sm', 'btn-toggle');
    expect(options()).toEqual(['anton', 'factory-sample', 'factory-skills', 'mindsdb', 'mindshub_frontend']);
    await userEvent.click(within(list()).getByRole('button', { name: '+ 10 more repositories' }));
    expect(options()).toHaveLength(15);
    expect(options()).not.toContain('cowork');
    expect(options()).not.toContain('scratch');
    expect(options()).not.toContain('checkout');
  });

  it('filters the list by name as the user types, past the first five', async () => {
    render(<Row repositories={PICKED} />);
    await openList();
    await userEvent.type(within(list()).getByRole('textbox', { name: 'Search repositories…' }), 'R1');
    expect(options()).toEqual(['r10', 'r11', 'r12', 'r13', 'r14', 'r15', 'r16', 'r17']);
    expect(within(list()).queryByRole('button', { name: /more repositor/ })).toBeNull();
    await userEvent.type(within(list()).getByRole('textbox', { name: 'Search repositories…' }), 'zzz');
    expect(within(list()).getByText('No matches')).toBeInTheDocument();
  });

  /* Each save opens the ask again, and Auto can start its agent at each. */
  it('adds a chip at once on a check, removes it on an uncheck, and saves the picks together as the list closes', async () => {
    render(<Row repositories={PICKED} />);
    await openList();
    for (const name of ['mindshub_frontend', 'mindsdb', 'anton']) await userEvent.click(within(list()).getByRole('checkbox', { name }));
    expect(chips()).toEqual(['cowork-server', 'cowork', 'mindshub_frontend', 'mindsdb', 'anton']);
    expect(within(list()).getByRole('checkbox', { name: 'mindsdb' })).toHaveAttribute('aria-checked', 'true');
    await userEvent.click(within(list()).getByRole('checkbox', { name: 'mindsdb' }));
    expect(chips()).toEqual(['cowork-server', 'cowork', 'mindshub_frontend', 'anton']);
    expect(patchWorkItem).not.toHaveBeenCalled();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith(WORK_ITEM, { repositories: [
      { resource_id: 'res-1', base_branch: 'staging' }, { resource_id: 'res-2', base_branch: 'main' },
      { resource_id: 'res-3', base_branch: null }, { resource_id: 'res-7', base_branch: null },
    ] }));
  });

  it('saves nothing for a check the user takes back, and saves the picks of a card that leaves with its list open', async () => {
    const view = render(<Row repositories={PICKED} />);
    await openList();
    await userEvent.click(within(list()).getByRole('checkbox', { name: 'anton' }));
    await userEvent.click(within(list()).getByRole('checkbox', { name: 'anton' }));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(patchWorkItem).not.toHaveBeenCalled();
    await openList();
    await userEvent.click(within(list()).getByRole('checkbox', { name: 'anton' }));
    view.unmount();
    await waitFor(() => expect(patchWorkItem).toHaveBeenCalledOnce());
  });

  /* Another copy of the card, or another window, saved after this one. */
  it('follows the work item again once its own change landed', async () => {
    const view = render(<Row repositories={PICKED} />);
    await waitFor(() => expect(countLine()).not.toBeNull());
    await userEvent.click(within(row()).getByRole('button', { name: 'Remove cowork' }));
    expect(chips()).toEqual(['cowork-server']);
    view.rerender(<Row repositories={PICKED} />);
    expect(chips()).toEqual(['cowork-server']);
    view.rerender(<Row repositories={[PICKED[0]]} saved />);
    expect(chips()).toEqual(['cowork-server']);
    view.rerender(<Row repositories={[...PICKED, held('mindsdb/anton', 'res-7')]} saved />);
    expect(chips()).toEqual(['cowork-server', 'cowork', 'anton']);
  });

  it('follows the work item back to the repositories it had before the change', async () => {
    const view = render(<Row repositories={PICKED} />);
    await waitFor(() => expect(countLine()).not.toBeNull());
    await userEvent.click(within(row()).getByRole('button', { name: 'Remove cowork' }));
    view.rerender(<Row repositories={[PICKED[0]]} saved />);
    await waitFor(() => expect(chips()).toEqual(['cowork-server']));
    view.rerender(<Row repositories={PICKED} saved />);
    expect(chips()).toEqual(['cowork-server', 'cowork']);
  });

  describe('on an agent that needs a branch', () => {
    const made = (repository: WorkItemRepository) => ({ ...repository, branch_created_at: '2026-12-01T16:00:00Z' });
    const removes = () => within(row()).queryAllByRole('button', { name: /^Remove / }).map(button => button.getAttribute('aria-label'));

    it('keeps the last repository, with + Add beside it', async () => {
      render(<Row repositories={PICKED} needsBranch />);
      await waitFor(() => expect(removes()).toEqual(['Remove cowork-server', 'Remove cowork']));
      await userEvent.click(within(row()).getByRole('button', { name: 'Remove cowork' }));
      expect(chips()).toEqual(['cowork-server']);
      expect(removes()).toEqual([]);
      expect(within(row()).getByRole('button', { name: 'Add' })).toHaveFocus();
    });

    it('offers no + Add once a repository has its branch, and takes off the ones with none, each with its base branch', async () => {
      const repositories = [made(PICKED[0]), PICKED[1], held('mindsdb/anton', 'res-7', 'dev')];
      render(<Row repositories={repositories} needsBranch />);
      await waitFor(() => expect(removes()).toEqual(['Remove cowork', 'Remove anton']));
      expect(within(row()).queryByRole('button', { name: 'Add' })).toBeNull();
      expect(countLine()).toBeNull();
      await userEvent.click(within(row()).getByRole('button', { name: 'Remove cowork' }));
      await waitFor(() => expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith(WORK_ITEM, { repositories: [
        { resource_id: 'res-1', base_branch: 'staging' }, { resource_id: 'res-7', base_branch: 'dev' },
      ] }));
      expect(within(row()).getByRole('button', { name: 'Remove anton' })).toHaveFocus();
      await userEvent.click(within(row()).getByRole('button', { name: 'Remove anton' }));
      expect(chips()).toEqual(['cowork-server']);
      expect(row().contains(document.activeElement)).toBe(true);
    });

    it('offers no Remove after a branch exists on a sidecar that refuses it', async () => {
      branchRunServed.mockReturnValue(false);
      const view = render(<Row repositories={[made(PICKED[0]), PICKED[1]]} needsBranch />);
      await waitFor(() => expect(fetchProject).toHaveBeenCalled());
      expect(chips()).toEqual(['cowork-server', 'cowork']);
      expect(removes()).toEqual([]);
      view.unmount();
      render(<Row repositories={PICKED} needsBranch />);
      await waitFor(() => expect(removes()).toEqual(['Remove cowork-server', 'Remove cowork']));
    });

    /* cowork-server compares the saved list with the work item's once a branch
       exists, so a repository missing from the save counts as a removal. */
    it('keeps a repository the project no longer holds once a branch exists', async () => {
      render(<Row repositories={[made(PICKED[0]), PICKED[1], held('mindsdb/gone', 'res-gone')]} needsBranch />);
      await waitFor(() => expect(fetchProject).toHaveBeenCalled());
      await userEvent.click(await screen.findByRole('button', { name: 'Remove cowork' }));
      await waitFor(() => expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith(WORK_ITEM, { repositories: [
        { resource_id: 'res-1', base_branch: 'staging' }, { resource_id: 'res-gone', base_branch: 'main' },
      ] }));
    });
  });

  /* D-NextFirst-v2: the board's 300px box (.factory-popup), whose 13px
     the rows take, where the popup alone sat in the page's 16px body. */
  it("opens its list in the filter menu's box, 300px wide, with 13px rows", async () => {
    render(<Row repositories={PICKED} />);
    await openList();
    expect(list()).toHaveClass('factory-popup', 'factory-filter-popup', 'factory-wi-repos__menu');
    const sheet = (path: string) => readFileSync(join(__dirname, path), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const parts = sheet('../parts/parts.css');
    const repos = sheet('start-card-repositories.css');
    const rule = (css: string, selector: string) => {
      const found = [...css.matchAll(new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`, 'g'))];
      expect(found, selector).toHaveLength(1);
      return new Map(found[0][1].split(';').map(part => part.split(':').map(piece => piece.trim())).filter(pair => pair.length === 2 && pair[0])
        .map(([property, value]) => [property, value] as [string, string]));
    };
    const box = rule(parts, '.factory-popup');
    expect([box.get('box-sizing'), box.get('padding'), box.get('border'), box.get('border-radius'), box.get('background'), box.get('font')])
      .toEqual(['border-box', '6px', '1px solid var(--line-2)', '12px', 'var(--surface-2)', '400 13px/1.5 var(--font-sans)']);
    expect(rule(parts, '.factory-filter-menu__row').get('font')).toBe('inherit');
    /* The list's own rule sets its width alone, so the box and its size hold. */
    expect([...rule(repos, '.factory-filter-popup.factory-wi-repos__menu')]).toEqual([['width', '300px']]);
    expect(repos.match(/[^{}\n]*\.factory-wi-repos__menu[^{}\n]*\{/g)?.map(selector => selector.trim())).toEqual([
      '.factory-filter-popup.factory-wi-repos__menu {',
      '.factory-wi-repos__menu .factory-filter-menu__row[aria-checked="true"] {',
      '.factory-wi-repos__menu .factory-filter-menu__row[aria-checked="true"] .factory-filter-menu__check {',
    ]);
    /* Only a checked row's fill and tick differ, and no rule sizes a row's words. */
    expect(repos).not.toMatch(/\.factory-filter-menu__row[^{]*\{[^}]*font/);
  });

  /* A Project can name a repository with its owner, as the boards' capture
     did ("mindsdb/anton"). The chips and the rows read "anton", and keep
     the owner only where two repositories share a name. */
  it('names each chip and row by the shortest tail that tells it apart, and finds a row by its whole name', async () => {
    const owned = (id: string, name: string) => resource(id, name, { name, repository: name });
    fetchProject.mockResolvedValue({ resources: [
      owned('res-1', 'mindsdb/cowork'), owned('res-2', 'alice/cowork'), owned('res-3', 'mindsdb/anton'), owned('res-4', 'mindsdb/factory-sample'),
    ] });
    render(<Row repositories={[held('mindsdb/anton', 'res-3'), held('mindsdb/gone', 'res-gone')]} />);
    await waitFor(() => expect(countLine()).not.toBeNull());
    expect(chips()).toEqual(['anton']);
    expect(within(row()).getByText('anton')).toHaveAttribute('title', 'mindsdb/anton');
    expect(within(row()).getByRole('button', { name: 'Remove anton' })).toBeVisible();
    await openList();
    expect(options()).toEqual(['alice/cowork', 'factory-sample', 'mindsdb/cowork']);
    await userEvent.type(within(list()).getByRole('textbox', { name: 'Search repositories…' }), 'mindsdb/');
    expect(options()).toEqual(['factory-sample', 'mindsdb/cowork']);
  });

  it('closes the list on Escape', async () => {
    render(<Row repositories={PICKED} />);
    await openList();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(within(row()).getByRole('button', { name: 'Add' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('closes the list alone on Escape after a click on a row, inside the card’s Details', async () => {
    const stop = blurButtonsAfterMouseClick();
    const onClose = vi.fn();
    try {
      render(<Modal open onClose={onClose} labelledBy="start-title"><h2 id="start-title">Start Build?</h2><Row repositories={PICKED} /></Modal>);
      await openList();
      const option = within(list()).getAllByRole('checkbox')[0];
      await userEvent.click(option);
      await act(async () => { await new Promise(resolve => { requestAnimationFrame(resolve); }); });
      expect(option).toHaveFocus();
      await userEvent.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'The project’s other repositories' })).toBeNull());
      expect(onClose).not.toHaveBeenCalled();
    } finally {
      stop();
    }
  });

  it('closes the list on a press outside it', async () => {
    render(<Row repositories={PICKED} />);
    await openList();
    await userEvent.click(document.querySelector('.factory-filter-outside')!);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('tags no repository the user removed and added back', async () => {
    render(<Row repositories={PICKED} suggested={['res-1', 'res-2']} />);
    await waitFor(() => expect(countLine()).not.toBeNull());
    await userEvent.click(within(row()).getByRole('button', { name: 'Remove cowork' }));
    await openList();
    await userEvent.type(within(list()).getByRole('textbox', { name: 'Search repositories…' }), 'cowork');
    await userEvent.click(within(list()).getByRole('checkbox', { name: 'cowork' }));
    expect(chips()).toEqual(['cowork-serverSuggested', 'cowork']);
  });

  describe('as the Project changes', () => {
    const [server, cowork, frontend] = PROJECT;
    const changed = () => act(() => { window.dispatchEvent(new Event('anton:projects-changed')); });

    it('shows the last list at once on the next card, and reads the Project again behind it', async () => {
      const { unmount } = render(<Row repositories={PICKED} />);
      await waitFor(() => expect(countLine()).not.toBeNull());
      unmount();
      fetchProject.mockResolvedValue({ resources: [server, cowork] });
      render(<Row repositories={PICKED} />);
      expect(countLine()).toHaveTextContent(/^2 of 17$/);
      await waitFor(() => expect(countLine()).toHaveTextContent(/^2 of 2$/));
    });

    it('keeps a repository added while no card showed, and saves nothing', async () => {
      fetchProject.mockResolvedValue({ resources: [server] });
      const { unmount } = render(<Row repositories={[PICKED[0]]} />);
      await waitFor(() => expect(countLine()).toHaveTextContent(/^1 of 1$/));
      unmount();
      fetchProject.mockResolvedValue({ resources: [server, cowork] });
      changed();
      render(<Row repositories={PICKED} />);
      await waitFor(() => expect(countLine()).toHaveTextContent(/^2 of 2$/));
      expect(chips()).toEqual(['cowork-server', 'cowork']);
      expect(patchWorkItem).not.toHaveBeenCalled();
    });

    it('keeps a repository another window added, before and after the card reads the Project again', async () => {
      fetchProject.mockResolvedValue({ resources: [server] });
      const view = render(<Row repositories={[PICKED[0]]} />);
      await waitFor(() => expect(countLine()).toHaveTextContent(/^1 of 1$/));
      let answer: (project: unknown) => void = () => {};
      fetchProject.mockReturnValue(new Promise(resolve => { answer = resolve; }));
      view.rerender(<Row repositories={PICKED} />);
      expect(chips()).toEqual(['cowork-server', 'cowork']);
      expect(countLine()).toBeNull();
      await act(async () => { answer({ resources: [server, cowork] }); });
      expect(chips()).toEqual(['cowork-server', 'cowork']);
      expect(countLine()).toHaveTextContent(/^2 of 2$/);
    });

    it('reads the Project again when the window takes the focus, and keeps its list if that read fails', async () => {
      fetchProject.mockResolvedValue({ resources: [server, cowork] });
      render(<Row repositories={PICKED} />);
      await waitFor(() => expect(countLine()).toHaveTextContent(/^2 of 2$/));
      fetchProject.mockResolvedValue({ resources: [server, cowork, frontend] });
      act(() => { window.dispatchEvent(new Event('focus')); });
      await waitFor(() => expect(countLine()).toHaveTextContent(/^2 of 3$/));
      fetchProject.mockRejectedValue(new Error('503'));
      await act(async () => { window.dispatchEvent(new Event('focus')); });
      expect(countLine()).toHaveTextContent(/^2 of 3$/);
      expect(within(row()).getByRole('button', { name: 'Add' })).toBeEnabled();
    });

    it('drops the answer of a read that began before the change', async () => {
      let answer: (project: unknown) => void = () => {};
      fetchProject.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
      const { unmount } = render(<Row repositories={[PICKED[0]]} />);
      unmount();
      changed();
      await act(async () => { answer({ resources: [server] }); });
      fetchProject.mockReturnValue(new Promise(() => {}));
      render(<Row repositories={[PICKED[0]]} />);
      expect(countLine()).toBeNull();
    });
  });

  it('reads a Project it couldn’t read again on a click of + Add, and opens the list on the answer', async () => {
    fetchProject.mockRejectedValue(new Error('503'));
    render(<Row repositories={PICKED} />);
    const add = within(row()).getByRole('button', { name: 'Add' });
    await waitFor(() => expect(add).toBeEnabled());
    await userEvent.click(add);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(add).toBeEnabled();
    fetchProject.mockResolvedValue({ resources: PROJECT });
    await userEvent.click(add);
    expect(await screen.findByRole('dialog', { name: 'The project’s other repositories' })).toBeVisible();
    expect(options()).toHaveLength(5);
    expect(chips()).toEqual(['cowork-server', 'cowork']);
  });

  describe('once Project settings, opened from the list, closes', () => {
    const [server, cowork] = PROJECT;
    async function openSettingsFromList() {
      await openList();
      await userEvent.click(within(list()).getByRole('button', { name: 'Add repository…' }));
    }
    const close = () => act(async () => { openSettings.mock.calls[0][1].onClose(); });

    it('adds no repository that was added elsewhere before they opened', async () => {
      fetchProject.mockResolvedValue({ resources: [server] });
      render(<Row repositories={[PICKED[0]]} />);
      await waitFor(() => expect(countLine()).toHaveTextContent(/^1 of 1$/));
      fetchProject.mockResolvedValue({ resources: [server, cowork] });
      await openSettingsFromList();
      await close();
      expect(patchWorkItem).not.toHaveBeenCalled();
    });

    it('adds none when the Project couldn’t be read as they opened', async () => {
      render(<Row repositories={[PICKED[0]]} />);
      await openList();
      fetchProject.mockRejectedValue(new Error('503'));
      await userEvent.click(within(list()).getByRole('button', { name: 'Add repository…' }));
      fetchProject.mockResolvedValue({ resources: [...PROJECT, resource('res-new', 'billing')] });
      await close();
      expect(patchWorkItem).not.toHaveBeenCalled();
    });
  });

  it('waits for the store to read the work item’s repositories, with Start off, then lists them', async () => {
    const { result, rerender } = renderHook(({ repositories }) => useStartCardRepositories({
      item: { id: WORK_ITEM, project_id: 'p1', repositories }, ask: START, agent: 'Plan', onAwaitReopen: () => {},
    }), { initialProps: { repositories: null as WorkItemRepository[] | null } });
    await waitFor(() => expect(result.current.project.status).toBe('ready'));
    expect(result.current).toMatchObject({ unread: true, blocksStart: false, chosen: [] });
    rerender({ repositories: PICKED });
    expect(result.current).toMatchObject({ unread: false, blocksStart: false });
    expect(result.current.chosen.map(chosen => chosen.resource_id)).toEqual(['res-1', 'res-2']);
  });

  it('offers only Add repository… when the Project has no repository to add', async () => {
    fetchProject.mockResolvedValue({ resources: [resource('res-local', 'scratch', { repository: null })] });
    render(<Row repositories={[]} />);
    await openList();
    expect(countLine()).toBeNull();
    expect(within(list()).queryByRole('textbox')).toBeNull();
    expect(within(list()).getAllByRole('button').map(button => button.textContent)).toEqual(['Add repository…']);
    /* First in the list, so it draws no rule over itself. */
    expect(within(list()).getByRole('button').previousElementSibling).toBeNull();
  });
});
