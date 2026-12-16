import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  EXTRA_FOLDER_REFUSAL_CODES, EXTRA_FOLDERS_MAX, FACTORY_PROJECT_EXTRA_FOLDERS_PATH, type ExtraFolderRefusalCode,
} from '../../../../shared/factory-contract';

const { pickCodeFolder } = vi.hoisted(() => ({ pickCodeFolder: vi.fn() }));
vi.mock('../../../platform/host', async (original) => ({
  ...await original<typeof import('../../../platform/host')>(),
  host: { getApiOrigin: () => 'http://sidecar.test', isWeb: false, pickCodeFolder, homeDir: '/Users/alex' },
}));
vi.mock('../workPicks/api', async (original) => ({
  ...await original<typeof import('../workPicks/api')>(), listKindPicks: vi.fn(async () => []),
}));

import { FactoryProjectKindsRow } from './FactoryProjectKindsRow';
import { FactoryProjectExtraFoldersRow, type PendingExtraFoldersSave } from './FactoryProjectExtraFoldersRow';

const URL_ALPHA = 'http://sidecar.test' + FACTORY_PROJECT_EXTRA_FOLDERS_PATH.replace('{project_id}', 'alpha');
const NOTES = '/Users/alex/factory-notes';
const PROMPTS = '/Users/alex/factory-prompts';
/* The row's own Save changes and Saving…, named apart from the dialog's Save changes. */
const SAVE = 'Save changes · Extra folders';
const SAVING = 'Saving… · Extra folders';
const WARNING = 'Claude Code agents also read their CLAUDE.md and rules, and load their skills, commands, subagents and the '
  + 'plugins their .claude/settings.json enables.';

type Route = (body: unknown) => Response | Promise<Response>;
interface SentRequest { method: string; url: string; body: unknown }

const answer = (folders: string[]) => Response.json({ project_id: 'alpha', folders });
const refused = (code: string, folder: string) => Response.json({ detail: { code, folder } }, { status: 422 });

/* The sidecar's extra-folders route. Any other request fails the test. */
function sidecar(routes: { get: Route; put?: Route }): SentRequest[] {
  const sent: SentRequest[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const method = init?.method ?? 'GET';
    const url = String(input);
    const body = init?.body === undefined ? undefined : JSON.parse(String(init.body));
    sent.push({ method, url, body });
    const route = url === URL_ALPHA ? (method === 'GET' ? routes.get : method === 'PUT' ? routes.put : undefined) : undefined;
    if (!route) throw new Error(`Unexpected ${method} ${url}`);
    return route(body);
  });
  return sent;
}

function held() {
  let reply!: (response: Response) => void;
  const response = new Promise<Response>((resolve) => { reply = resolve; });
  return { route: () => response, reply };
}

function row() {
  return screen.getByRole('group', { name: 'Extra folders' });
}

/* The paths the list shows, in its order. */
function listed() {
  return [...row().querySelectorAll('.code-project-resource__identity code')].map((code) => code.textContent);
}

beforeEach(() => {
  pickCodeFolder.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('FactoryProjectExtraFoldersRow', () => {
  it('says agents get only their worktrees while the project lists no folder', async () => {
    sidecar({ get: () => answer([]) });
    render(<FactoryProjectExtraFoldersRow projectId="alpha" />);
    expect(await screen.findByText('No extra folders. Agents get only their worktrees.')).toBeVisible();
    expect(screen.getByText('Every agent in this project can read and write these folders.')).toBeVisible();
    expect(screen.queryByText(WARNING)).toBeNull();
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();
    expect(screen.getByRole('button', { name: 'Add extra folder' })).toBeEnabled();
  });

  it('lists the saved folders by name and path from home, with the Claude Code warning and no Save', async () => {
    sidecar({ get: () => answer([NOTES, PROMPTS]) });
    render(<FactoryProjectExtraFoldersRow projectId="alpha" />);
    expect(await screen.findByText('factory-notes')).toBeVisible();
    expect(screen.getByText('factory-prompts')).toBeVisible();
    expect(screen.getByText('~/factory-notes')).toHaveAttribute('title', NOTES);
    expect(screen.getByText(WARNING)).toBeVisible();
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();
  });

  it('adds a picked folder, saves the whole list in order, and moves focus from Save to Add once saved', async () => {
    const user = userEvent.setup();
    const save = held();
    const sent = sidecar({ get: () => answer([NOTES]), put: save.route });
    pickCodeFolder.mockResolvedValue({ ok: true, path: PROMPTS });
    render(<FactoryProjectExtraFoldersRow projectId="alpha" />);
    await user.click(await screen.findByRole('button', { name: 'Add extra folder' }));
    expect(screen.getByText('factory-prompts')).toBeVisible();

    await user.click(screen.getByRole('button', { name: SAVE }));
    expect(sent.at(-1)).toEqual({ method: 'PUT', url: URL_ALPHA, body: { folders: [NOTES, PROMPTS] } });
    const saving = screen.getByRole('button', { name: SAVING });
    expect(saving).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: 'Add extra folder' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: 'Remove ~/factory-notes' })).toBeDisabled();

    await act(async () => { save.reply(answer([NOTES, PROMPTS])); });
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();
    expect(screen.getByRole('button', { name: 'Add extra folder' })).toHaveFocus();
  });

  it('takes a folder off the list, and Save sends the list without it', async () => {
    const user = userEvent.setup();
    const sent = sidecar({ get: () => answer([NOTES, PROMPTS]), put: () => answer([NOTES]) });
    render(<FactoryProjectExtraFoldersRow projectId="alpha" />);
    await user.click(await screen.findByRole('button', { name: 'Remove ~/factory-prompts' }));
    expect(listed()).toEqual(['~/factory-notes']);
    await user.click(screen.getByRole('button', { name: SAVE }));
    expect(sent.at(-1)?.body).toEqual({ folders: [NOTES] });
  });

  it("hands the dialog's Save the row's own Save while the list is unsaved, which says whether the list saved", async () => {
    const user = userEvent.setup();
    let reply: Route = () => refused('folder_missing', PROMPTS);
    const sent = sidecar({ get: () => answer([NOTES, PROMPTS]), put: (body) => reply(body) });
    const pendingSaveRef: PendingExtraFoldersSave = { current: null };
    render(<FactoryProjectExtraFoldersRow projectId="alpha" pendingSaveRef={pendingSaveRef} />);
    await screen.findByText('factory-prompts');
    expect(pendingSaveRef.current).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Remove ~/factory-notes' }));
    let saved: boolean | undefined;
    await act(async () => { saved = await pendingSaveRef.current?.(); });
    expect(saved).toBe(false);
    expect(sent.at(-1)).toEqual({ method: 'PUT', url: URL_ALPHA, body: { folders: [PROMPTS] } });
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(listed()).toEqual(['~/factory-prompts']);

    reply = () => answer([PROMPTS]);
    await act(async () => { saved = await pendingSaveRef.current?.(); });
    expect(saved).toBe(true);
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();
    expect(pendingSaveRef.current).toBeNull();
  });

  it('lists a folder picked twice once, and shows no Save for a list back where it was', async () => {
    const user = userEvent.setup();
    sidecar({ get: () => answer([NOTES]) });
    pickCodeFolder.mockResolvedValue({ ok: true, path: NOTES });
    render(<FactoryProjectExtraFoldersRow projectId="alpha" />);
    await user.click(await screen.findByRole('button', { name: 'Add extra folder' }));
    expect(listed()).toEqual(['~/factory-notes']);
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();
  });

  it("keeps the picked folders on a refusal, names the refused folder and why, and leaves Save on", async () => {
    const user = userEvent.setup();
    sidecar({ get: () => answer([NOTES]), put: () => refused('unsupported_characters', '/Users/alex/Notes [2026]') });
    pickCodeFolder.mockResolvedValue({ ok: true, path: '/Users/alex/Notes [2026]' });
    render(<FactoryProjectExtraFoldersRow projectId="alpha" />);
    await user.click(await screen.findByRole('button', { name: 'Add extra folder' }));
    await user.click(screen.getByRole('button', { name: SAVE }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('~/Notes [2026] has a character Cowork can’t hand to its agents: * ? [ ] or ". Rename the folder, or pick another.');
    expect(within(alert).getByText('~/Notes [2026]').tagName).toBe('CODE');
    expect(listed()).toEqual(['~/factory-notes', '~/Notes [2026]']);
    expect(screen.getByRole('button', { name: SAVE })).toBeEnabled();
    expect(screen.getByRole('button', { name: SAVE })).toHaveAttribute('aria-describedby', alert.id);

    await user.click(screen.getByRole('button', { name: 'Remove ~/Notes [2026]' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  /* The line sits below the list and its warning, out of a short dialog's view. */
  it("scrolls each refusal's line into view, a second Save's included", async () => {
    const user = userEvent.setup();
    const scrolled: Element[] = [];
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) { scrolled.push(this); });
    try {
      sidecar({ get: () => answer([NOTES]), put: () => refused('folder_missing', PROMPTS) });
      pickCodeFolder.mockResolvedValue({ ok: true, path: PROMPTS });
      render(<FactoryProjectExtraFoldersRow projectId="alpha" />);
      await user.click(await screen.findByRole('button', { name: 'Add extra folder' }));
      await user.click(screen.getByRole('button', { name: SAVE }));
      const first = await screen.findByRole('alert');
      expect(scrolled).toEqual([first]);
      expect(scroll).toHaveBeenLastCalledWith({ block: 'nearest' });

      await user.click(screen.getByRole('button', { name: SAVE }));
      expect(await screen.findByRole('alert')).toBeVisible();
      expect(scrolled).toHaveLength(2);
      expect(scrolled[1]).toBe(screen.getByRole('alert'));
    } finally {
      scroll.mockRestore();
    }
  });

  /* Each of Save's refusals has its own line in English, so none reads as a
     bare code or another refusal's words. */
  it.each(EXTRA_FOLDER_REFUSAL_CODES.map((code) => [code]))('words the %s refusal with the folder', async (code: ExtraFolderRefusalCode) => {
    const user = userEvent.setup();
    sidecar({ get: () => answer([]), put: () => refused(code, '/Users/alex/docs') });
    pickCodeFolder.mockResolvedValue({ ok: true, path: '/Users/alex/docs' });
    render(<FactoryProjectExtraFoldersRow projectId="alpha" />);
    await user.click(await screen.findByRole('button', { name: 'Add extra folder' }));
    await user.click(screen.getByRole('button', { name: SAVE }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/^~\/docs .+\.$/);
    expect(alert.textContent).not.toContain(code);
  });

  it("names another project's Library folder as the reason Save refused a folder", async () => {
    const user = userEvent.setup();
    sidecar({ get: () => answer([]), put: () => refused('overlaps_library_folder', '/Users/alex/notes') });
    pickCodeFolder.mockResolvedValue({ ok: true, path: '/Users/alex/notes' });
    render(<FactoryProjectExtraFoldersRow projectId="alpha" />);
    await user.click(await screen.findByRole('button', { name: 'Add extra folder' }));
    await user.click(screen.getByRole('button', { name: SAVE }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(
      '~/notes is, holds or sits inside another project’s Library folder, so agents here would change that project’s pages. Pick another folder.');
    expect(within(alert).getByText('~/notes').tagName).toBe('CODE');
  });

  it.each([
    [404, { detail: 'project_not_found' }, 'This project no longer exists.'],
    [401, { detail: 'signed_in_account_required' }, 'Reopen these settings in the signed-in Cowork window.'],
    [500, { detail: 'boom' }, 'Couldn’t save that change. Try again.'],
    [422, { detail: [{ msg: 'too many' }] }, 'Couldn’t save that change. Try again.'],
  ])('reads a Save answered %s as its failure line', async (status, body, line) => {
    const user = userEvent.setup();
    sidecar({ get: () => answer([]), put: () => Response.json(body, { status }) });
    pickCodeFolder.mockResolvedValue({ ok: true, path: NOTES });
    render(<FactoryProjectExtraFoldersRow projectId="alpha" />);
    await user.click(await screen.findByRole('button', { name: 'Add extra folder' }));
    await user.click(screen.getByRole('button', { name: SAVE }));
    expect((await screen.findByRole('alert')).textContent).toBe(line);
  });

  it('says when the folder picker failed, and nothing when the user cancelled it', async () => {
    const user = userEvent.setup();
    sidecar({ get: () => answer([]) });
    pickCodeFolder.mockResolvedValueOnce({ ok: false, cancelled: true }).mockResolvedValueOnce({ ok: false, reason: 'window unavailable' });
    render(<FactoryProjectExtraFoldersRow projectId="alpha" />);
    const add = await screen.findByRole('button', { name: 'Add extra folder' });
    await user.click(add);
    expect(screen.queryByRole('alert')).toBeNull();
    await user.click(add);
    expect(screen.getByRole('alert').textContent).toBe('Could not choose that folder.');
  });

  it('reads the list again from Try again after a failed read', async () => {
    const user = userEvent.setup();
    let reads = 0;
    sidecar({ get: () => (++reads === 1 ? new Response('nope', { status: 500 }) : answer([NOTES])) });
    render(<FactoryProjectExtraFoldersRow projectId="alpha" />);
    expect(await screen.findByText('Couldn’t load this project’s extra folders.')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('factory-notes')).toBeVisible();
  });

  it('turns Add off at the most folders a project lists', async () => {
    const folders = Array.from({ length: EXTRA_FOLDERS_MAX }, (_, index) => `/Users/alex/notes-${index}`);
    sidecar({ get: () => answer(folders) });
    render(<FactoryProjectExtraFoldersRow projectId="alpha" />);
    expect(await screen.findByText(`A project lists at most ${EXTRA_FOLDERS_MAX} extra folders.`)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Add extra folder' })).toHaveAttribute('aria-disabled', 'true');
  });

  it("sits in the Factory group under Worktrees, in each of the project's dialogs", async () => {
    sidecar({ get: () => answer([]) });
    render(<FactoryProjectKindsRow projectId="alpha" onEdit={() => {}} />);
    await screen.findByText('No extra folders. Agents get only their worktrees.');
    const titles = screen.getAllByText((_, element) => element?.tagName === 'STRONG').map((element) => element.textContent);
    expect(titles.indexOf('Extra folders')).toBe(titles.indexOf('Worktrees') + 1);
  });
});
