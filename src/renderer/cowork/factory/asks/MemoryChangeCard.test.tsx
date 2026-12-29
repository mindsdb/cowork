import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { authFetch } from '../../api';
import { ask } from '../inbox/inboxFixtures';
import { MemoryChangeCard } from './MemoryChangeCard';
import type { MemoryChange } from './types';

vi.mock('../../api', () => ({ authFetch: vi.fn(), BASE: 'http://localhost/api/v1' }));
afterEach(() => vi.resetAllMocks());

const body: MemoryChange = { slot: 'rules', scope: 'project', external_version_id: '2', diff: 'short preview',
  initial_snapshot: true, suspected_writer: 'Build' };
const row = { ...ask('outside/1', { kind: 'memory_change' }), memory_change: body };
const props = () => ({ ask: row, onAnswer: vi.fn(), refresh: vi.fn() });
const button = (name: string) => screen.getByRole('button', { name });

it('shows the author and initial snapshot, and sends only the chosen version and decision', () => {
  const view = props();
  render(<MemoryChangeCard {...view} />);
  expect(screen.getByRole('heading')).toHaveTextContent('Your rules changed outside Cowork');
  expect(screen.getByText(/Build may have edited/)).toBeVisible();
  expect(screen.getByText(/initial snapshot/i)).toBeVisible();
  fireEvent.click(button('Revert'));
  expect(view.onAnswer).toHaveBeenCalledWith(row.ask_id, { decision: 'revert', external_version_id: '2' });
});

it('shows Keep alone for a managed slot', () => {
  const view = props();
  render(<MemoryChangeCard {...view} ask={{ ...row, memory_change: { ...body, scope: 'managed' } }} />);
  expect(screen.queryByRole('button', { name: 'Revert' })).toBeNull();
  fireEvent.click(button('Keep'));
  expect(view.onAnswer).toHaveBeenCalledWith(row.ask_id, { decision: 'keep', external_version_id: '2' });
});

it.each([
  ['coding', 'Your coding standards changed outside Cowork', /Build may have edited your coding standards/],
  ['writing', 'Your writing register changed outside Cowork', /Build may have edited your writing register/],
  ['review', 'Your review rules changed outside Cowork', /Build may have edited your review rules/],
] as const)('names a %s standard as a standard, and Keep and Revert still answer', async (slot, heading, message) => {
  const view = props();
  const change: MemoryChange = { ...body, slot, scope: 'standards' };
  render(<MemoryChangeCard {...view} ask={{ ...row, memory_change: change }} />);
  expect(screen.getByRole('heading')).toHaveTextContent(heading);
  expect(screen.getByText(message)).toBeVisible();
  fireEvent.click(button('Revert'));
  expect(view.onAnswer).toHaveBeenLastCalledWith(row.ask_id, { decision: 'revert', external_version_id: '2' });
  await waitFor(() => expect(button('Keep')).toBeEnabled());
  fireEvent.click(button('Keep'));
  expect(view.onAnswer).toHaveBeenLastCalledWith(row.ask_id, { decision: 'keep', external_version_id: '2' });
});

it('names the repository for an outside edit of its facts, and offers Revert', () => {
  const view = props();
  render(<MemoryChangeCard {...view} ask={{ ...row, memory_change: {
    ...body, slot: 'lessons', scope: 'repository', repo: 'github.com/mindsdb/cowork-server', suspected_writer: null,
  } }} />);
  expect(screen.getByRole('heading')).toHaveTextContent('Facts about cowork-server changed outside Cowork');
  expect(screen.getByText(/A program on this computer edited what agents learned about this repository/)).toBeVisible();
  fireEvent.click(button('Revert'));
  expect(view.onAnswer).toHaveBeenCalledWith(row.ask_id, { decision: 'revert', external_version_id: '2' });
});

it('names the owner when a listed repository shares the name, and titles the heading with the full key', () => {
  const change: MemoryChange = { ...body, slot: 'lessons', scope: 'repository', repo: 'github.com/alice/cowork-server' };
  const alone = render(<MemoryChangeCard {...props()} ask={{ ...row, memory_change: change }} />);
  expect(screen.getByRole('heading')).toHaveTextContent('Facts about cowork-server changed outside Cowork');
  expect(screen.getByRole('heading')).toHaveAttribute('title', 'github.com/alice/cowork-server');
  alone.unmount();
  render(<MemoryChangeCard {...props()} ask={{ ...row, memory_change: change }}
    repositoryKeys={['github.com/mindsdb/cowork-server', 'github.com/alice/cowork-server']} />);
  expect(screen.getByRole('heading')).toHaveTextContent('Facts about alice/cowork-server changed outside Cowork');
  expect(screen.getByRole('article', { name: 'Facts about alice/cowork-server changed outside Cowork' })).toBeVisible();
});

it('preserves the expanded diff and discards a late read of a superseded edit', async () => {
  let finishFirst!: (value: Response) => void;
  vi.mocked(authFetch).mockImplementationOnce(() => new Promise(resolve => { finishFirst = resolve; }))
    .mockResolvedValueOnce(Response.json({ external_version_id: '3', diff: '+latest line' }));
  const view = props();
  const tree = render(<MemoryChangeCard {...view} />);
  fireEvent.click(button('See the change'));
  await waitFor(() => expect(authFetch).toHaveBeenCalledWith(
    expect.stringContaining('memory-change/diff?id_encoding=base64url&external_version_id=2'), expect.anything()));
  expect(button('Keep')).toBeDisabled();
  tree.rerender(<MemoryChangeCard {...view} ask={{ ...row, memory_change: { ...body, external_version_id: '3' } }} />);
  expect(await screen.findByText('+latest line')).toBeVisible();
  await act(async () => finishFirst(Response.json({ external_version_id: '2', diff: '+old line' })));
  expect(screen.queryByText('+old line')).toBeNull();
  expect(screen.queryByText('short preview')).toBeNull();
  fireEvent.click(button('Keep'));
  expect(view.onAnswer).toHaveBeenCalledWith(row.ask_id, { decision: 'keep', external_version_id: '3' });
});

it('refreshes an obsolete diff and leaves its old actions disabled even after collapsing', async () => {
  vi.mocked(authFetch).mockResolvedValue(new Response(null, { status: 409 }));
  const view = props();
  render(<MemoryChangeCard {...view} />);
  fireEvent.click(button('See the change'));
  expect(await screen.findByRole('alert')).toHaveTextContent(/changed again/i);
  expect(view.refresh).toHaveBeenCalledOnce();
  fireEvent.click(button('Hide the change'));
  expect(button('Keep')).toBeDisabled();
  expect(button('Revert')).toBeDisabled();
});

it('requires a fresh click on the new version after a refused answer', async () => {
  const view = props();
  view.onAnswer.mockRejectedValueOnce(Object.assign(new Error(), { status: 409, detail: 'memory_change_updated' }));
  const tree = render(<MemoryChangeCard {...view} />);
  fireEvent.click(button('Keep'));
  expect(await screen.findByRole('alert')).toHaveTextContent(/changed again/i);
  expect(button('Keep')).toBeDisabled();
  tree.rerender(<MemoryChangeCard {...view} ask={{ ...row, memory_change: { ...body, external_version_id: '3' } }} />);
  expect(button('Keep')).toBeEnabled();
  expect(view.onAnswer).toHaveBeenCalledTimes(1);
  fireEvent.click(button('Keep'));
  expect(view.onAnswer).toHaveBeenLastCalledWith(row.ask_id, { decision: 'keep', external_version_id: '3' });
});

it('allows a decision when the complete diff is empty', async () => {
  vi.mocked(authFetch).mockResolvedValueOnce(Response.json({ external_version_id: '2', diff: '' }));
  const view = props();
  render(<MemoryChangeCard {...view} />);
  fireEvent.click(button('See the change'));
  expect(await screen.findByText(/matches the comparison version/i)).toBeVisible();
  expect(button('Revert')).toBeEnabled();
});

it('breaks the diff at every line ending the sidecar keeps, so CR-only lines stay apart', async () => {
  const diff = '@@ -1,2 +1,2 @@\n-first\r\\ Line ending: CR\n-second\u2028+first\n';
  vi.mocked(authFetch).mockResolvedValueOnce(Response.json({ external_version_id: '2', diff }));
  render(<MemoryChangeCard {...props()} />);
  fireEvent.click(button('See the change'));
  const shown = await screen.findByText(/Line ending: CR/);
  expect(shown.textContent).toBe('@@ -1,2 +1,2 @@\n-first\n\\ Line ending: CR\n-second\n+first\n');
});

it('offers the journaled Revert retry and Keep after remount', async () => {
  const view = props();
  render(<MemoryChangeCard {...view} ask={{ ...row, memory_change: { ...body, revert_pending: true } }} />);
  expect(screen.queryByRole('button', { name: 'Revert' })).toBeNull();
  fireEvent.click(button('Retry Revert'));
  expect(view.onAnswer).toHaveBeenCalledWith(row.ask_id, { decision: 'revert', external_version_id: '2' });
  await waitFor(() => expect(button('Keep')).toBeEnabled());
  view.onAnswer.mockRejectedValueOnce(Object.assign(new Error(), { status: 409, detail: 'memory_publication_pending' }));
  fireEvent.click(button('Keep'));
  expect(view.onAnswer).toHaveBeenLastCalledWith(row.ask_id, { decision: 'keep', external_version_id: '2' });
  expect(await screen.findByRole('alert')).toHaveTextContent('The Revert already changed the file. Retry Revert to finish it.');
});

it('says when the outside edit removed the file', () => {
  render(<MemoryChangeCard {...props()} ask={{ ...row, memory_change: { ...body, removed: true } }} />);
  expect(screen.getByText('The file was removed.')).toBeVisible();
});

it('explains a file the sidecar could not read', async () => {
  const view = props();
  view.onAnswer.mockRejectedValueOnce(Object.assign(new Error(), { status: 409, detail: 'memory_slot_unavailable' }));
  render(<MemoryChangeCard {...view} />);
  fireEvent.click(button('Keep'));
  expect(await screen.findByRole('alert')).toHaveTextContent(/file could not be read/i);
});
