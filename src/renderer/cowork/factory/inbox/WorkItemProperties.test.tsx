import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useMemo, useState } from 'react';
import { authFetch } from '../../api';
import { host } from '../../../platform/host';
import type { RepositoryResource } from '../../code/api';
import { FactoryKeysHost } from '../keys/FactoryKeysHost';
import { WorkItemActionsProvider, type WorkItemActions } from '../keys/workItemActions';
import { patchWorkItem, WorkItemPatchError } from '../workItems';
import { agent, answeredWorkItem, NOW, snapshot, workItem, workItemUuid } from './inboxFixtures';
import { buildEntries, type InboxWorkItem } from './inboxModel';
import { forgetProjectRepositoriesForTests } from './useProjectRepositories';
import { WorkItemProperties, type PropertyRequest } from './WorkItemProperties';

vi.mock('../../api', async importActual => ({
  ...await importActual<typeof import('../../api')>(), BASE: 'http://localhost/api/v1', authFetch: vi.fn(),
}));
const fetchProject = vi.hoisted(() => vi.fn());
vi.mock('../../code/api', async importActual => ({
  ...await importActual<typeof import('../../code/api')>(), codingApi: { project: fetchProject },
}));
vi.mock('../workItems', async importActual => ({
  ...await importActual<typeof import('../workItems')>(), patchWorkItem: vi.fn(),
}));
beforeEach(() => {
  forgetProjectRepositoriesForTests();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

/* The Due row's popover. */
const calendar = () => screen.getByRole('dialog', { name: 'Due date' });
const calendarDay = (name: string) => within(calendar()).getByRole('button', { name });
const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

function propertyLines(label: string) {
  const value = screen.getByText(label, { selector: 'dt' }).nextElementSibling!;
  return Array.from(value.querySelectorAll('.factory-wi-props__line'), line => line.textContent);
}

describe('creating a skipped Linear ticket', () => {
  const choice = workItem(4, { no_ticket_at: new Date(NOW).toISOString(), no_ticket_by: 'owner', findings_page_id: 'findings' });
  const url = 'http://localhost/api/v1/factory/work-items/' + choice.id + '/linear-ticket';
  const source = { provider: 'linear', ref: 'NW-128', url: 'https://linear.app/northwind/issue/NW-128' } as const;
  const card = { kind: 'ticket', team: 'NW', team_name: 'Northwind', priority: 2, title: 'Fix login', description: 'The signed draft.' };
  const preview = { revision: 'a'.repeat(64), connection: 'Northwind Linear', card: { ...card, story_version: 2 } };
  const uncertain = { ...choice, ticket_creation_unconfirmed: true };
  const recovered = { ...preview, existing: source, card: { ...card, title: 'Live title', description: 'A teammate’s edit.' } };
  const success = { source, findings_sync_started: true };
  const review = { name: 'Review Linear ticket' };
  const link = { name: 'Link and sync Findings' };
  const update = { name: 'Update and link' };
  const create = { name: 'Create the ticket' };
  const open = async (action = create) => {
    await userEvent.click(screen.getByRole('button', action));
    return within(await screen.findByRole('dialog'));
  };

  it('keeps a GitHub issue visible, and the eventual Linear link takes precedence over No ticket', () => {
    const issue = { provider: 'github', ref: 'northwind/web#7', url: 'https://github.com/northwind/web/issues/7' } as const;
    const { rerender } = render(<WorkItemProperties item={{ ...choice, sources: [issue] }} />);
    expect(screen.getByRole('link', { name: issue.ref })).toBeVisible();
    expect(screen.getByText('No ticket')).toBeVisible();
    expect(screen.getByRole('button', create)).toBeEnabled();
    rerender(<WorkItemProperties item={{ ...choice, sources: [issue, source] }} />);
    expect(screen.getByRole('link', { name: source.ref })).toBeVisible();
    expect(screen.queryByText('No ticket')).toBeNull();
    expect(screen.queryByRole('button', create)).toBeNull();
    expect(authFetch).not.toHaveBeenCalled();
  });

  it('keeps the choice visible for another reader or an ineligible item without offering to write', () => {
    const { rerender } = render(<WorkItemProperties item={choice} isOwner={false} />);
    expect(screen.getByText('No ticket')).toBeVisible();
    expect(screen.queryByRole('button', create)).toBeNull();
    rerender(<WorkItemProperties item={{ ...choice, state: 'dropped' }} />);
    expect(screen.queryByRole('button', create)).toBeNull();
    rerender(<WorkItemProperties item={{ ...choice, findings_page_id: null }} />);
    expect(screen.queryByRole('button', create)).toBeNull();
    expect(authFetch).not.toHaveBeenCalled();
  });

  it('shows a prior unconfirmed creation even to a reader and clears it once linked', () => {
    const { rerender } = render(<WorkItemProperties item={uncertain} isOwner={false} />);
    expect(screen.getByText('Earlier creation unconfirmed')).toBeVisible();
    expect(screen.queryByText('No ticket')).toBeNull();
    expect(screen.queryByRole('button', review)).toBeNull();
    rerender(<WorkItemProperties item={uncertain} />);
    expect(screen.getByRole('button', review)).toBeEnabled();
    expect(screen.queryByRole('button', create)).toBeNull();
    rerender(<WorkItemProperties item={{ ...uncertain, sources: [source] }} />);
    expect(screen.getByRole('link', { name: source.ref })).toHaveAttribute('href', source.url);
    expect(screen.queryByText('Earlier creation unconfirmed')).toBeNull();
    expect(screen.queryByRole('button', review)).toBeNull();
    expect(authFetch).not.toHaveBeenCalled();
  });

  it('names the recovered ticket and links it untouched after an edit is reverted', async () => {
    vi.mocked(authFetch).mockResolvedValueOnce(Response.json(recovered)).mockResolvedValueOnce(Response.json(success));
    render(<WorkItemProperties item={uncertain} />);
    const dialog = await open(review);
    expect(await dialog.findByRole('link', { name: source.ref })).toHaveAttribute('href', source.url);
    expect(screen.getByRole('dialog')).toHaveAccessibleName(review.name);
    expect(dialog.queryByRole('button', create)).toBeNull();
    fireEvent.keyDown(dialog.getByRole('link'), { key: 'Enter', ctrlKey: true });
    expect(authFetch).toHaveBeenCalledTimes(1);
    expect(dialog.getByRole('textbox', { name: 'Title' })).toHaveValue(recovered.card.title);
    const description = dialog.getByRole('textbox', { name: 'Description' });
    expect(description).toHaveValue(recovered.card.description);
    fireEvent.change(description, { target: { value: 'New words' } });
    expect(dialog.getByRole('button', update)).toHaveAccessibleDescription(/Replace the description of NW-128/);
    fireEvent.change(description, { target: { value: recovered.card.description } });
    expect(dialog.getByRole('button', link)).toHaveAccessibleDescription(/Link NW-128 without changing its title or description.*existing Findings.*sync both ways/);
    await userEvent.click(dialog.getByRole('button', link));
    await closed();
    expect(authFetch).toHaveBeenCalledTimes(2);
    expect(authFetch).toHaveBeenLastCalledWith(url, expect.objectContaining({
      method: 'POST', body: JSON.stringify({ operation: 'link', revision: recovered.revision, title: recovered.card.title,
        description: recovered.card.description, sync_findings: true }),
    }));
    expect(screen.queryByText('Earlier creation unconfirmed')).toBeNull();
  });

  it('lists only the changed fields, shows their previous text and requires explicit update consent', async () => {
    vi.mocked(authFetch).mockResolvedValueOnce(Response.json(recovered)).mockResolvedValueOnce(Response.json(success));
    render(<WorkItemProperties item={choice} />);
    const dialog = await open();
    const title = await dialog.findByRole('textbox', { name: 'Title' });
    fireEvent.change(title, { target: { value: 'New title' } });
    expect(dialog.getByRole('status')).toHaveTextContent('Replace the title of NW-128.');
    expect(dialog.queryByRole('button', link)).toBeNull();
    await userEvent.click(dialog.getByText('Current text in Linear'));
    expect(dialog.getByText(recovered.card.title)).toBeVisible();
    fireEvent.change(dialog.getByRole('textbox', { name: 'Description' }), { target: { value: 'New description' } });
    expect(dialog.getByText(recovered.card.description, { selector: 'p' })).toBeVisible();
    expect(dialog.getByRole('button', update)).toHaveAccessibleDescription(/Replace the title and description of NW-128.*existing Findings.*original plan/);
    await userEvent.click(dialog.getByRole('button', update));
    await closed();
    expect(authFetch).toHaveBeenCalledTimes(2);
    expect(authFetch).toHaveBeenLastCalledWith(url, expect.objectContaining({
      method: 'POST', body: JSON.stringify({ operation: 'update', revision: recovered.revision, title: 'New title',
        description: 'New description', sync_findings: true }),
    }));
  });

  it('cancels recovery without writing and requires another review after a teammate edit', async () => {
    const latest = { ...recovered, revision: 'b'.repeat(64), card: { ...recovered.card, title: 'Latest in Linear' } };
    vi.mocked(authFetch).mockResolvedValueOnce(Response.json(recovered)).mockResolvedValueOnce(Response.json(recovered))
      .mockResolvedValueOnce(Response.json({ detail: 'linear_changed' }, { status: 409 })).mockResolvedValueOnce(Response.json(latest));
    render(<WorkItemProperties item={uncertain} />);
    const first = await open(review);
    fireEvent.change(await first.findByRole('textbox', { name: 'Title' }), { target: { value: 'Discard' } });
    await userEvent.click(first.getByRole('button', { name: 'Cancel' }));
    await closed();
    expect(authFetch).toHaveBeenCalledExactlyOnceWith(url, expect.objectContaining({ method: 'GET' }));
    const second = await open(review);
    await userEvent.click(await second.findByRole('button', link));
    expect(await second.findByRole('alert')).toHaveTextContent(/review the latest version/);
    fireEvent.change(second.getByRole('textbox', { name: 'Title' }), { target: { value: 'Stale' } });
    expect(second.getByRole('button', update)).toBeDisabled();
    await userEvent.click(second.getByRole('button', { name: 'Cancel' }));
    await closed();
    const third = await open(review);
    expect(await third.findByRole('textbox', { name: 'Title' })).toHaveValue(latest.card.title);
    expect(third.getByRole('button', link)).toBeEnabled();
    expect(authFetch).toHaveBeenCalledTimes(4);
  });

  it('directs the owner to check the original connection, team and parent on repeated recovery refusals', async () => {
    vi.mocked(authFetch).mockImplementation(async () => Response.json({ detail: 'linear_recovery_required' }, { status: 409 }));
    render(<WorkItemProperties item={uncertain} />);
    for (let i = 0; i < 2; i++) {
      const dialog = await open(review);
      expect(await dialog.findByRole('alert')).toHaveTextContent(/original Linear connection and team.*changed teams or now has a parent/);
      expect(dialog.queryByRole('link')).toBeNull();
      expect(dialog.getAllByRole('button')).toHaveLength(1);
      await userEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
      await closed();
    }
    expect(authFetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    { existing: { ...source, provider: 'github' } },
    { existing: { ...source, kind: 'pull_request' } },
    { existing: { ...source, ref: 'NW-999' } },
    { existing: { ...source, url: 'https://example.com/northwind/issue/NW-128' } },
    { card: { ...card, title: 'Fix\nlogin' } },
    { card: { ...card, create_unavailable: true } },
    { revision: 'invalid' },
  ])('does not present an invalid preview as a new create (%j)', async fields => {
    vi.mocked(authFetch).mockResolvedValueOnce(Response.json({ ...recovered, ...fields }));
    render(<WorkItemProperties item={uncertain} />);
    const dialog = await open(review);
    expect(await dialog.findByRole('alert')).toHaveTextContent('Cowork couldn’t load the ticket preview');
    expect(dialog.queryByRole('textbox')).toBeNull();
    expect(dialog.getAllByRole('button')).toHaveLength(1);
    expect(authFetch).toHaveBeenCalledExactlyOnceWith(url, expect.objectContaining({ method: 'GET' }));
  });

  it.each([true, false])('publishes once only on the platform shortcut when focused (Mac %s)', async mac => {
    const platform = vi.spyOn(host, 'isMac').mockReturnValue(mac);
    vi.mocked(authFetch).mockResolvedValueOnce(Response.json(preview)).mockResolvedValueOnce(Response.json(success));
    render(<WorkItemProperties item={choice} />);
    const dialog = await open();
    const button = await dialog.findByRole('button', create);
    const chord = mac ? { metaKey: true } : { ctrlKey: true };
    expect(button).toHaveAttribute('aria-keyshortcuts', mac ? 'Meta+Enter' : 'Control+Enter');
    button.focus();
    await userEvent.keyboard('{Enter}');
    await userEvent.keyboard(mac ? '{Control>}{Enter}{/Control}' : '{Meta>}{Enter}{/Meta}');
    for (const extra of [{ repeat: true }, { shiftKey: true }, { altKey: true }, { isComposing: true }, { keyCode: 229 }]) {
      expect(fireEvent.keyDown(button, { key: 'Enter', ...chord, ...extra })).toBe(false);
    }
    expect(authFetch).toHaveBeenCalledTimes(1);
    await userEvent.keyboard(mac ? '{Meta>}{Enter}{/Meta}' : '{Control>}{Enter}{/Control}');
    await closed();
    expect(authFetch).toHaveBeenCalledTimes(2);
    expect(authFetch).toHaveBeenLastCalledWith(url, expect.objectContaining({ method: 'POST' }));
    platform.mockRestore();
  });

  it('preserves ordinary Enter in a description and Space on the focused confirmation', async () => {
    vi.mocked(authFetch).mockResolvedValueOnce(Response.json(preview)).mockResolvedValueOnce(Response.json(success));
    render(<WorkItemProperties item={choice} />);
    const dialog = await open();
    const description = await dialog.findByRole('textbox', { name: 'Description' });
    await userEvent.type(description, '{End}{Enter}Next line');
    expect(description).toHaveValue(card.description + '\nNext line');
    expect(authFetch).toHaveBeenCalledTimes(1);
    dialog.getByRole('button', create).focus();
    await userEvent.keyboard(' ');
    await closed();
    expect(authFetch).toHaveBeenCalledTimes(2);
    expect(authFetch).toHaveBeenLastCalledWith(url, expect.objectContaining({
      body: JSON.stringify({ operation: 'create', revision: preview.revision, title: card.title,
        description: card.description + '\nNext line', sync_findings: true }),
    }));
  });

  it('bounds a stalled POST, refreshes once, ignores a late success and requires a fresh review', async () => {
    let finish!: (response: Response) => void;
    const refresh = vi.fn();
    vi.mocked(authFetch).mockResolvedValueOnce(Response.json(preview))
      .mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce(Response.json(recovered));
    render(<WorkItemProperties item={choice} onTicketCreated={refresh} />);
    const dialog = await open();
    const confirm = await dialog.findByRole('button', create);
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    fireEvent.click(confirm);
    const signal = vi.mocked(authFetch).mock.calls[1][1]?.signal;
    expect(signal?.aborted).toBe(false);
    expect(dialog.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    vi.useRealTimers();
    expect(signal?.aborted).toBe(true);
    expect(refresh).toHaveBeenCalledOnce();
    expect(dialog.getByRole('alert')).toHaveTextContent('The ticket may already be in Linear.');
    expect(confirm).toBeDisabled();
    await userEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    await closed();
    expect(screen.getByText('Earlier creation unconfirmed')).toBeVisible();
    const next = await open(review);
    expect(await next.findByRole('button', link)).toBeEnabled();
    await act(async () => finish(Response.json(success)));
    expect(next.getByRole('button', link)).toBeEnabled();
    expect(refresh).toHaveBeenCalledOnce();
    expect(authFetch).toHaveBeenCalledTimes(3);
    expect(authFetch).toHaveBeenLastCalledWith(url, expect.objectContaining({ method: 'GET' }));
  });

  it('previews the User story, destination, and Findings audience, then cancels without writing', async () => {
    vi.mocked(authFetch).mockResolvedValueOnce(Response.json(preview));
    render(<WorkItemProperties item={choice} />);
    const dialog = await open();
    expect(await dialog.findByText('Connection · Northwind Linear')).toBeVisible();
    expect(screen.getByRole('dialog')).toHaveAccessibleName('Create a Linear ticket?');
    expect(dialog.getByRole('button', create))
      .toHaveAccessibleDescription(/User story unchanged.*Editing the ticket won’t remove text from Findings.*original plan.*open Findings above Properties/);
    expect(dialog.getByText('Team: Northwind · NW · Priority: High')).toBeVisible();
    expect(dialog.getByRole('textbox', { name: 'Title' })).toHaveValue(card.title);
    expect(dialog.getByRole('textbox', { name: 'Description' })).toHaveValue(card.description);
    expect(dialog.getByText(/existing Findings with everyone.*Future edits sync both ways.*agents and the Library/)).toBeVisible();
    await userEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    await closed();
    expect(screen.getByText('No ticket')).toBeVisible();
    expect(screen.getByRole('button', create)).toHaveFocus();
    expect(authFetch).toHaveBeenCalledExactlyOnceWith(url, expect.objectContaining({ method: 'GET' }));
  });

  it.each([true, false])('sends only the approved text, revision and explicit grant once, then refreshes (sync %s)', async started => {
    const refresh = vi.fn();
    let finish!: (response: Response) => void;
    vi.mocked(authFetch).mockResolvedValueOnce(Response.json(preview)).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    render(<WorkItemProperties item={choice} onTicketCreated={refresh} />);
    const dialog = await open();
    const title = await dialog.findByRole('textbox', { name: 'Title' });
    fireEvent.change(title, { target: { value: 'a'.repeat(256) } });
    expect(dialog.getByRole('button', create)).toBeDisabled();
    fireEvent.change(title, { target: { value: 'Edited\u2028title' } });
    expect(title).toHaveValue('Edited title');
    fireEvent.change(dialog.getByRole('textbox', { name: 'Description' }), { target: { value: 'Edited description' } });
    await userEvent.click(dialog.getByRole('button', create));
    expect(dialog.getByRole('button', create)).toBeDisabled();
    expect(dialog.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    fireEvent.keyDown(title, { key: 'Enter', ctrlKey: true });
    expect(authFetch).toHaveBeenCalledTimes(2);
    expect(authFetch).toHaveBeenLastCalledWith(url, {
      method: 'POST', signal: expect.any(AbortSignal), headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ operation: 'create', revision: preview.revision, title: 'Edited title', description: 'Edited description', sync_findings: true }),
    });
    await act(async () => finish(Response.json({ source, findings_sync_started: started })));
    await closed();
    expect(refresh).toHaveBeenCalledOnce();
    expect(screen.getByRole('link', { name: source.ref })).toBeVisible();
    expect(screen.queryByRole('button', create)).toBeNull();
    expect(Boolean(screen.queryByText(/Check the sync status in Findings/))).toBe(!started);
  });

  it.each([
    ['linear_changed', 'The draft or destination changed.'],
    ['linear_failed', 'Check Linear before trying again.'],
    ['linear_team_missing', 'Check the Linear account and team'],
    ['linear_recovery_required', 'Check the original Linear connection and team'],
  ])('does not reuse a refused preview after %s', async (detail, message) => {
    vi.mocked(authFetch).mockResolvedValueOnce(Response.json(preview)).mockResolvedValueOnce(Response.json({ detail }, { status: 409 }));
    render(<WorkItemProperties item={choice} />);
    const dialog = await open();
    await userEvent.click(dialog.getByRole('button', create));
    expect(await dialog.findByRole('alert')).toHaveTextContent(message);
    expect(dialog.getByRole('button', create)).toBeDisabled();
    expect(dialog.getByRole('button', { name: 'Cancel' })).toBeEnabled();
    expect(authFetch).toHaveBeenCalledTimes(2);
  });

  it('keeps a refused edit for correction and refuses a malformed replacement preview', async () => {
    vi.mocked(authFetch).mockResolvedValueOnce(Response.json(preview))
      .mockResolvedValueOnce(Response.json({ detail: 'linear_text_refused' }, { status: 422 }))
      .mockResolvedValueOnce(Response.json({ ...preview, card: { ...card, team: '' } }));
    render(<WorkItemProperties item={choice} />);
    const dialog = await open();
    await userEvent.click(dialog.getByRole('button', create));
    expect(await dialog.findByRole('alert')).toHaveTextContent('Cowork can’t send this text to Linear');
    fireEvent.change(dialog.getByRole('textbox', { name: 'Title' }), { target: { value: 'Safe edit' } });
    expect(dialog.getByRole('button', create)).toBeEnabled();
    await userEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    await closed();
    const reopened = await open();
    expect(await reopened.findByRole('alert')).toHaveTextContent('Cowork couldn’t load the ticket preview');
    expect(reopened.queryByRole('button', create)).toBeNull();
  });
});

describe("the work item page's Properties card", () => {
  it('shows its rows in order, with the priority mark, the due day, the kind and project, and None yet for what is missing', () => {
    const { container } = render(<WorkItemProperties item={workItem(4, { priority: 1, due: '2026-12-11', work_kind: 'feature',
      branch: 'feat/add-retry-sync-job', sources: [{ provider: 'linear', ref: 'NW-128', url: 'https://linear.app/northwind/issue/NW-128' }] })}
      projectName="general" />);
    expect(Array.from(container.querySelectorAll('dt'), term => term.textContent))
      .toEqual(['Priority', 'Due', 'Kind', 'Mode', 'Branch', 'PR', 'Ticket', 'Created']);
    const priority = screen.getByRole('button', { name: 'Priority: Urgent' });
    expect(priority.querySelector('.factory-work-priority')).toHaveAttribute('data-priority', '1');
    expect(screen.getByRole('button', { name: 'Due: Dec 11' })).toBeVisible();
    expect(screen.getByText('Feature · general')).toBeVisible();
    expect(screen.getByText('Manual')).toBeVisible();
    expect(screen.getByText('feat/add-retry-sync-job').tagName).toBe('CODE');
    expect(screen.getByText('None yet')).toBeVisible();
    expect(screen.getByRole('link', { name: 'NW-128' })).toBeVisible();
  });

  it('shows each repository in work item order, switching from its base to the work branch only where created', () => {
    const item = workItem(4, { branch: 'feature/batch', repositories: null });
    const { rerender } = render(<WorkItemProperties item={item} />);
    expect(screen.queryByText('Repositories')).toBeNull();
    const queue = { resource_id: 'q', repo: 'orchard/queue', base_branch: 'stable', branch_created_at: null, tier_key: null };
    const api = { resource_id: 'a', repo: 'orchard/api', base_branch: 'main', branch_created_at: null, tier_key: null };
    rerender(<WorkItemProperties item={{ ...item, repositories: [queue, api] }} />);
    expect(propertyLines('Repositories')).toEqual(['queue from stable', 'api from main']);
    rerender(<WorkItemProperties item={{ ...item, repositories: [queue, { ...api, branch_created_at: new Date(NOW).toISOString() }] }} />);
    expect(propertyLines('Repositories')).toEqual(['queue from stable', 'api on feature/batch']);
    expect(screen.getByText('Branch').nextElementSibling).toHaveTextContent(/^feature\/batch$/);
    expect(screen.getByText('PR').nextElementSibling).toHaveTextContent(/^None yet$/);
    expect(fetchProject).not.toHaveBeenCalled();
  });

  it('keeps the owner for matching names and lists each part branch only under the repositories it uses', () => {
    const part = (label: string, repository_ids: string[], branch: string | null): InboxWorkItem['parts'][number] => ({
      label, repository_ids, branch, behavior: label, low_hours: 1, high_hours: 2, session_id: null,
      ticket_ref: null, state: branch ? 'running' : 'proposed', agent_step: null, failure: null,
    });
    const base = { base_branch: 'main', branch_created_at: new Date(NOW).toISOString(), tier_key: null };
    render(<WorkItemProperties item={workItem(4, {
      branch: 'feature/batch', repositories: [
        { ...base, resource_id: 'a', repo: 'orchard/api' },
        { ...base, resource_id: 'b', repo: 'brook/api' },
      ],
      parts: [part('B', ['b'], 'batch/b'), part('C', ['a', 'b'], 'batch/c'), part('D', ['a'], null), part('E', ['other'], 'batch/e')],
    })} />);
    expect(propertyLines('Repositories')).toEqual([
      'orchard/api on feature/batch', 'Part C on batch/c',
      'brook/api on feature/batch', 'Part B on batch/b', 'Part C on batch/c',
    ]);
  });

  it('links each PR with its own state and CI, shortening only names unique in the project', async () => {
    const resource = (id: string, repository: string): RepositoryResource => ({
      kind: 'repository', id, repository, name: id, checkout_strategy: 'worktree', commands: [],
    });
    fetchProject.mockResolvedValue({ resources: [
      resource('a', 'orchard/api'), resource('b', 'brook/api'), resource('q', 'Orchard/Queue'),
    ] });
    const pr = { branch: 'feature/batch', session_id: 'build', linked_by: 'branch' as const, merge_after: [] };
    render(<WorkItemProperties item={workItem(4, {
      project_id: 'orchard',
      repositories: [{ resource_id: 'm', repo: 'maple/tools', base_branch: 'main', branch_created_at: null, tier_key: null }],
      prs: [
        { ...pr, repo: 'orchard/queue', number: 37, state: 'open', ci: 'passing' },
        { ...pr, repo: 'brook/api', number: 37, state: 'draft', ci: 'pending' },
        { ...pr, repo: 'maple/tools', number: 9, state: 'closed', ci: 'failing' },
      ],
    })} />);
    expect(await screen.findByRole('link', { name: 'queue#37' })).toHaveAttribute('href', 'https://github.com/orchard/queue/pull/37');
    expect(fetchProject).toHaveBeenCalledWith('orchard');
    expect(screen.getByRole('link', { name: 'brook/api#37' })).toHaveAttribute('href', 'https://github.com/brook/api/pull/37');
    expect(screen.getByRole('link', { name: 'maple/tools#9' })).toHaveAttribute('href', 'https://github.com/maple/tools/pull/9');
    expect(propertyLines('PR')).toEqual([
      'queue#37 · open · CI passing', 'brook/api#37 · draft · CI pending', 'maple/tools#9 · closed · CI failing',
    ]);
    expect(propertyLines('Repositories')).toEqual(['tools from main']);
  });

  it('keeps the full PR link when the project read fails and leaves invalid repository paths as text', async () => {
    fetchProject.mockRejectedValue(new Error('Project unavailable'));
    const pr: InboxWorkItem['prs'][number] = {
      repo: 'orchard/queue', number: 37, branch: 'feature/batch', session_id: 'build', linked_by: 'user', merge_after: [], state: 'merged', ci: 'none',
    };
    await act(async () => {
      render(<WorkItemProperties item={workItem(4, { repositories: null, prs: [pr, { ...pr, repo: 'orchard/..' }] })} />);
    });
    expect(fetchProject).toHaveBeenCalled();
    expect(screen.getByRole('link')).toHaveAttribute('href', 'https://github.com/orchard/queue/pull/37');
    expect(propertyLines('PR')).toEqual(['orchard/queue#37 · merged · CI none', 'orchard/..#37 · merged · CI none']);
    expect(screen.queryByText('Repositories')).toBeNull();
  });

  it('keeps Priority and Due as editors with their empty words, and Kind as Change before the project with no kind of work', () => {
    render(<WorkItemProperties item={workItem(4, { priority: 0, due: null, flow_step: 'start_work', work_kind: null, work_kind_fixed: false })} projectName="general" />);
    const priority = screen.getByRole('button', { name: 'Priority: No priority' });
    expect(priority.querySelector('.factory-work-priority')).toHaveAttribute('data-priority', '0');
    expect(screen.getByRole('button', { name: 'Due: Set due date' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Kind: Change' })).toBeVisible();
    expect(screen.getByText('· general')).toBeVisible();
  });

  it("shows Plan's pick of kind as Kind's editor, with the project after it", () => {
    render(<WorkItemProperties item={workItem(4, { flow_step: 'start_work', work_kind: 'feature', work_kind_fixed: false })} projectName="general" />);
    expect(screen.getByRole('button', { name: 'Kind: Feature, picked by Plan' })).toBeVisible();
    expect(screen.getByText('· general')).toBeVisible();
  });

  it("takes a Linear ticket over a GitHub issue, and never shows a pull request as the ticket", () => {
    const pr = { provider: 'github' as const, ref: 'northwind/app#2', url: 'https://github.com/northwind/app/pull/2' };
    const issue = { provider: 'github' as const, ref: 'northwind/app#7', url: 'https://github.com/northwind/app/issues/7' };
    const { container, rerender } = render(<WorkItemProperties item={workItem(4, { sources: [pr] })} />);
    const ticketRow = () => Array.from(container.querySelectorAll('dt')).find(term => term.textContent === 'Ticket')?.nextElementSibling;
    expect(ticketRow()).toHaveTextContent('None yet');
    rerender(<WorkItemProperties item={workItem(4, { sources: [pr, issue] })} />);
    expect(screen.getByRole('link', { name: 'northwind/app#7' })).toBeVisible();
  });

  it('says who created the work item, you or the agent that captured it, and when, with the full date on hover', () => {
    const start = agent('start', workItemUuid(4), { name: 'Start work', flow_agent: 'start_work' });
    const { rerender } = render(<WorkItemProperties item={workItem(4, { created_at: new Date(NOW).toISOString() })} />);
    const created = screen.getByText(/, by you$/);
    expect(created).toBeVisible();
    expect(created).toHaveTextContent(/^today, 12:00\sPM, by you$/);
    expect(created.getAttribute('title')).toMatch(/^Friday, December 4, 2026(?:,| at) 12:00\sPM$/);
    rerender(<WorkItemProperties item={workItem(4, { created_at: new Date(NOW).toISOString() })} creator={start} />);
    expect(screen.getByText(/, by Plan$/)).toBeVisible();
  });

  it('opens the editor the page asks for, once', async () => {
    const handled = vi.fn();
    const { rerender } = render(<WorkItemProperties item={workItem(4, { due: null })} request="due" onRequestHandled={handled} />);
    await waitFor(() => expect(calendarDay('Friday, December 4, 2026')).toHaveFocus());
    expect(calendar()).toBeVisible();
    expect(handled).toHaveBeenCalledOnce();
    rerender(<WorkItemProperties item={workItem(4, { due: null })} request="priority" onRequestHandled={handled} />);
    expect(await screen.findAllByRole('menuitemradio')).toHaveLength(5);
  });

  it("sets this work item's priority from its menu, and retries a failed write", async () => {
    const user = userEvent.setup();
    vi.mocked(patchWorkItem).mockRejectedValueOnce(new Error('Failed to save'));
    render(<WorkItemProperties item={workItem(4, { title: 'Fix login', priority: 1 })} />);
    await user.click(screen.getByRole('button', { name: 'Priority: Urgent' }));
    const items = await screen.findAllByRole('menuitemradio');
    expect(items.map(item => item.textContent)).toEqual(['!Urgent1', 'High2', 'Medium3', 'Low4', '···No priority0']);
    expect(items.map(item => item.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false', 'false', 'false']);
    await user.click(screen.getByRole('menuitemradio', { name: /^High/ }));
    expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith(workItemUuid(4), { priority: 2 });
    expect(await screen.findByRole('alert')).toHaveTextContent('Priority · Couldn’t update Fix login.');
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(patchWorkItem).toHaveBeenLastCalledWith(workItemUuid(4), { priority: 2 });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('offers no Retry for a write the sidecar refuses, which a later try would meet the same way', async () => {
    const user = userEvent.setup();
    vi.mocked(patchWorkItem).mockRejectedValueOnce(new WorkItemPatchError(409, 'invalid_transition', null, 'invalid_transition'));
    render(<WorkItemProperties item={workItem(4, { title: 'Fix login', priority: 1 })} />);
    await user.click(screen.getByRole('button', { name: 'Priority: Urgent' }));
    await user.click(await screen.findByRole('menuitemradio', { name: /^High/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Priority · Couldn’t update Fix login.');
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it("picks a level with its digit while the Priority menu is open, and only then", async () => {
    const user = userEvent.setup();
    render(<WorkItemProperties item={workItem(4, { priority: 1 })} />);
    await user.keyboard('3');
    expect(patchWorkItem).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Priority: Urgent' }));
    await screen.findAllByRole('menuitemradio');
    await user.keyboard('{Meta>}1{/Meta}');
    expect(patchWorkItem).not.toHaveBeenCalled();
    await user.keyboard('0');
    expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith(workItemUuid(4), { priority: 0 });
    expect(screen.queryByRole('menuitemradio')).toBeNull();
    await user.keyboard('2');
    expect(patchWorkItem).toHaveBeenCalledOnce();
  });
});

/* The card on a page whose D asks for the Due editor, as WorkItemPage's
   `edit` does, with the Factory's key host listening. */
function OnPage({ item }: { item: InboxWorkItem }) {
  const [request, setRequest] = useState<PropertyRequest | null>(null);
  const actions = useMemo<WorkItemActions>(() => ({ due: () => setRequest('due') }), []);
  const state = snapshot({ work_items: [item] });
  const inbox = { view: { kind: 'item' as const, id: item.id }, latest: buildEntries(state), load: { snapshot: state } };
  return <WorkItemActionsProvider value={actions}>
    <div data-factory-key-view="">
      <WorkItemProperties item={item} request={request} onRequestHandled={() => setRequest(null)} />
    </div>
    <FactoryKeysHost pageVisible inbox={inbox} />
  </WorkItemActionsProvider>;
}

/* The system locale the calendar reads its region from (systemLocale). */
const resolvedOptions = Intl.DateTimeFormat.prototype.resolvedOptions;
function onSystem(locale: string) {
  vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockImplementation(function (this: Intl.DateTimeFormat) {
    return { ...resolvedOptions.call(this), locale };
  });
}

/* NOW is Friday 4 December 2026. */
describe("the Due row's calendar", () => {
  beforeEach(() => onSystem('en-US'));
  afterEach(() => vi.restoreAllMocks());

  it('opens under the row on a click, pressed, on the due date\'s month with focus on the due date', async () => {
    const user = userEvent.setup();
    render(<WorkItemProperties item={workItem(4, { due: '2026-12-18' })} />);
    const due = screen.getByRole('button', { name: 'Due: Dec 18' });
    expect(due).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('dialog')).toBeNull();
    await user.click(due);
    expect(within(calendar()).getByRole('grid')).toHaveAccessibleName('December 2026');
    expect(due).toHaveAttribute('aria-expanded', 'true');
    expect(due).toHaveAttribute('data-popup-open');
    expect(due).toHaveClass('factory-wi-props__edit', 'data-[popup-open]:!bg-surface-2');
    await waitFor(() => expect(calendarDay('Friday, December 18, 2026')).toHaveFocus());
    expect(calendarDay('Friday, December 18, 2026').closest('[role="gridcell"]')).toHaveAttribute('aria-selected', 'true');
    expect(calendarDay('Friday, December 4, 2026')).toHaveAttribute('aria-current', 'date');
    expect(patchWorkItem).not.toHaveBeenCalled();
  });

  it('opens from D, on today with no due date set, and leaves a D inside it alone', async () => {
    const user = userEvent.setup();
    render(<OnPage item={workItem(4, { due: null })} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    await user.keyboard('d');
    expect(screen.getByRole('button', { name: 'Due: Set due date' })).toHaveAttribute('aria-expanded', 'true');
    await waitFor(() => expect(calendarDay('Friday, December 4, 2026')).toHaveFocus());
    expect(within(calendar()).queryAllByRole('gridcell').some(cell => cell.getAttribute('aria-selected') === 'true')).toBe(false);
    await user.keyboard('d');
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(calendarDay('Friday, December 4, 2026')).toHaveFocus();
    expect(patchWorkItem).not.toHaveBeenCalled();
  });

  it.each([['Today', '2026-12-04'], ['Tomorrow', '2026-12-05'], ['In a week', '2026-12-11']])(
    'saves %s as %s and closes', async (name, day) => {
      const user = userEvent.setup();
      render(<WorkItemProperties item={workItem(4, { due: '2026-12-18' })} />);
      await user.click(screen.getByRole('button', { name: 'Due: Dec 18' }));
      await user.click(within(calendar()).getByRole('button', { name }));
      expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith(workItemUuid(4), { due: day });
      await closed();
    });

  it("saves a picked day as the work item's due date, by a click or with Enter, and retries a failed save", async () => {
    const user = userEvent.setup();
    vi.mocked(patchWorkItem).mockRejectedValueOnce(new Error('Failed to save'));
    render(<WorkItemProperties item={workItem(4, { title: 'Fix login', due: null })} />);
    const due = screen.getByRole('button', { name: 'Due: Set due date' });
    await user.click(due);
    await user.click(calendarDay('Wednesday, December 23, 2026'));
    expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith(workItemUuid(4), { due: '2026-12-23' });
    await closed();
    expect(await screen.findByRole('alert')).toHaveTextContent('Due · Couldn’t update Fix login.');
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(patchWorkItem).toHaveBeenLastCalledWith(workItemUuid(4), { due: '2026-12-23' });
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    await user.click(due);
    await waitFor(() => expect(calendarDay('Friday, December 4, 2026')).toHaveFocus());
    await user.keyboard('{ArrowRight}{ArrowDown}{Enter}');
    expect(patchWorkItem).toHaveBeenLastCalledWith(workItemUuid(4), { due: '2026-12-12' });
    await closed();
    await user.click(due);
    await user.click(calendarDay('Saturday, January 2, 2027'));
    expect(patchWorkItem).toHaveBeenLastCalledWith(workItemUuid(4), { due: '2027-01-02' });
    expect(patchWorkItem).toHaveBeenCalledTimes(4);
  });

  it('clears the due date with No due date, and holds the row while the save runs', async () => {
    const user = userEvent.setup();
    let finish = () => {};
    vi.mocked(patchWorkItem).mockReturnValueOnce(new Promise(resolve => { finish = () => resolve(answeredWorkItem(4, { due: null })); }));
    render(<WorkItemProperties item={workItem(4, { due: '2026-12-18' })} />);
    const due = screen.getByRole('button', { name: 'Due: Dec 18' });
    await user.click(due);
    await user.click(within(calendar()).getByRole('button', { name: 'No due date' }));
    expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith(workItemUuid(4), { due: null });
    await closed();
    expect(due).toBeDisabled();
    await act(async () => finish());
    expect(due).toBeEnabled();
  });

  it('closes on Escape with nothing saved, and gives focus back to the Due row', async () => {
    const user = userEvent.setup();
    render(<WorkItemProperties item={workItem(4, { due: '2026-12-18' })} />);
    const due = screen.getByRole('button', { name: 'Due: Dec 18' });
    await user.click(due);
    await waitFor(() => expect(calendarDay('Friday, December 18, 2026')).toHaveFocus());
    await user.keyboard('{ArrowRight}{PageDown}{Escape}');
    await closed();
    expect(due).toHaveFocus();
    expect(due).toHaveAttribute('aria-expanded', 'false');
    expect(patchWorkItem).not.toHaveBeenCalled();
    await user.click(due);
    expect(within(calendar()).getByRole('grid')).toHaveAccessibleName('December 2026');
  });

  it('closes on a press anywhere outside it with nothing saved', async () => {
    const user = userEvent.setup();
    render(<WorkItemProperties item={workItem(4, { due: '2026-12-18' })} />);
    await user.click(screen.getByRole('button', { name: 'Due: Dec 18' }));
    await user.pointer({ keys: '[MouseLeft]', target: screen.getByTestId('factory-due-outside') });
    await closed();
    expect(screen.queryByTestId('factory-due-outside')).toBeNull();
    expect(patchWorkItem).not.toHaveBeenCalled();
  });

  it("starts the week on the system region's first day: Sunday in the US, Monday in the UK", async () => {
    const user = userEvent.setup();
    const weekdays = () => within(calendar()).getAllByRole('columnheader').map(header => header.getAttribute('aria-label'));
    const { unmount } = render(<WorkItemProperties item={workItem(4, { due: '2026-12-18' })} />);
    await user.click(screen.getByRole('button', { name: 'Due: Dec 18' }));
    expect(weekdays()).toEqual(['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']);
    unmount();
    onSystem('en-GB');
    render(<WorkItemProperties item={workItem(4, { due: '2026-12-18' })} />);
    await user.click(screen.getByRole('button', { name: 'Due: Dec 18' }));
    expect(weekdays()).toEqual(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']);
    expect(within(within(calendar()).getByRole('grid')).getAllByRole('button')[0]).toHaveAccessibleName('Monday, November 30, 2026');
  });
});
