import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  EXTRA_FOLDER_REFUSAL_CODES, EXTRA_FOLDERS_MAX, FACTORY_PROJECT_EXTRA_FOLDERS_PATH, type ExtraFolderRefusalCode,
} from '../../../../shared/factory-contract';
import type { ExtraFolderCheck, ExtraFolderLink } from '../../../../shared/factory-launch';

const { pickCodeFolder, checkExtraFolders } = vi.hoisted(() => ({ pickCodeFolder: vi.fn(), checkExtraFolders: vi.fn() }));
vi.mock('../../../platform/host', async (original) => {
  const actual = await original<typeof import('../../../platform/host')>();
  return {
    ...actual,
    host: { getApiOrigin: () => 'http://sidecar.test', isWeb: false, pickCodeFolder, homeDir: '/Users/alex' },
    factoryLaunch: { ...actual.factoryLaunch, checkExtraFolders },
  };
});
vi.mock('../workPicks/api', async (original) => ({
  ...await original<typeof import('../workPicks/api')>(), listKindPicks: vi.fn(async () => []),
}));

import { KindsRow } from './factoryCardTesting';
import { FactoryProjectExtraFoldersRow, type PendingExtraFoldersSave } from './FactoryProjectExtraFoldersRow';

const URL_ALPHA = 'http://sidecar.test' + FACTORY_PROJECT_EXTRA_FOLDERS_PATH.replace('{project_id}', 'alpha');
const NOTES = '/Users/alex/factory-notes';
const PROMPTS = '/Users/alex/factory-prompts';
/* The row's own Save extra folders and Saving…, named apart from Project settings' Save changes. */
const SAVE = 'Save extra folders · Extra folders';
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

/* Desktop main's check, which by default finds every folder clear. */
const CLEAR = async (folders: readonly string[]): Promise<ExtraFolderCheck[]> => folders.map(() => ({ kind: 'clear' }));

/* Links inside the user's agent config folders whose targets
   ~/factory-prompts holds: two of Claude Code's skills and one of Codex's. */
const PROMPT_LINKS: ExtraFolderLink[] = [
  { harness: 'claude_code', link: '/Users/alex/.claude/skills/close' },
  { harness: 'claude_code', link: '/Users/alex/.claude/skills/review' },
  { harness: 'codex', link: '/Users/alex/.codex/skills/close' },
];
const PROMPT_WARNING = '~/factory-prompts holds what your Claude Code and Codex load through ~/.claude/skills/close and 2 more links. '
  + 'Every agent in this project could change those files without asking, and your own sessions would load the change.';
const PROMPT_NOTE = 'Holds what your Claude Code and Codex load through ~/.claude/skills/close and 2 more links.';

/* The check's answer for each folder, by path; any other folder is clear. */
function checksFor(answers: Record<string, ExtraFolderCheck>) {
  return async (folders: readonly string[]): Promise<ExtraFolderCheck[]> => folders.map((folder) => answers[folder] ?? { kind: 'clear' });
}

/* The note under each listed folder's path, or null. */
function notes() {
  return [...row().querySelectorAll('.code-project-resource')].map((item) => item.querySelector('p')?.textContent ?? null);
}

beforeEach(() => {
  pickCodeFolder.mockReset();
  checkExtraFolders.mockReset();
  checkExtraFolders.mockImplementation(CLEAR);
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

  it('warns before adding a folder that holds what a link in the agent config points to, and adds it only on Add anyway', async () => {
    const user = userEvent.setup();
    const sent = sidecar({ get: () => answer([NOTES]), put: () => answer([NOTES, PROMPTS]) });
    checkExtraFolders.mockImplementation(checksFor({ [PROMPTS]: { kind: 'links', links: PROMPT_LINKS } }));
    pickCodeFolder.mockResolvedValue({ ok: true, path: PROMPTS });
    render(<FactoryProjectExtraFoldersRow projectId="alpha" />);
    const add = await screen.findByRole('button', { name: 'Add extra folder' });
    await user.click(add);

    expect(checkExtraFolders).toHaveBeenLastCalledWith([PROMPTS]);
    expect(screen.getByRole('alert').textContent).toBe(PROMPT_WARNING + 'Add anywayDon’t add');
    expect(within(screen.getByRole('alert')).getByText('~/.claude/skills/close').tagName).toBe('CODE');
    expect(listed()).toEqual(['~/factory-notes']);
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();
    expect(add).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: 'Don’t add' })).toHaveFocus();

    await user.click(screen.getByRole('button', { name: 'Add anyway' }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(listed()).toEqual(['~/factory-notes', '~/factory-prompts']);
    expect(notes()).toEqual([null, PROMPT_NOTE]);
    expect(add).toHaveFocus();
    await user.click(screen.getByRole('button', { name: SAVE }));
    expect(sent.at(-1)?.body).toEqual({ folders: [NOTES, PROMPTS] });
    expect(notes()).toEqual([null, PROMPT_NOTE]);
  });

  it("leaves the list as it was on Don't add", async () => {
    const user = userEvent.setup();
    sidecar({ get: () => answer([NOTES]) });
    checkExtraFolders.mockImplementation(checksFor({ [PROMPTS]: { kind: 'links', links: PROMPT_LINKS.slice(2) } }));
    pickCodeFolder.mockResolvedValue({ ok: true, path: PROMPTS });
    render(<FactoryProjectExtraFoldersRow projectId="alpha" />);
    const add = await screen.findByRole('button', { name: 'Add extra folder' });
    await user.click(add);
    expect(screen.getByRole('alert').textContent).toContain('~/factory-prompts holds what your Codex loads through ~/.codex/skills/close. ');
    await user.click(screen.getByRole('button', { name: 'Don’t add' }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(listed()).toEqual(['~/factory-notes']);
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();
    expect(add).toHaveFocus();
  });

  it('adds a folder no link points into at once, with no warning', async () => {
    const user = userEvent.setup();
    sidecar({ get: () => answer([]) });
    checkExtraFolders.mockImplementation(checksFor({ [PROMPTS]: { kind: 'links', links: PROMPT_LINKS } }));
    pickCodeFolder.mockResolvedValue({ ok: true, path: NOTES });
    render(<FactoryProjectExtraFoldersRow projectId="alpha" />);
    await user.click(await screen.findByRole('button', { name: 'Add extra folder' }));
    expect(checkExtraFolders).toHaveBeenLastCalledWith([NOTES]);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(listed()).toEqual(['~/factory-notes']);
    expect(notes()).toEqual([null]);
    expect(screen.getByRole('button', { name: SAVE })).toBeVisible();
  });

  /* The sidecar's own check reads the agent config folders from its own
     environment, so desktop main's answer for the login shell's refuses
     the pick in the same words. */
  it("refuses a folder over the login shell's agent config folders as Save would, and adds nothing", async () => {
    const user = userEvent.setup();
    sidecar({ get: () => answer([NOTES]) });
    checkExtraFolders.mockImplementation(checksFor({ '/Users/alex/dotfiles': { kind: 'config_folder' } }));
    pickCodeFolder.mockResolvedValue({ ok: true, path: '/Users/alex/dotfiles' });
    render(<FactoryProjectExtraFoldersRow projectId="alpha" />);
    const add = await screen.findByRole('button', { name: 'Add extra folder' });
    await user.click(add);
    expect(screen.getByRole('alert').textContent)
      .toBe('~/dotfiles holds your agent settings or keys, so agents could change what every session loads. Pick another folder.');
    expect(add).toHaveAccessibleDescription(screen.getByRole('alert').textContent!);
    expect(listed()).toEqual(['~/factory-notes']);
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();
  });

  it('adds nothing when the check fails, and adds as before from a shell that has no check', async () => {
    const user = userEvent.setup();
    sidecar({ get: () => answer([]) });
    checkExtraFolders.mockRejectedValueOnce(new Error('EIO')).mockResolvedValueOnce(null);
    pickCodeFolder.mockResolvedValue({ ok: true, path: PROMPTS });
    render(<FactoryProjectExtraFoldersRow projectId="alpha" />);
    const add = await screen.findByRole('button', { name: 'Add extra folder' });
    await user.click(add);
    expect(screen.getByRole('alert').textContent).toBe('Could not choose that folder.');
    expect(listed()).toEqual([]);
    await user.click(add);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(listed()).toEqual(['~/factory-prompts']);
  });

  it('notes each saved folder that holds what a link points to, a list saved before the warning included', async () => {
    sidecar({ get: () => answer([NOTES, PROMPTS]) });
    checkExtraFolders.mockImplementation(checksFor({ [PROMPTS]: { kind: 'links', links: PROMPT_LINKS } }));
    render(<FactoryProjectExtraFoldersRow projectId="alpha" />);
    expect(await screen.findByText('factory-prompts')).toBeVisible();
    await waitFor(() => expect(notes()).toEqual([null, PROMPT_NOTE]));
    expect(checkExtraFolders).toHaveBeenCalledWith([NOTES, PROMPTS]);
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
    render(<KindsRow projectId="alpha" projectName="alpha" onEdit={() => {}} />);
    await screen.findByText('No extra folders. Agents get only their worktrees.');
    const titles = screen.getAllByText((_, element) => element?.tagName === 'STRONG').map((element) => element.textContent);
    expect(titles.indexOf('Extra folders')).toBe(titles.indexOf('Worktrees') + 1);
  });
});
