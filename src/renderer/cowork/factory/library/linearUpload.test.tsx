import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { authFetch } from '../../api';
import type { LinearTarget, PageSyncState, UploadPreview } from '../../../../shared/library-linear';
import { resetFactoryVersionStoreForTests } from '../useFactoryVersion';
import { LibraryPage } from './LibraryPage';
import { emptyTrayAnswer } from './trayFixtures';
import { useLinearClash } from './FindingsSync';
import { PageLinearSync, usePageLinearSync } from './PageLinearSync';
import { UploadLinearDialog } from './UploadLinearDialog';
import type { PageSummary } from './pages';

vi.mock('../../api', async original => ({ ...await original<typeof import('../../api')>(), authFetch: vi.fn(), BASE: 'http://localhost/api/v1' }));
const page: PageSummary = { page_id: 'page', project_id: 'proj', project_name: null, work_item_id: null, work_item_title: null,
  writer_session_id: null, writer_flow_agent: null, kind: 'source', read_at: null, asked: null, trashed_at: null,
  file_missing: false, head_version: 0, updated_at: '2026-12-20T10:00:00Z', path: 'notes/design.md', title: 'Design' };
const issue: LinearTarget = { kind: 'issue', id: 'i1', ref: 'i1', url: 'https://linear.app/example/issue/NW-131', label: 'NW-131 Login' };
const project: LinearTarget = { kind: 'project', id: 'p2', ref: 'p2', url: 'https://linear.app/example/project/login', label: 'Login project' };
function preview(target: LinearTarget): UploadPreview {
  return { page_id: 'page', title: 'Design', version: 1, image_names: ['diagram.png'], image_count: 1, image_digest: 'abc',
    destination: { ...target, owner_user_id: 'me', page_id: 'page', project_id: 'proj', connection: 'linear',
      team: 'NW', workspace_id: 'w1', viewer_id: 'v1' } };
}
const local: PageSyncState = { page_id: 'page', state: 'local', destination: null, document_url: null, last_synced_at: null,
  error: null, common_version: null, conflict_version: null };
const linked: PageSyncState = { ...local, state: 'synced', destination: preview(issue).destination, common_version: 1,
  document_url: 'https://linear.app/example/document/design-1234' };

function serve({ status = local, refused = false, confirmation }: {
  status?: PageSyncState; refused?: boolean; confirmation?: Promise<Response>;
} = {}) {
  const confirms: unknown[] = [];
  const resolves: unknown[] = [];
  const retried = vi.fn();
  vi.mocked(authFetch).mockImplementation(async (url, options) => {
    const route = new URL(url).pathname.split('/').at(-1);
    switch (route) {
      case 'version': return Response.json({ factory_api_version: '0123456789ab', factory_api_markers: ['library-linear-upload'] });
      case 'linear-sync': return Response.json(status);
      case 'targets': return Response.json({ targets: [issue, project] });
      case 'preview': return Response.json(preview(JSON.parse(String(options?.body)).kind === 'issue' ? issue : project));
      case 'confirm':
        confirms.push(JSON.parse(String(options?.body)));
        if (confirmation) return confirmation;
        return refused ? Response.json({ detail: 'preview_changed' }, { status: 409 })
          : Response.json({ ...linked, destination: JSON.parse(String(options?.body)).preview.destination });
      case 'resolve':
        resolves.push(JSON.parse(String(options?.body)));
        status = linked;
        return Response.json(status);
      case 'retry': retried(); status = linked; return Response.json(status);
      case '2': case '3': return Response.json({ page_id: 'page', version: Number(route), body_markdown: 'Version ' + route });
      default: throw Error('Unexpected request ' + String(url));
    }
  });
  return { confirms, resolves, retried };
}

function Reader({ version }: { version: number }) {
  const sync = usePageLinearSync('page', version, true, true, true);
  const clash = useLinearClash('page', sync.state, sync.busy, action => void sync.act(action));
  return <><PageLinearSync sync={sync} connected />{clash.notice}
    {clash.annotations.map(row => <div key={row.from}>{row.render(null)}</div>)}</>;
}

beforeEach(() => {
  resetFactoryVersionStoreForTests();
  vi.mocked(authFetch).mockClear();
});

it.each([issue, project])('confirms exactly the preview for a $kind, including the images and consent for later edits', async target => {
  const user = userEvent.setup();
  const { confirms } = serve();
  const onLinked = vi.fn();
  render(<UploadLinearDialog page={page} onClose={vi.fn()} onLinked={onLinked} />);
  const submit = screen.getByRole('button', { name: 'Upload' });
  expect(submit).toBeDisabled();
  await user.click(await screen.findByRole('button', { name: new RegExp(target.label) }));
  expect(await screen.findByText('diagram.png')).toBeVisible();
  expect(screen.getByText(/Later edits sync both ways/)).toBeVisible();
  expect(confirms).toEqual([]);
  await user.click(submit);
  expect(confirms).toEqual([{ preview: preview(target) }]);
  expect(onLinked).toHaveBeenCalledOnce();
});

it('invalidates an old preview when searching, cancels without a write, and never republishes on a stale rejection', async () => {
  const user = userEvent.setup();
  const { confirms } = serve({ refused: true });
  const close = vi.fn(), linkedPage = vi.fn();
  render(<UploadLinearDialog page={page} onClose={close} onLinked={linkedPage} />);
  await user.click(await screen.findByRole('button', { name: /NW-131 Login/ }));
  await screen.findByText('diagram.png');
  await user.type(screen.getByLabelText('A ticket or a project', { selector: 'input' }), 'login');
  const submit = screen.getByRole('button', { name: 'Upload' });
  expect(submit).toBeDisabled();
  await user.click(await screen.findByRole('button', { name: /Login project/ }));
  await screen.findByText('diagram.png');
  await user.click(submit);
  expect(await screen.findByRole('alert')).toHaveTextContent('changed');
  expect(submit).toBeDisabled();
  await user.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Retry' }));
  await screen.findByText('diagram.png');
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(close).toHaveBeenCalledOnce();
  expect(confirms).toHaveLength(1);
  expect(linkedPage).not.toHaveBeenCalled();
});

it('locks the confirmation while it is in flight and asks for a fresh preview when the grant stopped', async () => {
  const user = userEvent.setup();
  let finish!: (value: Response) => void;
  const { confirms } = serve({ confirmation: new Promise<Response>(resolve => { finish = resolve; }) });
  const close = vi.fn(), onLinked = vi.fn();
  render(<UploadLinearDialog page={page} onClose={close} onLinked={onLinked} />);
  await user.click(await screen.findByRole('button', { name: /NW-131 Login/ }));
  await screen.findByText('diagram.png');
  const submit = screen.getByRole('button', { name: 'Upload' });
  await user.click(submit);
  await user.keyboard('{Escape}');
  expect(close).not.toHaveBeenCalled();
  expect(submit).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  await act(async () => finish(Response.json({ ...linked, state: 'stopped' })));
  expect(await screen.findByRole('alert')).toHaveTextContent('changed');
  expect(confirms).toHaveLength(1);
  expect(onLinked).not.toHaveBeenCalled();
});

it('opens an existing grant without searching, previewing, or confirming again', async () => {
  serve({ status: linked });
  const onLinked = vi.fn();
  render(<UploadLinearDialog page={page} onClose={vi.fn()} onLinked={onLinked} />);
  await waitFor(() => expect(onLinked).toHaveBeenCalledOnce());
  expect(vi.mocked(authFetch).mock.calls).toHaveLength(1);
});

it('keeps the document link while disconnected from Linear and retries the same grant', async () => {
  const user = userEvent.setup();
  const { retried } = serve({ status: { ...linked, state: 'unavailable', error: 'linear_connection_missing' } });
  render(<Reader version={1} />);
  const link = await screen.findByRole('link', { name: 'Open in Linear' });
  expect(link).toHaveAttribute('href', linked.document_url);
  const reason = screen.getByText('Linear isn’t connected.');
  const retry = screen.getByRole('button', { name: 'Retry' });
  expect(reason.compareDocumentPosition(retry)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(retry.compareDocumentPosition(link)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  await user.click(retry);
  expect(retried).toHaveBeenCalledOnce();
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('In step'));
});

it.each(['apply', 'discard'] as const)('shows both versions of a clash and binds %s to the displayed pair', async action => {
  const user = userEvent.setup();
  const { resolves } = serve({ status: { ...linked, state: 'conflict', common_version: 3, conflict_version: 2 } });
  render(<Reader version={3} />);
  expect(await screen.findByText('Linear’s version · on the page')).toBeVisible();
  expect(screen.getByText('Your change · kept here')).toBeVisible();
  expect(screen.getByRole('status')).toHaveTextContent('Linear has a newer version');
  await user.click(screen.getByRole('button', { name: action === 'apply' ? 'Apply my change' : 'Discard' }));
  expect(resolves).toEqual([{ action, destination: linked.destination, conflict_version: 2, common_version: 3 }]);
});

it('reads an ordinary page without ever prompting or writing before the user chooses Upload to Linear', async () => {
  serve();
  const { rerender } = render(<Reader version={0} />);
  await waitFor(() => expect(vi.mocked(authFetch).mock.calls.some(([url]) => url.endsWith('/linear-sync'))).toBe(true));
  rerender(<Reader version={1} />);
  await waitFor(() => expect(vi.mocked(authFetch).mock.calls.filter(([url]) => url.endsWith('/linear-sync'))).toHaveLength(2));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByText('On Linear')).toBeNull();
  expect(vi.mocked(authFetch).mock.calls.every(([, options]) => !options?.method || options.method === 'GET')).toBe(true);
});

it('refreshes the open reader when its next status poll sees a version imported from Linear', async () => {
  let head = 1;
  const summary = { ...page, head_version: 1 };
  const opened = { ...summary, version: 1, file_state: 'ok' as const, body_markdown: 'Local copy before the edit.' };
  const remoteText = 'Edited in Linear while the reader stayed open.';
  vi.mocked(authFetch).mockImplementation(async url => {
    const path = new URL(url).pathname;
    if (path.endsWith('/factory/version')) return Response.json({ factory_api_version: '0123456789ab', factory_api_markers: ['library-linear-upload'] });
    if (path.endsWith('/linear-sync')) return Response.json({ ...linked, common_version: head });
    if (path.endsWith('/pages/page')) return Response.json({ ...opened, head_version: head, version: head,
      body_markdown: head === 1 ? opened.body_markdown : remoteText });
    if (path.endsWith('/versions')) return Response.json({ versions: [] });
    return emptyTrayAnswer(url) ?? Response.json({}, { status: 404 });
  });
  // Advance the reader's own poll. No focus event, stream notice, navigation or edit occurs.
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    render(<LibraryPage summary={summary} opened={opened} listed connected onDisplayed={() => {}} onLinkedPage={() => {}}
      onMarkUnread={() => {}} markDisabled={false} markError={null} />);
    expect(await screen.findByText('In step')).toBeVisible();
    expect(screen.getByRole('link', { name: issue.label })).toHaveAttribute('href', issue.url);
    expect(screen.getByText(opened.body_markdown)).toBeVisible();
    head = 2;
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(await screen.findByText(remoteText)).toBeVisible();
    expect(screen.queryByText(opened.body_markdown)).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});
