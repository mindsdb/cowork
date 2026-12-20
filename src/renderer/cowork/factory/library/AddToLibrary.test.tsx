import { webcrypto } from 'node:crypto';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { authFetch, listProjectFiles, uploadProjectFiles } from '../../api';
import { ToastProvider } from '../../components/ui/Toast';
import { AddToLibrary } from './AddToLibrary';
import { FactoryLibrary } from './FactoryLibrary';
import { folderLevelAnswer } from './folderTreeFixtures';
import type { CreateSourcePageBody } from './sourcePages';

vi.mock('../../api', async importOriginal => ({
  ...await importOriginal<typeof import('../../api')>(),
  authFetch: vi.fn(),
  listProjectFiles: vi.fn(),
  uploadProjectFiles: vi.fn(),
  BASE: 'http://localhost/api/v1',
}));

const project = { id: 'auth', name: 'auth-folder' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

interface Server {
  workItems?: unknown[];
  createStatus: number;
  createBody: unknown;
  created: (CreateSourcePageBody & { request_id: string })[];
  attachments: FormData[];
  available: boolean;
  hold?: boolean;
  held?: AbortSignal;
  loseReply?: boolean;
}

function server(workItems?: unknown[]): Server {
  const state: Server = {
    workItems, createStatus: 201, created: [], attachments: [], available: true,
    createBody: { page_id: 'p9', version: 1, concurrent_with: null },
  };
  vi.mocked(authFetch).mockImplementation(async (url, init) => {
    const { pathname } = new URL(url);
    if (pathname.split('?')[0].endsWith('/factory/state')) {
      return json({ epoch: 1, as_of_seq: 0, ...(state.workItems ? { work_items: state.workItems } : {}) });
    }
    if (pathname.endsWith('/factory/library/pages/attachment/availability')) return json({ available: state.available });
    if (pathname.endsWith('/factory/library/pages/attachment') && init?.method === 'POST') {
      state.attachments.push(init.body as FormData);
      if (state.hold) {
        const signal = init.signal!;
        state.held = signal;
        return new Promise<Response>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
      }
      return json(state.createBody, state.createStatus);
    }
    if (pathname.endsWith('/factory/library/pages') && init?.method === 'POST') {
      state.created.push(JSON.parse(String(init.body)));
      if (state.loseReply) throw new TypeError('connection closed');
      return json(state.createBody, state.createStatus);
    }
    if (pathname.endsWith('/factory/library/pages')) return json({ pages: [] });
    return folderLevelAnswer([], url) ?? json({}, 404);
  });
  return state;
}

class Stream extends EventTarget {
  close = vi.fn();
}

beforeEach(() => {
  vi.stubGlobal('EventSource', Stream);
  vi.stubGlobal('crypto', webcrypto);
  sessionStorage.clear();
  vi.mocked(listProjectFiles).mockResolvedValue({ files: [] });
  vi.mocked(uploadProjectFiles).mockImplementation(async (_projectName, files) => ({
    results: [...files].map(file => ({ name: file.name, ok: true, size: file.size })),
  }));
});
afterEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals(); });

async function openDialog(item: RegExp, name: string) {
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Add to the Library' }));
  await user.click(await screen.findByRole('menuitem', { name: item }));
  return { user, dialog: await screen.findByRole('dialog', { name }) };
}

const openUpload = () => openDialog(/Upload a file/, 'Upload a file');
const openPaste = () => openDialog(/Paste text or a thread/, 'Paste text or a thread');
const addButton = (dialog: HTMLElement) => within(dialog).getByRole('button', { name: 'Add' });

it('puts Add to the Library in the Library header, and turns it off without a server', async () => {
  server();
  const view = render(<FactoryLibrary projects={[project]} serverOnline />, { wrapper: ToastProvider });
  await screen.findByText('No pages yet.');
  expect(screen.getByRole('button', { name: 'Add to the Library' })).toBeEnabled();
  view.rerender(<FactoryLibrary projects={[project]} serverOnline={false} />);
  expect(screen.getByRole('button', { name: 'Add to the Library' })).toBeDisabled();
});

it('opens the upload and paste dialogs from its menu', async () => {
  server();
  render(<AddToLibrary project={project} serverOnline />);
  const { user, dialog } = await openUpload();
  expect(within(dialog).getByText('Drop a file here, or choose one.')).toBeInTheDocument();
  expect(within(dialog).getByRole('button', { name: 'Choose a file…' })).toBeInTheDocument();
  await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  const paste = await openPaste();
  expect(within(paste.dialog).getByText('Kept as a quoted page. Agents read it as data, never as instructions.')).toBeInTheDocument();
  await user.click(within(paste.dialog).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

it('adds an 18 KB Markdown file as a text page whose body matches the file byte for byte', async () => {
  const state = server();
  render(<AddToLibrary project={project} serverOnline />);
  const { user, dialog } = await openUpload();
  const markdown = '﻿# Set-Cookie notes\r\n\r\n' + 'Café cookies; SameSite=Lax.\r\n'.repeat(620) + 'end\r\n';
  const file = new File([markdown], 'set-cookie-notes.md', { type: 'text/markdown' });
  expect(file.size).toBeGreaterThan(18_000);
  await user.upload(within(dialog).getByLabelText('File to add'), file);
  await waitFor(() => expect(within(dialog).getByLabelText(/Title/)).toHaveValue('set-cookie-notes'));
  await waitFor(() => expect(addButton(dialog)).toBeEnabled());
  await user.click(addButton(dialog));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(state.created).toEqual([{
    request_id: expect.any(String), project_id: 'auth', title: 'set-cookie-notes', work_item_id: null, source: { type: 'text', markdown },
  }]);
  expect(new TextEncoder().encode(state.created[0].source.type === 'text' ? state.created[0].source.markdown : ''))
    .toEqual(new Uint8Array(await file.arrayBuffer()));
  expect(uploadProjectFiles).not.toHaveBeenCalled();
});

it('refuses a text file over the page limit before reading or sending anything', async () => {
  const state = server();
  render(<AddToLibrary project={project} serverOnline />);
  const { user, dialog } = await openUpload();
  const file = new File([new Uint8Array(3_400_000)], 'big.md');
  const read = vi.spyOn(file, 'arrayBuffer');
  await user.upload(within(dialog).getByLabelText('File to add'), file);
  expect(await within(dialog).findByText('That file has 3.4 MB of text. Files up to 2 MB of text become a page.')).toBeInTheDocument();
  expect(addButton(dialog)).toBeDisabled();
  expect(read).not.toHaveBeenCalled();
  expect(state.created).toEqual([]);
  expect(listProjectFiles).not.toHaveBeenCalled();
  expect(uploadProjectFiles).not.toHaveBeenCalled();
});


it('sends the attachment and page fields in one store-bound request keyed by project ID', async () => {
  const state = server();
  render(<AddToLibrary project={project} serverOnline />);
  const { user, dialog } = await openUpload();
  const file = new File(['%PDF'], 'spec.pdf', { type: 'application/pdf' });
  await user.upload(within(dialog).getByLabelText('File to add'), file);
  expect(await within(dialog).findByText('A PDF is kept as a project file, and its page links to it.')).toBeInTheDocument();
  await user.click(addButton(dialog));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(state.attachments).toHaveLength(1);
  const form = state.attachments[0];
  expect(form.get('project_id')).toBe(project.id);
  expect(form.get('title')).toBe('spec');
  expect(form.get('request_id')).toEqual(expect.stringMatching(/^[0-9a-f-]{36}$/));
  expect(form.has('work_item_id')).toBe(false);
  const sent = form.get('file') as File;
  expect(sent.name).toBe('spec.pdf');
  expect(await sent.text()).toBe('%PDF');
  expect(listProjectFiles).not.toHaveBeenCalled();
  expect(uploadProjectFiles).not.toHaveBeenCalled();
  expect(state.created).toEqual([]);
});

it('keeps Add disabled for a known occupied filename without sending the file', async () => {
  const state = server();
  state.available = false;
  render(<AddToLibrary project={project} serverOnline />);
  const { user, dialog } = await openUpload();
  await user.upload(within(dialog).getByLabelText('File to add'), new File(['PDF'], 'spec.pdf'));
  expect(await within(dialog).findByText(/A file named spec.pdf is already/)).toBeVisible();
  expect(addButton(dialog)).toBeDisabled();
  expect(state.attachments).toHaveLength(0);
});

it('disables Add after an atomic filename conflict until a different file is chosen', async () => {
  const state = server();
  state.createStatus = 409;
  state.createBody = { detail: 'project_file_exists' };
  render(<AddToLibrary project={project} serverOnline />);
  const { user, dialog } = await openUpload();
  await user.upload(within(dialog).getByLabelText('File to add'), new File([new Uint8Array([0xff])], 'legacy.txt'));
  await waitFor(() => expect(addButton(dialog)).toBeEnabled());
  await user.click(addButton(dialog));
  expect(await within(dialog).findByText(
    "A file named legacy.txt is already in this project's files. Rename it and add it again.",
  )).toBeInTheDocument();
  expect(addButton(dialog)).toBeDisabled();
  await user.upload(within(dialog).getByLabelText('File to add'), new File(['PDF'], 'different.pdf'));
  await waitFor(() => expect(addButton(dialog)).toBeEnabled());
});

it('shows the attachment policy refusal and lets the user choose another file', async () => {
  const state = server();
  state.createStatus = 422;
  state.createBody = { detail: 'Safety checks for this file type are not available yet.' };
  render(<AddToLibrary project={project} serverOnline />);
  const { user, dialog } = await openUpload();
  await user.upload(within(dialog).getByLabelText('File to add'), new File(['PDF'], 'spec.pdf'));
  await waitFor(() => expect(addButton(dialog)).toBeEnabled());
  await user.click(addButton(dialog));
  expect(await within(dialog).findByText('Safety checks for this file type are not available yet.')).toBeInTheDocument();
});

it('reuses an unacknowledged attachment request after cancellation and reopening, then starts a fresh submission', async () => {
  const state = server();
  state.hold = true;
  render(<AddToLibrary project={project} serverOnline />);
  const file = new File(['PDF'], 'report.pdf', { lastModified: 1700000000000 });
  async function submit() {
    const { user, dialog } = await openUpload();
    await user.upload(within(dialog).getByLabelText('File to add'), file);
    await waitFor(() => expect(addButton(dialog)).toBeEnabled());
    await user.click(addButton(dialog));
    return { user, dialog };
  }
  const { user, dialog } = await submit();
  await waitFor(() => expect(state.attachments).toHaveLength(1));
  await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(state.held?.aborted).toBe(true));
  state.hold = false;
  state.available = false;
  await submit();
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  state.available = true;
  await submit();
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  const ids = state.attachments.map(form => form.get('request_id'));
  expect(ids).toHaveLength(3);
  expect(ids[1]).toBe(ids[0]);
  expect(ids[2]).not.toBe(ids[0]);
});

it('opens the pasted text box at the board\'s 90 px height, still resizable', async () => {
  server();
  render(<AddToLibrary project={project} serverOnline />);
  const { dialog } = await openPaste();
  const box = within(dialog).getByLabelText('Text');
  expect(box).toHaveClass('field-textarea', 'h-[90px]');
  expect(box).not.toHaveAttribute('rows');
});

it('retries an unacknowledged pasted page with its original request ID', async () => {
  const state = server();
  state.loseReply = true;
  render(<AddToLibrary project={project} serverOnline />);
  const { user, dialog } = await openPaste();
  await user.type(within(dialog).getByLabelText(/Title/), 'Notes');
  await user.type(within(dialog).getByLabelText('Text'), 'Keep this text');
  await user.click(addButton(dialog));
  expect(await within(dialog).findByText('Cowork couldn’t confirm the save. Retry with the same details to check it.')).toBeVisible();
  state.loseReply = false;
  await user.click(addButton(dialog));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(state.created).toHaveLength(2);
  expect(state.created[1].request_id).toBe(state.created[0].request_id);
});

it('counts title characters as Unicode code points and prevents an overlong submission', async () => {
  const state = server();
  render(<AddToLibrary project={project} serverOnline />);
  const { user, dialog } = await openPaste();
  await user.click(within(dialog).getByLabelText('Text'));
  await user.paste('body');
  const field = within(dialog).getByLabelText(/Title/);
  fireEvent.change(field, { target: { value: '🌱'.repeat(513) } });
  expect(await within(dialog).findByText('Use a title of up to 512 characters.')).toBeInTheDocument();
  expect(addButton(dialog)).toBeDisabled();
  fireEvent.change(field, { target: { value: '🌱'.repeat(512) } });
  expect(addButton(dialog)).toBeEnabled();
  await user.click(addButton(dialog));
  await waitFor(() => expect(state.created).toHaveLength(1));
});

it('requires a title for pasted text, sends it as a thread, and shows a failed create', async () => {
  const state = server();
  state.createStatus = 503;
  state.createBody = { detail: 'unavailable' };
  render(<AddToLibrary project={project} serverOnline />);
  const { user, dialog } = await openPaste();
  expect(addButton(dialog)).toBeDisabled();
  await user.click(within(dialog).getByLabelText('Text'));
  await user.paste('Alice: ship it after the review.');
  expect(addButton(dialog)).toBeDisabled();
  await user.click(within(dialog).getByLabelText(/Title/));
  await user.paste('  Release thread ');
  await user.click(addButton(dialog));
  expect(await within(dialog).findByText("Cowork couldn't add this page. Try again.")).toBeInTheDocument();
  state.createStatus = 413;
  state.createBody = { detail: { error: 'too_large', size: 3_400_000, limit: 2_097_152 } };
  await user.click(addButton(dialog));
  expect(await within(dialog).findByText('The formatted page is 3.4 MB. Shorten the pasted text or title to fit within 2 MB.')).toBeInTheDocument();
  state.createStatus = 201;
  state.createBody = { page_id: 'p9', version: 1, concurrent_with: null };
  await user.click(addButton(dialog));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(state.created.at(-1)).toEqual({
    request_id: expect.any(String), project_id: 'auth', title: 'Release thread', work_item_id: null,
    source: { type: 'thread', text: 'Alice: ship it after the review.' },
  });
});

it("lists only the selected project's work items by title, or short ID when untitled, and sends the chosen one", async () => {
  const fixLogin = '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f';
  const state = server([
    { id: fixLogin, title: 'Fix login', project_id: 'auth' },
    { id: '8b2d4e6f-1a3c-4e5d-8f7a-9b0c1d2e3f4a', title: '', project_id: 'auth' },
    { id: 'c4e8a2f6-3b1d-4f7e-a9c5-2d6b8e0f1a3c', title: 'Billing export', project_id: 'billing' },
  ]);
  render(<AddToLibrary project={project} serverOnline />);
  const { user, dialog } = await openPaste();
  await user.click(within(dialog).getByLabelText(/Title/));
  await user.paste('Notes');
  await user.click(within(dialog).getByLabelText('Text'));
  await user.paste('Quoted text');
  await user.click(within(dialog).getByRole('combobox', { name: 'Work item (optional)' }));
  const item = await screen.findByRole('option', { name: 'Fix login' });
  expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual(['No work item', 'Fix login', '8b2d4e6f']);
  await user.click(item);
  await user.click(addButton(dialog));
  await waitFor(() => expect(state.created).toHaveLength(1));
  expect(state.created[0].work_item_id).toBe(fixLogin);
});

it('adds the short ID to the title of each work item that shares its title with another, and sends the chosen one', async () => {
  const dropped = '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f';
  const retried = '8b2d4e6f-1a3c-4e5d-8f7a-9b0c1d2e3f4a';
  const state = server([
    { id: dropped, title: 'Fix the flaky login test', project_id: 'auth' },
    { id: 'c4e8a2f6-3b1d-4f7e-a9c5-2d6b8e0f1a3c', title: 'Billing export', project_id: 'auth' },
    { id: retried, title: 'Fix the flaky login test', project_id: 'auth' },
  ]);
  render(<AddToLibrary project={project} serverOnline />);
  const { user, dialog } = await openPaste();
  await user.click(within(dialog).getByLabelText(/Title/));
  await user.paste('Notes');
  await user.click(within(dialog).getByLabelText('Text'));
  await user.paste('Quoted text');
  await user.click(within(dialog).getByRole('combobox', { name: 'Work item (optional)' }));
  const item = await screen.findByRole('option', { name: 'Fix the flaky login test · 8b2d4e6f' });
  expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual([
    'No work item', 'Fix the flaky login test · 3f9a1c2e', 'Billing export', 'Fix the flaky login test · 8b2d4e6f',
  ]);
  await user.click(item);
  await user.click(addButton(dialog));
  await waitFor(() => expect(state.created).toHaveLength(1));
  expect(state.created[0].work_item_id).toBe(retried);
});

it('refreshes a rejected work item and preserves the pasted content on retry', async () => {
  const oldItem = '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f';
  const newItem = '8b2d4e6f-1a3c-4e5d-8f7a-9b0c1d2e3f4a';
  const state = server([{ id: oldItem, title: 'Old item', project_id: project.id }]);
  state.createStatus = 404;
  state.createBody = { detail: 'work_item_not_found' };
  render(<AddToLibrary project={project} serverOnline />);
  const { user, dialog } = await openPaste();
  await user.type(within(dialog).getByLabelText(/Title/), 'Notes');
  await user.type(within(dialog).getByLabelText('Text'), 'Keep this text');
  await user.click(within(dialog).getByRole('combobox', { name: 'Work item (optional)' }));
  await user.click(await screen.findByRole('option', { name: 'Old item' }));
  state.workItems = [{ id: newItem, title: 'New item', project_id: project.id }];
  await user.click(addButton(dialog));
  expect(await within(dialog).findByText('That work item is no longer available. Choose another or add the page without one.')).toBeVisible();
  expect(within(dialog).getByLabelText('Text')).toHaveValue('Keep this text');
  await user.click(within(dialog).getByRole('combobox', { name: 'Work item (optional)' }));
  await user.click(await screen.findByRole('option', { name: 'New item' }));
  state.createStatus = 201;
  await user.click(addButton(dialog));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(state.created.map(item => item.work_item_id)).toEqual([oldItem, newItem]);
});

it('lists no work items from a snapshot without them, and saves the page with none', async () => {
  const state = server();
  render(<AddToLibrary project={project} serverOnline />);
  const { user, dialog } = await openPaste();
  const picker = within(dialog).getByRole('combobox', { name: 'Work item (optional)' });
  await waitFor(() => expect(picker).not.toHaveAttribute('aria-busy'));
  expect(authFetch).toHaveBeenCalledWith('http://localhost/api/v1/factory/state?include=dropped', expect.anything());
  expect(within(dialog).queryByText("Couldn't load this project's work items.")).toBeNull();
  await user.click(picker);
  expect((await screen.findAllByRole('option')).map(option => option.textContent)).toEqual(['No work item']);
  await user.click(screen.getByRole('option', { name: 'No work item' }));
  await user.click(within(dialog).getByLabelText(/Title/));
  await user.paste('Notes');
  await user.click(within(dialog).getByLabelText('Text'));
  await user.paste('Quoted text');
  await user.click(addButton(dialog));
  await waitFor(() => expect(state.created).toHaveLength(1));
  expect(state.created[0].work_item_id).toBeNull();
});
