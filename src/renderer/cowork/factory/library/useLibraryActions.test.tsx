import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { authFetch } from '../../api';
import { ToastProvider } from '../../components/ui/Toast';
import { LibraryRequests } from './libraryRequests';
import { PAGE_ACTION_RETRY_MS } from './pageActionQueue';
import type { PageActionRequest, PageSummary } from './pages';
import { useLibraryActions } from './useLibraryActions';

vi.mock('../../api', async original => ({
  ...await original<typeof import('../../api')>(), authFetch: vi.fn(), BASE: 'http://localhost/api/v1',
}));

afterEach(() => { vi.restoreAllMocks(); vi.mocked(authFetch).mockReset(); });

function receipt(body: PageActionRequest) {
  return Response.json({ action_id: body.request_id, changed_page_ids: body.pages.map(page => page.page_id) });
}

function mount() {
  const requests = new LibraryRequests();
  const choose = vi.fn<(pages: readonly PageSummary[], signal: AbortSignal) => boolean | Promise<boolean>>(() => true);
  function Project({ project, epoch }: { project: string; epoch: number }) {
    const actions = useLibraryActions(requests, project, epoch, () => {}, () => {}, choose);
    function run(id: string, action: 'mark_read' | 'remind') {
      const page = { project_id: project, page_id: id, head_version: 1 } as PageSummary;
      actions.run(action, [page], action === 'remind' ? new Date(Date.now() + 60_000) : undefined);
    }
    return <>
      <button onClick={() => run('A', 'mark_read')}>Mark A</button>
      <button onClick={() => run('B', 'mark_read')}>Mark B</button>
      <button onClick={() => run('C', 'remind')}>Remind C</button>
      {actions.errors.map(error => <div role="alert" key={error.id}>
        {error.message}<button onClick={error.retry}>{error.retryLabel}</button>
      </div>)}
    </>;
  }
  const ui = (project: string, epoch = 1) => <ToastProvider><Project key={project} project={project} epoch={epoch} /></ToastProvider>;
  const view = render(ui('first'));
  return { choose, switchTo: (project: string, epoch?: number) => view.rerender(ui(project, epoch)) };
}

it('queues an older toast’s Undo behind a pending write and keeps its original project after navigation', async () => {
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  let finish!: () => void;
  const delayed = new Promise<void>(resolve => { finish = resolve; });
  vi.mocked(authFetch).mockImplementation(async (url, init) => {
    const body = JSON.parse(String(init?.body));
    const path = new URL(url).pathname;
    calls.push({ path, body });
    if (path.endsWith('/undo')) return Response.json({ action_id: 'undo', changed_page_ids: ['A'] });
    if (body.pages[0].page_id === 'B') await delayed;
    return receipt(body);
  });
  const app = mount();
  fireEvent.click(screen.getByText('Mark A'));
  const undo = await screen.findByRole('button', { name: 'Undo · 1 page marked read.' });
  app.switchTo('second');
  fireEvent.click(screen.getByText('Mark B'));
  await waitFor(() => expect(calls).toHaveLength(2));
  fireEvent.click(undo);
  expect(calls).toHaveLength(2);
  await act(async () => finish());
  await waitFor(() => expect(calls).toHaveLength(3));
  expect(calls[2]).toEqual({
    path: '/api/v1/factory/library/pages/actions/' + calls[0].body.request_id + '/undo',
    body: { project_id: 'first' },
  });
});

it('keeps a lost response recoverable while another action succeeds and reuses the original ID', async () => {
  const calls: PageActionRequest[] = [];
  vi.mocked(authFetch).mockImplementation(async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    calls.push(body);
    if (calls.length === 1) throw new Error('response lost');
    return receipt(body);
  });
  mount();
  fireEvent.click(screen.getByText('Mark A'));
  await screen.findByRole('button', { name: 'Retry' });
  fireEvent.click(screen.getByText('Mark B'));
  await screen.findByRole('button', { name: /Undo · / });
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(screen.getAllByRole('button', { name: /Undo · / })).toHaveLength(2));
  expect(calls[2]).toEqual(calls[0]);
  expect(calls[2].request_id).not.toBe(calls[1].request_id);
});

it('requires a new time after the sidecar rejects a deadline and a new selection if the pages disappeared', async () => {
  vi.mocked(authFetch).mockResolvedValue(Response.json({ detail: 'reminder_in_past' }, { status: 422 }));
  const app = mount();
  app.choose.mockRejectedValueOnce(new Error('offline')).mockReturnValue(false);
  fireEvent.click(screen.getByText('Remind C'));
  fireEvent.click(await screen.findByRole('button', { name: 'Choose a new time' }));
  await screen.findByText("Couldn't open this page");
  fireEvent.click(screen.getByRole('button', { name: 'Choose a new time' }));
  expect(app.choose).toHaveBeenCalledWith([expect.objectContaining({ page_id: 'C' })], expect.any(AbortSignal));
  expect(vi.mocked(authFetch)).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('The selected pages changed'));
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
  expect(screen.queryByRole('alert')).toBeNull();
});

it('does not replay an operation after the retry window or the server’s 410', async () => {
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  vi.mocked(authFetch).mockRejectedValueOnce(new Error('response lost'))
    .mockResolvedValueOnce(Response.json({ detail: 'action_expired' }, { status: 410 }));
  mount();
  fireEvent.click(screen.getByText('Mark A'));
  const retry = await screen.findByRole('button', { name: 'Retry' });
  clock.mockReturnValue(now + PAGE_ACTION_RETRY_MS);
  fireEvent.click(retry);
  const dismiss = await screen.findByRole('button', { name: 'Dismiss' });
  expect(screen.getByRole('alert')).toHaveTextContent('too old to retry');
  expect(vi.mocked(authFetch)).toHaveBeenCalledTimes(1);
  fireEvent.click(dismiss);
  fireEvent.click(screen.getByText('Mark B'));
  await screen.findByRole('button', { name: 'Dismiss' });
  expect(screen.getByRole('alert')).toHaveTextContent('too old to retry');
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  expect(vi.mocked(authFetch)).toHaveBeenCalledTimes(2);
});

it('retires recovery actions and toasts when the store observes a new epoch', async () => {
  vi.mocked(authFetch).mockImplementationOnce(async (_url, init) => receipt(JSON.parse(String(init?.body))))
    .mockRejectedValueOnce(new Error('lost response'));
  const app = mount();
  fireEvent.click(screen.getByText('Mark A'));
  await screen.findByRole('button', { name: /Undo · / });
  fireEvent.click(screen.getByText('Mark B'));
  await screen.findByRole('button', { name: 'Retry' });
  app.switchTo('first', 2);
  await waitFor(() => expect(screen.queryByRole('button', { name: /Undo · / })).toBeNull());
  expect(screen.queryByRole('alert')).toBeNull();
  expect(vi.mocked(authFetch)).toHaveBeenCalledTimes(2);
});
