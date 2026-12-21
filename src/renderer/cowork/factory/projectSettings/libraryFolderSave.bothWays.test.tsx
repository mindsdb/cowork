/*
 * The both-ways check of the Library folder row's Save: the cases where the
 * row must now ask before the folder's one-time Save, and the everyday cases
 * that must stay as the base left them. Each case records what the row shows
 * and what it sends. The helpers find the row's Save by its place, the button
 * that starts with "Save" and ends with the row's title, and press a dialog's
 * Save only when a dialog asks, so the file runs on the base commit too.
 *
 * With LIBRARY_FOLDER_SAVE_CAPTURE=<sha> set, the test writes what this build
 * does to __fixtures__/library-folder-save-both-ways-<sha>.json and passes.
 * Each column is this file, as it is now, run on that commit's code: the base
 * commit's and the last commit that changed the row's Save. Otherwise it
 * checks this build against the head column, and the head column against the
 * base's. Earlier head columns stay beside them as a record.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';

import {
  FACTORY_PROJECT_LIBRARY_FOLDER_LISTING_PATH, FACTORY_PROJECT_LIBRARY_FOLDER_PATH, FACTORY_PROJECT_LIBRARY_FOLDER_PLAN_PATH,
  LIBRARY_FOLDER_FILE_LIMIT,
  LIBRARY_FOLDER_WALK_ENTRY_LIMIT, type ProjectLibraryFolder,
} from '../../../../shared/factory-contract';

const { pickCodeFolder, checkLibraryFolder } = vi.hoisted(() => ({ pickCodeFolder: vi.fn(), checkLibraryFolder: vi.fn() }));
vi.mock('../../../platform/host', async (original) => {
  const host = await original<typeof import('../../../platform/host')>();
  return {
    ...host,
    host: { getApiOrigin: () => 'http://sidecar.test', isWeb: false, isElectron: false, pickCodeFolder, homeDir: '/Users/me' },
    factoryLaunch: { ...host.factoryLaunch, checkLibraryFolder },
  };
});

import { FactoryProjectLibraryFolderRow, type PendingLibraryFolder } from './FactoryProjectLibraryFolderRow';

const FOLDER_URL = 'http://sidecar.test' + FACTORY_PROJECT_LIBRARY_FOLDER_PATH.replace('{project_id}', 'alpha');
const LISTING_URL = 'http://sidecar.test' + FACTORY_PROJECT_LIBRARY_FOLDER_LISTING_PATH.replace('{project_id}', 'alpha');
const PLAN_URL = 'http://sidecar.test' + FACTORY_PROJECT_LIBRARY_FOLDER_PLAN_PATH.replace('{project_id}', 'alpha');
const PICKED = '/Users/me/auth-docs';

/* Its own copy of libraryFolderTesting.ts's unsavedLibraryFolder, since this
   file also runs at the base commit, which has no such module. */
const UNSAVED: ProjectLibraryFolder = {
  project_id: 'alpha', folder: null, saved_at: null, listed_at: null, over_limit_at: null, over_limit: null,
  file_limit: LIBRARY_FOLDER_FILE_LIMIT, entry_limit: LIBRARY_FOLDER_WALK_ENTRY_LIMIT, project_page_files: [], run: null,
};
const SAVED: ProjectLibraryFolder = { ...UNSAVED, folder: PICKED, saved_at: '2026-12-09T20:00:00Z', listed_at: '2026-12-09T20:00:01Z' };
/* A Save's or a Look's answer once its run ended, having listed 2 files. A
   build whose Save answers the setting reads the count from `run`; the base,
   whose Save and Look answer a listing, reads it from `listed`. */
const listed = (id: number, kind: 'save' | 'look') => ({
  ...SAVED, listed: 2, unlisted_files: 0, unread_folders: 0,
  run: {
    id, kind, phase: 'listed', found: 2, total: 2, done: 2, listed: 2, unlisted_files: 0, unread_folders: 0, skipped_files: [],
    failed_in: null, reason: null,
  },
});
const SAVE_LISTED = listed(1, 'save');
const LOOK_LISTED = listed(2, 'look');
const refused = (error: string) => Response.json({ detail: { error } }, { status: 409 });

type Route = () => Response;
type User = ReturnType<typeof userEvent.setup>;
/* What a case saw: each value as the row showed or sent it. */
type Observation = Record<string, string | boolean>;

interface Case {
  id: string;
  /* `hold`: the head must do what `holds` says and the base didn't. `stay`:
     the head must see exactly what the base saw. */
  must: 'hold' | 'stay';
  holds?: (seen: Observation) => boolean;
  run: () => Promise<Observation>;
}

/* The sidecar's Library folder routes. Each case's requests, as METHOD path.
   These cases record the row's writes: the plan the row asks before its
   dialog opens (ENG-5705) writes nothing, so it answers no offer and stays
   out of the record, as does the empty hand-over a Save with no offer sends.
   The plan and the hand-over have their own tests. */
function recorded(body: BodyInit | null | undefined): string {
  if (!body) return '';
  const fields = JSON.parse(String(body)) as Record<string, unknown>;
  if (Array.isArray(fields.hand_over) && fields.hand_over.length === 0) delete fields.hand_over;
  return ' ' + JSON.stringify(fields);
}

function sidecar(routes: { get: Route; patch?: Route; post?: Route; plan?: Route }): string[] {
  const plan = routes.plan ?? (() => Response.json({ project_page_files: [] }));
  const sent: string[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const method = init?.method ?? 'GET';
    const url = String(input);
    const route = url === FOLDER_URL && method === 'GET' ? routes.get
      : url === FOLDER_URL && method === 'PATCH' ? routes.patch
        : url === LISTING_URL && method === 'POST' ? routes.post
          : url === PLAN_URL && method === 'POST' ? plan : undefined;
    if (url !== PLAN_URL) sent.push(`${method}${url === LISTING_URL ? ' listing' : ''}${recorded(init?.body)}`);
    if (!route) throw new Error(`Unexpected ${method} ${url}`);
    return route();
  });
  return sent;
}

/* Lets every answer and render the row started settle. */
async function settle() {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
}

async function start(routes: { get: Route; patch?: Route; post?: Route; plan?: Route }, pendingRef?: PendingLibraryFolder) {
  checkLibraryFolder.mockReset();
  checkLibraryFolder.mockResolvedValue(null);
  const sent = sidecar(routes);
  const user = userEvent.setup({ delay: null });
  render(<FactoryProjectLibraryFolderRow projectId="alpha" projectName="alpha" pendingRef={pendingRef} />);
  await settle();
  return { sent, user };
}

async function pick(user: User) {
  pickCodeFolder.mockResolvedValueOnce({ ok: true, path: PICKED });
  await user.click(screen.getByRole('button', { name: 'Change folder… · Library folder' }));
  await settle();
}

/* The row's own Save, whatever its label. */
const rowSave = () => screen.queryByRole('button', { name: /^Save[^·]*· Library folder$/ });
const asking = () => screen.queryByRole('dialog');

/* Presses the row's Save, and a dialog's Save when one asks. The dialog
   opens once the plan the row asks first answers. */
async function saveFromRow(user: User) {
  await user.click(rowSave()!);
  await settle();
  const dialog = asking();
  if (dialog) await user.click(within(dialog).getByRole('button', { name: /^Save/ }));
  await settle();
}

const alerts = () => screen.queryAllByRole('alert').map((alert) => alert.textContent).join(' | ');
const folderLine = () => screen.getByText(/^Folder:/).textContent ?? '';
/* The focused control's text, or "the row's Save" for that button, whose label changed. */
const focused = () => (document.activeElement === rowSave() ? 'the row’s Save' : document.activeElement?.textContent ?? '');

/* Each way to dismiss a dialog that asks. The base asks nothing, so there a
   case presses none of them. */
const DISMISSALS: readonly [string, (user: User, dialog: HTMLElement) => Promise<void>][] = [
  ['Esc', (user) => user.keyboard('{Escape}')],
  ['Cancel', (user, dialog) => user.click(within(dialog).getByRole('button', { name: 'Cancel' }))],
  ['the X', (user, dialog) => user.click(within(dialog).getByRole('button', { name: 'Close' }))],
  ['a click outside', (user, dialog) => user.click(dialog.parentElement!)],
];

const CASES: readonly Case[] = [
  {
    id: 'the first Save asks before it sends anything',
    must: 'hold',
    holds: (seen) => seen.asked === true && seen.sent === 'GET',
    run: async () => {
      const { sent, user } = await start({ get: () => Response.json(UNSAVED), patch: () => Response.json(SAVE_LISTED) });
      await pick(user);
      await user.click(rowSave()!);
      await settle();
      return { asked: asking() !== null, sent: sent.map((line) => line.split(' ')[0]).join(',') };
    },
  },
  {
    id: 'a picked folder says the Save is final',
    must: 'hold',
    holds: (seen) => seen.final === true,
    run: async () => {
      const { user } = await start({ get: () => Response.json(UNSAVED) });
      await pick(user);
      return { final: screen.queryByText(/can’t change or clear the Library folder/) !== null };
    },
  },
  ...DISMISSALS.map(([way, dismiss]): Case => ({
    id: `${way} after the Save closes the dialog, sends nothing and keeps the pick`,
    must: 'hold',
    holds: (seen) => seen.sent === 'GET' && seen.saved === false && seen.open === false && seen.line === 'Folder: ~/auth-docs',
    run: async () => {
      const { sent, user } = await start({ get: () => Response.json(UNSAVED), patch: () => Response.json(SAVE_LISTED) });
      await pick(user);
      await user.click(rowSave()!);
      await settle();
      const dialog = asking();
      if (dialog) await dismiss(user, dialog);
      await settle();
      return {
        sent: sent.map((line) => line.split(' ')[0]).join(','),
        saved: screen.queryByRole('button', { name: 'Look for new files' }) !== null,
        open: asking() !== null,
        line: folderLine(),
      };
    },
  })),
  {
    id: 'no pick offers no Save and asks nothing',
    must: 'stay',
    run: async () => {
      const { sent } = await start({ get: () => Response.json(UNSAVED) });
      return { save: rowSave() !== null, asked: asking() !== null, sent: sent.join(','), line: folderLine() };
    },
  },
  {
    id: 'Look for new files asks nothing',
    must: 'stay',
    run: async () => {
      const { sent, user } = await start({ get: () => Response.json(SAVED), post: () => Response.json(LOOK_LISTED) });
      await user.click(screen.getByRole('button', { name: 'Look for new files' }));
      await settle();
      return { asked: asking() !== null, sent: sent.join(','), status: screen.getByRole('status').textContent ?? '' };
    },
  },
  {
    id: "Project settings' Save changes with a picked folder asks nothing and saves nothing",
    must: 'stay',
    run: async () => {
      const pending: PendingLibraryFolder = { current: null };
      const { sent, user } = await start({ get: () => Response.json(UNSAVED), patch: () => Response.json(SAVE_LISTED) }, pending);
      await pick(user);
      act(() => pending.current?.());
      await settle();
      return { asked: asking() !== null, sent: sent.join(','), alerts: alerts(), line: folderLine() };
    },
  },
  {
    id: 'the Save saves the folder and hands focus to Look for new files',
    must: 'stay',
    run: async () => {
      const { sent, user } = await start({ get: () => Response.json(UNSAVED), patch: () => Response.json(SAVE_LISTED) });
      await pick(user);
      await saveFromRow(user);
      return { sent: sent.join(','), line: folderLine(), alerts: alerts(), focus: focused(), open: asking() !== null };
    },
  },
  {
    id: "a refusal keeps the pick and the row's Save",
    must: 'stay',
    run: async () => {
      const { sent, user } = await start({ get: () => Response.json(UNSAVED), patch: () => refused('library_folder_link') });
      await pick(user);
      await saveFromRow(user);
      return { sent: sent.join(','), line: folderLine(), alerts: alerts(), save: rowSave() !== null, focus: focused() };
    },
  },
  {
    id: 'a folder already set shows the saved folder',
    must: 'stay',
    run: async () => {
      let get: Route = () => Response.json(UNSAVED);
      const { sent, user } = await start({ get: () => get(), patch: () => refused('library_folder_already_set') });
      await pick(user);
      get = () => Response.json(SAVED);
      await saveFromRow(user);
      return { sent: sent.join(','), line: folderLine(), alerts: alerts(), save: rowSave() !== null, focus: focused() };
    },
  },
  {
    id: "desktop main's refusal sends no Save",
    must: 'stay',
    run: async () => {
      const { sent, user } = await start({ get: () => Response.json(UNSAVED), patch: () => Response.json(SAVE_LISTED) });
      checkLibraryFolder.mockResolvedValueOnce('library_folder_agent_config');
      await pick(user);
      await saveFromRow(user);
      return { sent: sent.join(','), alerts: alerts(), save: rowSave() !== null };
    },
  },
];

const FIXTURES = join(__dirname, '__fixtures__');
const fixture = (sha: string) => join(FIXTURES, `library-folder-save-both-ways-${sha}.json`);
const HEAD = '025db3bb9';
const BASE = '6e5afa0e7';

interface Column {
  commit: string;
  cases: Record<string, Observation>;
}

const column = (sha: string) => JSON.parse(readFileSync(fixture(sha), 'utf8')) as Column;

it('asks before the Library folder’s first Save, and leaves every other Save, Look and refusal as the base had them', async () => {
  const cases: Record<string, Observation> = {};
  for (const each of CASES) {
    cases[each.id] = await each.run();
    cleanup();
    vi.restoreAllMocks();
  }
  const capture = process.env.LIBRARY_FOLDER_SAVE_CAPTURE;
  if (capture) {
    mkdirSync(FIXTURES, { recursive: true });
    writeFileSync(fixture(capture), JSON.stringify({ commit: capture, cases } satisfies Column, null, 2) + '\n');
    return;
  }
  const head = column(HEAD).cases;
  const base = column(BASE).cases;
  /* This build does what the head column recorded. */
  expect(cases).toEqual(head);
  expect(Object.keys(base).sort()).toEqual(CASES.map((each) => each.id).sort());
  /* Each case the head must hold, it holds, and the base didn't. */
  for (const each of CASES.filter((one) => one.must === 'hold')) {
    expect(each.holds!(head[each.id]), `head: ${each.id}`).toBe(true);
    expect(each.holds!(base[each.id]), `base: ${each.id}`).toBe(false);
  }
  /* Each everyday case sees at the head what it saw at the base. */
  for (const each of CASES.filter((one) => one.must === 'stay')) {
    expect(head[each.id], each.id).toEqual(base[each.id]);
  }
}, 60_000);
