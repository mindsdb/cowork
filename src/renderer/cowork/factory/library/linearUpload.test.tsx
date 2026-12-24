import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDocumentVisibility, setDocumentVisibility } from '../../../../../tests/helpers/visibility';
import { authFetch } from '../../api';
import type { LinearTarget, PageSyncState, UploadPreview } from '../../../../shared/library-linear';
import { resetFactoryVersionStoreForTests } from '../useFactoryVersion';
import { LibraryPage } from './LibraryPage';
import { emptyTrayAnswer } from './trayFixtures';
import { LinearSyncIndicators, useLinearClash } from './FindingsSync';
import { PageLinearSync, usePageLinearSync } from './PageLinearSync';
import { UploadRefusal, uploadProblem } from './linearUpload';
import { UploadLinearDialog } from './UploadLinearDialog';
import type { PageSummary } from './pages';
import { versionListOf } from './versionListFixtures';

/* The main window's hide and show signal, which the app's visibility joins with the document's own state. */
vi.mock('../../../platform/host', async original => {
  const real = await original<typeof import('../../../platform/host')>();
  return { ...real, host: { ...real.host, onWindowVisibility: () => () => {} } };
});
vi.mock('../../api', async original => ({ ...await original<typeof import('../../api')>(), authFetch: vi.fn(), BASE: 'http://localhost/api/v1' }));
const page: PageSummary = { page_id: 'page', project_id: 'proj', project_name: null, work_item_id: null, work_item_title: null,
  writer_session_id: null, writer_flow_agent: null, kind: 'source', read_at: null, asked: null, trashed_at: null,
  file_missing: false, head_version: 0, updated_at: '2026-12-20T10:00:00Z', path: 'notes/design.md', title: 'Design' };
const issue: LinearTarget = { kind: 'issue', id: 'i1', ref: 'i1', url: 'https://linear.app/example/issue/NW-131', label: 'NW-131 Login' };
const project: LinearTarget = { kind: 'project', id: 'p2', ref: 'p2', url: 'https://linear.app/example/project/login', label: 'Login project' };
function preview(target: LinearTarget): UploadPreview {
  return { page_id: 'page', title: 'Design', version: 1, image_names: ['diagram.png'], image_count: 1, image_digest: 'abc', hidden_comments: 0,
    destination: { ...target, owner_user_id: 'me', page_id: 'page', project_id: 'proj', connection: 'linear',
      team: 'NW', workspace_id: 'w1', viewer_id: 'v1' } };
}
const local: PageSyncState = { page_id: 'page', state: 'local', destination: null, document_url: null, last_synced_at: null,
  error: null, error_image: null, common_version: null, conflict_version: null, conflict_images: false };
const linked: PageSyncState = { ...local, state: 'synced', destination: preview(issue).destination, common_version: 1,
  document_url: 'https://linear.app/example/document/design-1234' };

/** The sidecar, answering each route from `status` unless the test names another answer for it. */
function serve({ status = local, comments = 0, refusals = {}, confirmation, transfer }: {
  status?: PageSyncState; comments?: number; confirmation?: Promise<Response>;
  /** The answer of a retry or a conflict's resolution that is still running. */
  transfer?: Promise<Response>;
  /** The `detail` a route's 409 carries. */
  refusals?: Partial<Record<'linear-sync' | 'targets' | 'preview' | 'confirm' | 'retry' | 'resolve' | 'stop', unknown>>;
} = {}) {
  const sidecar = { status, failing: false, refusals };
  const confirms: unknown[] = [];
  const resolves: unknown[] = [];
  const retried = vi.fn();
  vi.mocked(authFetch).mockImplementation(async (url, options) => {
    const route = new URL(url).pathname.split('/').at(-1) as keyof typeof refusals | 'version' | 'targets' | '2' | '3';
    const payload = options?.body ? JSON.parse(String(options.body)) : null;
    if (route === 'confirm') confirms.push(payload);
    if (route === 'resolve') resolves.push(payload);
    if (route in sidecar.refusals) return Response.json({ detail: sidecar.refusals[route as keyof typeof refusals] }, { status: 409 });
    const settle = (next: PageSyncState) => { sidecar.status = next; return next; };
    const answer = (): object => {
      switch (route) {
        case 'version': return { factory_api_version: '0123456789ab', factory_api_markers: ['library-linear-upload'] };
        case 'linear-sync': return sidecar.failing ? Response.json({}, { status: 500 }) : sidecar.status;
        case 'targets': return { targets: [issue, project] };
        case 'preview': return { ...preview(payload.kind === 'issue' ? issue : project), hidden_comments: comments };
        case 'confirm': return confirmation
          ?? settle({ ...local, state: 'pending', destination: payload.preview.destination });
        case 'resolve': return transfer ?? settle(linked);
        case 'retry': retried(); return transfer ?? settle(linked);
        case 'stop': return settle(local);
        case '2': case '3': return { page_id: 'page', version: Number(route), body_markdown: 'Version ' + route };
        default: throw Error('Unexpected request ' + String(url));
      }
    };
    const body = await answer();
    return body instanceof Response ? body : Response.json(body);
  });
  return { sidecar, confirms, resolves, retried };
}

/** How many times the reader has read the page's sync status. */
function statusReads() {
  return vi.mocked(authFetch).mock.calls.filter(([url]) => url.endsWith('/linear-sync')).length;
}

function Reader({ version }: { version: number }) {
  const sync = usePageLinearSync('page', version, true, true, true);
  const clash = useLinearClash('page', sync.state, sync.busy, action => void sync.act(action));
  return <><PageLinearSync page={page} sync={sync} connected />{clash.notice}
    {clash.annotations.map(row => <div key={row.from}>{row.render(null)}</div>)}</>;
}

beforeEach(() => {
  resetFactoryVersionStoreForTests();
  vi.mocked(authFetch).mockClear();
});

afterEach(() => {
  vi.useRealTimers();
  /* The app's visibility remembers the last state it announced, so each test ends visible. */
  setDocumentVisibility('visible');
  resetDocumentVisibility();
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
  expect(screen.getByText(/Later edits sync both ways, including edits and images from agents\./)).toBeVisible();
  expect(confirms).toEqual([]);
  await user.click(submit);
  expect(confirms).toEqual([{ preview: preview(target) }]);
  expect(onLinked).toHaveBeenCalledOnce();
});

it('invalidates an old preview when searching, cancels without a write, and never republishes on a stale rejection', async () => {
  const user = userEvent.setup();
  const { confirms } = serve({ refusals: { confirm: 'preview_changed' } });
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
  expect(screen.getByRole('status')).toContainElement(reason);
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
  // The page already shows Linear's version, so the two agree until the person decides.
  expect(screen.getByRole('status')).toHaveTextContent('In step');
  await user.click(screen.getByRole('button', { name: action === 'apply' ? 'Apply my change' : 'Discard' }));
  expect(resolves).toEqual([{ action, destination: linked.destination, conflict_version: 2, common_version: 3 }]);
});

it.each([['apply', 'Show the image'], ['discard', 'Keep Linear’s version']])('asks about an image, and names no edit made here, when only Linear changed: %s', async (action, name) => {
  const user = userEvent.setup();
  const { resolves } = serve({ status: { ...linked, state: 'conflict', common_version: 3, conflict_version: 2, conflict_images: true } });
  render(<Reader version={3} />);
  expect(await screen.findByRole('alert')).toHaveTextContent('An edit in Linear may have turned an image into a link.');
  expect(screen.getByRole('group', { name: 'With the image · kept here' })).toBeVisible();
  expect(screen.queryByText(/your change/i)).toBeNull();
  await user.click(screen.getByRole('button', { name }));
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
    if (path.endsWith('/versions')) return Response.json(versionListOf([]));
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

it('takes typing from the start, before the page has answered', async () => {
  const user = userEvent.setup();
  serve();
  render(<UploadLinearDialog page={page} onClose={vi.fn()} onLinked={vi.fn()} />);
  const search = screen.getByLabelText('A ticket or a project', { selector: 'input' });
  await waitFor(() => expect(search).toHaveFocus());
  await user.keyboard('login');
  expect(search).toHaveValue('login');
  await waitFor(() => expect(vi.mocked(authFetch).mock.calls.some(([url]) => url.endsWith('/targets?q=login'))).toBe(true));
});

it('reads the status again when the person types after a failed read', async () => {
  const user = userEvent.setup();
  const { sidecar } = serve();
  sidecar.failing = true;
  render(<UploadLinearDialog page={page} onClose={vi.fn()} onLinked={vi.fn()} />);
  await screen.findByRole('alert');
  sidecar.failing = false;
  await user.type(screen.getByLabelText('A ticket or a project', { selector: 'input' }), 'l');
  expect(await screen.findByRole('button', { name: /NW-131 Login/ })).toBeVisible();
});

it.each([
  [1, 'The page has a hidden comment. It goes to Linear too.'],
  [3, 'The page has 3 hidden comments. They go to Linear too.'],
])('says that %i hidden comments go to Linear', async (comments, line) => {
  const user = userEvent.setup();
  serve({ comments });
  render(<UploadLinearDialog page={page} onClose={vi.fn()} onLinked={vi.fn()} />);
  await user.click(await screen.findByRole('button', { name: /NW-131 Login/ }));
  expect(await screen.findByText(line)).toBeVisible();
});

it('says nothing about comments on a page without any', async () => {
  const user = userEvent.setup();
  serve();
  render(<UploadLinearDialog page={page} onClose={vi.fn()} onLinked={vi.fn()} />);
  await user.click(await screen.findByRole('button', { name: /NW-131 Login/ }));
  await screen.findByText('diagram.png');
  expect(screen.queryByText(/hidden comment/)).toBeNull();
});

it.each([
  [{ error: 'image_unavailable', image: 'images/flow.png' }, '“images/flow.png” is missing, isn’t a PNG, JPEG, GIF, WebP or SVG image, or is over 10 MB.'],
  [{ error: 'unsupported_image', image: 'http://example.com/a.png' }, '“http://example.com/a.png” can’t go to Linear.'],
  ['unsupported_image', 'An image can’t go to Linear.'],
  ['linear_connection_unusable', 'Linear isn’t connected.'],
  ['out_of_scope', 'This ticket or project is no longer in the project’s Linear team. Choose another.'],
  [{ error: 'store_busy' }, 'Couldn’t read the Linear connection or destination.'],
])('names what stopped a preview: %j', async (detail, message) => {
  const user = userEvent.setup();
  serve({ refusals: { preview: detail } });
  render(<UploadLinearDialog page={page} onClose={vi.fn()} onLinked={vi.fn()} />);
  await user.click(await screen.findByRole('button', { name: /NW-131 Login/ }));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(message);
  expect(within(alert).getByRole('button', { name: 'Retry' })).toBeVisible();
});

it.each([
  ['connection_ambiguous', 'Pick one and enter its team key on the project’s page in Cowork, under Connections.'],
  ['team_missing', 'Set it on the project’s page in Cowork, under Connections.'],
  ['team_unknown', 'Check it on the project’s page in Cowork, under Connections.'],
])('sends a project with the setup problem %s to the project’s page, where a retry can’t help', async (code, advice) => {
  /* The status of a page that isn't linked reads no Linear setup, so only the search refuses. */
  serve({ refusals: { targets: code } });
  render(<UploadLinearDialog page={page} onClose={vi.fn()} onLinked={vi.fn()} />);
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(advice);
  expect(within(alert).queryByRole('button', { name: 'Retry' })).toBeNull();
});

it('gives every refusal a string of its own, by where the person reads it', () => {
  const key = (code: string, place: 'dialog' | 'reader') => uploadProblem(new UploadRefusal(code), place).key;
  const shared = ['image_unavailable', 'unsupported_image', 'image_upload_failed', 'document_unavailable', 'connection_ambiguous', 'team_missing', 'too_large',
    'disk_full', 'page_file_missing', 'page_file_unreadable', 'empty_document', 'linear_connection_missing', 'findings_document'];
  const keys = shared.map(code => key(code, 'dialog'));
  expect(new Set(keys).size).toBe(shared.length);
  expect(keys).not.toContain('linearUpload.readError');
  expect(shared.map(code => key(code, 'reader'))).toEqual(keys);
  // These codes share a string, because the person does the same about each.
  for (const place of ['dialog', 'reader'] as const) {
    expect(key('page_file_too_large', place)).toBe('linearUpload.pageTooLarge');
    for (const code of ['page_file_not_text', 'page_file_link', 'page_file_read_only']) expect(key(code, place)).toBe('linearUpload.fileUnreadable');
  }
  // Only the dialog can choose another destination.
  expect([key('out_of_scope', 'dialog'), key('out_of_scope', 'reader')])
    .toEqual(['linearUpload.outOfScope', 'linearUpload.destinationChanged']);
  expect([key('team_unknown', 'dialog'), key('team_unknown', 'reader')])
    .toEqual(['linearUpload.teamUnknown', 'linearUpload.destinationChanged']);
  // Only the dialog has a preview to review.
  expect(['preview_changed', 'destination_changed', 'already_linked'].map(code => key(code, 'dialog')))
    .toEqual(['linearUpload.changed', 'linearUpload.changed', 'linearUpload.alreadyLinked']);
  expect(['preview_changed', 'conflict_changed', 'already_linked', 'destination_changed'].map(code => key(code, 'reader')))
    .toEqual(['findingsSync.stale', 'findingsSync.stale', 'findingsSync.stale', 'linearUpload.destinationChanged']);
});

it('names no Linear ticket in Properties for a page whose approval stopped', async () => {
  const summary = { ...page, head_version: 1 };
  const opened = { ...summary, version: 1, file_state: 'ok' as const, body_markdown: 'Edited after the approval.' };
  const status: PageSyncState = { ...local, state: 'needs_consent', destination: linked.destination, error: 'preview_changed' };
  vi.mocked(authFetch).mockImplementation(async url => {
    const path = new URL(url).pathname;
    if (path.endsWith('/factory/version')) return Response.json({ factory_api_version: '0123456789ab', factory_api_markers: ['library-linear-upload'] });
    if (path.endsWith('/linear-sync')) return Response.json(status);
    if (path.endsWith('/pages/page')) return Response.json(opened);
    if (path.endsWith('/versions')) return Response.json(versionListOf([]));
    return emptyTrayAnswer(url) ?? Response.json({}, { status: 404 });
  });
  render(<LibraryPage summary={summary} opened={opened} listed connected onDisplayed={() => {}} onLinkedPage={() => {}}
    onMarkUnread={() => {}} markDisabled={false} markError={null} />);
  expect(await screen.findByText('The page changed.')).toBeVisible();
  expect(screen.queryByRole('link', { name: issue.label })).toBeNull();
});

describe('the reader’s line', () => {
  it('names the image that a linked page couldn’t send', async () => {
    serve({ status: { ...linked, state: 'unavailable', error: 'image_upload_failed', error_image: 'images/flow.png' } });
    render(<Reader version={1} />);
    expect(await screen.findByRole('status')).toHaveTextContent('“images/flow.png” didn’t upload.');
  });

  it.each([
    ['page_file_too_large', 'The page is too large to sync with Linear.'],
    ['page_file_read_only', 'Cowork can’t read or change the page’s file. Check the file, then retry.'],
    ['empty_document', 'Linear can’t sync an empty page. Add some text, then retry.'],
    ['out_of_scope', 'the ticket or project was moved, archived or deleted. Stop syncing, then upload the page again.'],
  ])('says what to do about %s', async (error, message) => {
    serve({ status: { ...linked, state: 'unavailable', error } });
    render(<Reader version={1} />);
    expect(await screen.findByRole('status')).toHaveTextContent(message);
  });

  it('opens a stopped approval on its own destination and shows the new upload', async () => {
    const user = userEvent.setup();
    const { confirms } = serve({ status: { ...local, state: 'needs_consent', destination: linked.destination, error: 'preview_changed' } });
    render(<Reader version={2} />);
    expect(await screen.findByRole('status')).toHaveTextContent('The page changed.');
    await user.click(screen.getByRole('button', { name: 'Review and upload' }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('diagram.png')).toBeVisible();
    expect(confirms).toEqual([]);
    await user.click(within(dialog).getByRole('button', { name: 'Upload' }));
    expect(confirms).toEqual([{ preview: preview(issue) }]);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Syncing'));
  });

  it.each([
    linked,
    { ...linked, state: 'pending' as const },
    { ...linked, state: 'unavailable' as const, error: 'document_unavailable' },
    { ...local, state: 'needs_consent' as const, destination: linked.destination, error: 'preview_changed' },
  ])('stops the sync of a page that reads $state', async status => {
    const user = userEvent.setup();
    serve({ status });
    render(<Reader version={3} />);
    await user.click(await screen.findByRole('button', { name: 'Stop syncing' }));
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Open in Linear' })).toBeNull());
    expect(screen.queryByRole('status')).toBeNull();
    expect(vi.mocked(authFetch).mock.calls.filter(([url]) => url.endsWith('/linear-sync/stop')).map(([, options]) => options?.method))
      .toEqual(['POST']);
  });

  it.each([
    { ...linked, state: 'conflict' as const, common_version: 3, conflict_version: 2 },
    // The document is gone, so the panel with the two versions is too.
    { ...linked, state: 'unavailable' as const, error: 'document_unavailable', common_version: 3, conflict_version: 2 },
  ])('says where the other version stays before it stops an unsettled conflict that reads $state', async status => {
    const user = userEvent.setup();
    serve({ status });
    render(<Reader version={3} />);
    const stops = () => vi.mocked(authFetch).mock.calls.filter(([url]) => url.endsWith('/linear-sync/stop')).length;
    await user.click(await screen.findByRole('button', { name: 'Stop syncing' }));
    const asked = await screen.findByRole('dialog');
    expect(asked).toHaveTextContent('The other version stays in the page’s Activity.');
    await user.click(within(asked).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(stops()).toBe(0);
    await user.click(screen.getByRole('button', { name: 'Stop syncing' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Stop syncing' }));
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
    expect(stops()).toBe(1);
  });

  it('shows the line and a working Stop to a person who comes back while the page’s retry still runs', async () => {
    const user = userEvent.setup();
    let finish!: (value: Response) => void;
    const { sidecar } = serve({ status: failedUpload, transfer: new Promise<Response>(resolve => { finish = resolve; }) });
    function Pages({ id }: { id: string }) {
      return <PageLinearSync page={{ ...page, page_id: id }} sync={usePageLinearSync(id, 1, true, true, true)} connected />;
    }
    const { rerender } = render(<Pages id="page" />);
    await user.click(await screen.findByRole('button', { name: 'Retry' }));
    sidecar.status = { ...linked, page_id: 'other' };
    rerender(<Pages id="other" />);
    expect(await screen.findByText(/^In step/)).toBeVisible();
    sidecar.status = failedUpload;
    rerender(<Pages id="page" />);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/^Syncing$/));
    await user.click(screen.getByRole('button', { name: 'Stop syncing' }));
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
    await act(async () => finish(Response.json(linked)));
    expect(screen.queryByRole('status')).toBeNull();
  });

  const failedUpload: PageSyncState = { ...linked, state: 'unavailable', error: 'image_upload_failed', error_image: 'images/flow.png' };
  const conflict: PageSyncState = { ...linked, state: 'conflict', common_version: 3, conflict_version: 2 };
  it.each([
    ['Retry', failedUpload],
    ['Apply my change', conflict],
    ['Discard', conflict],
  ])('reads Syncing while %s runs, for as long as the transfer may take', async (name, status) => {
    const user = userEvent.setup();
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    let finish!: (value: Response) => void;
    serve({ status, transfer: new Promise<Response>(resolve => { finish = resolve; }) });
    render(<Reader version={3} />);
    const button = await screen.findByRole('button', { name });
    timeout.mockClear();
    await user.click(button);
    expect(screen.getByRole('status')).toHaveTextContent(/^Syncing$/);
    expect(timeout.mock.calls).toEqual([[600_000]]);
    timeout.mockRestore();
    await act(async () => finish(Response.json(linked)));
  });

  it('stops the sync while a retry runs, and ignores that retry’s late answer', async () => {
    const user = userEvent.setup();
    let finish!: (value: Response) => void;
    serve({ status: failedUpload, transfer: new Promise<Response>(resolve => { finish = resolve; }) });
    render(<Reader version={1} />);
    await user.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(screen.getByRole('button', { name: 'Retry' })).toBeDisabled();
    const reads = statusReads();
    await user.click(screen.getByRole('button', { name: 'Stop syncing' }));
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
    await waitFor(() => expect(statusReads()).toBe(reads + 1));
    await act(async () => finish(Response.json(linked)));
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Open in Linear' })).toBeNull();
    expect(statusReads()).toBe(reads + 1);
  });

  it('keeps a refused action’s reason through the read that follows it, then clears it once the page reads in step', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { sidecar } = serve({ status: { ...linked, state: 'conflict', common_version: 3, conflict_version: 2 },
      refusals: { resolve: 'conflict_changed' } });
    render(<Reader version={3} />);
    const apply = await screen.findByRole('button', { name: 'Apply my change' });
    const reads = statusReads();
    await user.click(apply);
    const reason = 'The document changed. Review the latest versions and try again.';
    expect(await screen.findByRole('status')).toHaveTextContent(reason);
    await waitFor(() => expect(statusReads()).toBe(reads + 1));
    sidecar.status = linked;
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(screen.getByRole('status')).toHaveTextContent(reason);
    await act(() => vi.advanceTimersByTimeAsync(11_000));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('In step'));
    expect(screen.queryByText(reason)).toBeNull();
  });

  it('asks nothing while the app is hidden, and once when it shows again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    serve({ status: linked });
    render(<Reader version={1} />);
    expect(await screen.findByRole('status')).toHaveTextContent('In step');
    const reads = statusReads();
    act(() => setDocumentVisibility('hidden'));
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(statusReads()).toBe(reads);
    act(() => setDocumentVisibility('visible'));
    await waitFor(() => expect(statusReads()).toBe(reads + 1));
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    await waitFor(() => expect(statusReads()).toBe(reads + 2));
  });

  it('shows a failed status read only on a page it knows is linked', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { sidecar } = serve({ status: linked });
    sidecar.failing = true;
    render(<Reader version={1} />);
    await waitFor(() => expect(statusReads()).toBe(1));
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByText(/Linear/)).toBeNull();
    sidecar.failing = false;
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(await screen.findByRole('status')).toHaveTextContent('In step');
    sidecar.failing = true;
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Couldn’t read the Linear connection or destination.'));
  });

  it('draws a stopped sync as plain text', () => {
    render(<LinearSyncIndicators label="NW-131" status="stopped" />);
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('Sync stopped');
    expect(status.querySelector('svg')).toBeNull();
    expect(status).not.toHaveAttribute('data-tone');
  });
});
