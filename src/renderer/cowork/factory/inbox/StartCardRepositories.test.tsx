import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RepositoriesFrom, WorkItemSuggestion } from '../../../../shared/factory-contract';

/* The Project's repositories, which the row names and offers. */
const fetchProject = vi.hoisted(() => vi.fn());
vi.mock('../../code/api', () => ({
  codingApi: { project: fetchProject }, projectResources: (project: { resources: unknown[] }) => project.resources,
}));
vi.mock('../workItems', async actual => ({ ...await actual<typeof import('../workItems')>(), patchWorkItem: vi.fn() }));

import type { RepositoryResource } from '../../code/api';
import type { FactoryAsk } from '../asks/types';
import { patchWorkItem, type WorkItemRepository } from '../workItems';
import { ask } from './inboxFixtures';
import { repositoryCountLine, StartCardRepositories, useStartCardRepositories } from './StartCardRepositories';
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
const suggestion = (repositories: readonly string[] | null, from: RepositoriesFrom | null): WorkItemSuggestion => ({
  work_kind: null, model: null, depth: null, reason: 'One flaky test.', coordinator_name: 'coord-auth', stored_at: '2026-12-15T14:00:00Z',
  repositories, repositories_from: from,
});
const START: FactoryAsk = ask('start-1', { kind: 'next_agent', work_item_id: WORK_ITEM, opened_seq: 12, handoff: null });

function Row({ repositories, suggested = null }: { repositories: WorkItemRepository[]; suggested?: WorkItemSuggestion | null }) {
  const edits = useStartCardRepositories({ item: { id: WORK_ITEM, project_id: 'p1', repositories }, ask: START, agent: 'Plan', onAwaitReopen: () => {} });
  return edits.shown ? <StartCardRepositories edits={edits} suggestion={suggested} disabled={false} /> : null;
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
});

describe('repositoryCountLine', () => {
  it.each([
    ['no suggestion', ['res-1'], null, { kind: 'count' }],
    ['a suggestion with no pick', ['res-1'], suggestion(null, null), { kind: 'count' }],
    ['a pick with no source', ['res-1'], suggestion(['res-1'], null), { kind: 'count' }],
    ['the coordinator’s picks alone', ['res-1', 'res-2'], suggestion(['res-1', 'res-2'], 'ticket'), { kind: 'picked', from: 'ticket' }],
    ['one of the coordinator’s picks left', ['res-2'], suggestion(['res-1', 'res-2'], 'context'), { kind: 'picked', from: 'context' }],
    ['picks and the user’s', ['res-1', 'res-2', 'res-3'], suggestion(['res-1', 'res-2'], 'start_text'), { kind: 'mixed', from: 'start_text', picked: 2, yours: 1 }],
    ['only the user’s chips after a pick', ['res-3'], suggestion(['res-1', 'res-2'], 'ticket'), { kind: 'count' }],
    ['no chip', [], suggestion(['res-1'], 'ticket'), { kind: 'count' }],
  ] as const)('%s', (_label, chosen, given, line) => {
    expect(repositoryCountLine(chosen, given)).toEqual(line);
  });
});

describe('the Start card’s Repositories row', () => {
  it('shows a chip per repository in the work item’s order, by its short name, with a Remove button', async () => {
    render(<Row repositories={[...PICKED, held('mindsdb/gone', 'res-gone')]} />);
    await waitFor(() => expect(countLine()).not.toBeNull());
    expect(chips()).toEqual(['cowork-server', 'cowork', 'gone']);
    expect(within(row()).getByRole('button', { name: 'Remove cowork-server' })).toBeVisible();
    /* The whole name shows on hover, past the chip's 180px. */
    expect(within(row()).getByText('cowork-server')).toHaveAttribute('title', 'cowork-server');
  });

  it.each([
    ['ticket', '2 of 17 · picked by the coordinator from the ticket'],
    ['start_text', '2 of 17 · picked by the coordinator from your Start text'],
    ['context', '2 of 17 · picked by the coordinator from the project’s Context'],
  ] as const)('counts the Project’s repositories with a remote and names the coordinator’s source, %s', async (from, text) => {
    render(<Row repositories={PICKED} suggested={suggestion(['res-1', 'res-2'], from)} />);
    await waitFor(() => expect(countLine()).toHaveTextContent(text));
  });

  it('says how many the coordinator picked and how many the user added', async () => {
    render(<Row repositories={[...PICKED, held('mindsdb/mindshub_frontend', 'res-3')]} suggested={suggestion(['res-1', 'res-2'], 'ticket')} />);
    await waitFor(() => expect(countLine()).toHaveTextContent('3 of 17 · 2 picked by the coordinator from the ticket, 1 by you'));
  });

  it('says only the count with no coordinator pick among the chips', async () => {
    render(<Row repositories={[held('mindsdb/anton', 'res-7')]} suggested={suggestion(['res-1'], 'ticket')} />);
    await waitFor(() => expect(countLine()).toHaveTextContent(/^1 of 17$/));
  });

  it('sends the work item’s repositories without the one Remove drops, each with its base branch', async () => {
    render(<Row repositories={PICKED} />);
    await userEvent.click(within(row()).getByRole('button', { name: 'Remove cowork-server' }));
    await waitFor(() => expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith(WORK_ITEM, { repositories: [{ resource_id: 'res-2', base_branch: 'main' }] }));
    expect(chips()).toEqual(['cowork']);
  });

  it('lists the Project’s other repositories with a remote in name order, five and then the rest on request', async () => {
    render(<Row repositories={PICKED} />);
    await openList();
    expect(within(row()).getByRole('button', { name: 'Add' })).toHaveAttribute('aria-expanded', 'true');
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

  it('adds a chip at once on a check, keeps the list open, and removes it on an uncheck', async () => {
    render(<Row repositories={PICKED} />);
    await openList();
    await userEvent.click(within(list()).getByRole('checkbox', { name: 'mindshub_frontend' }));
    expect(chips()).toEqual(['cowork-server', 'cowork', 'mindshub_frontend']);
    await waitFor(() => expect(patchWorkItem).toHaveBeenLastCalledWith(WORK_ITEM, { repositories: [
      { resource_id: 'res-1', base_branch: 'staging' }, { resource_id: 'res-2', base_branch: 'main' }, { resource_id: 'res-3', base_branch: null },
    ] }));
    expect(within(list()).getByRole('checkbox', { name: 'mindshub_frontend' })).toHaveAttribute('aria-checked', 'true');
    await userEvent.click(within(list()).getByRole('checkbox', { name: 'mindshub_frontend' }));
    expect(chips()).toEqual(['cowork-server', 'cowork']);
    await waitFor(() => expect(patchWorkItem).toHaveBeenLastCalledWith(WORK_ITEM, { repositories: [
      { resource_id: 'res-1', base_branch: 'staging' }, { resource_id: 'res-2', base_branch: 'main' },
    ] }));
    expect(list()).toBeInTheDocument();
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
    expect(chips()).toEqual(['anton', 'gone']);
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

  it('closes the list on a press outside it', async () => {
    render(<Row repositories={PICKED} />);
    await openList();
    await userEvent.click(document.querySelector('.factory-filter-outside')!);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('reads the Project once for every card', async () => {
    const { unmount } = render(<Row repositories={PICKED} />);
    await waitFor(() => expect(countLine()).not.toBeNull());
    unmount();
    render(<Row repositories={PICKED} />);
    expect(countLine()).toHaveTextContent(/^2 of 17$/);
    expect(fetchProject).toHaveBeenCalledOnce();
  });

  it('waits for the store to read the work item’s repositories, with no row and Start off, then shows them', async () => {
    const { result, rerender } = renderHook(({ repositories }) => useStartCardRepositories({
      item: { id: WORK_ITEM, project_id: 'p1', repositories }, ask: START, agent: 'Plan', onAwaitReopen: () => {},
    }), { initialProps: { repositories: null as WorkItemRepository[] | null } });
    await waitFor(() => expect(result.current.project.status).toBe('ready'));
    expect(result.current).toMatchObject({ unread: true, shown: false, blocksStart: false, chosen: [] });
    rerender({ repositories: PICKED });
    expect(result.current).toMatchObject({ unread: false, shown: true, blocksStart: false });
    expect(result.current.chosen.map(chosen => chosen.resource_id)).toEqual(['res-1', 'res-2']);
  });

  it('draws no row when the Project offers no repository and the work item has none', async () => {
    fetchProject.mockResolvedValue({ resources: [resource('res-local', 'scratch', { repository: null })] });
    render(<Row repositories={[]} />);
    await waitFor(() => expect(fetchProject).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Repositories' })).toBeNull());
  });
});
