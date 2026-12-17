import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { makePickHome, PICK_CASES, type PickOutcome, type PickRecord } from '../../../../../tests/helpers/extraFolderPicksBothWays';
import * as sessionSettings from '../../../../main/factory/session-settings';
import { FactoryProjectExtraFoldersRow } from './FactoryProjectExtraFoldersRow';

/* A Project's extra folder picks, both ways (tests/helpers/extraFolderPicksBothWays.ts):
   the row at the head, with desktop main's real check over the home the
   helper builds, against the base column a run of the same files captured
   at 60a87475a. With EXTRA_FOLDER_PICKS_CAPTURE set to a file, the run writes
   its column there and asserts nothing, which is how a commit's column is
   captured. */

const { state, pickCodeFolder, checkExtraFolders } = vi.hoisted(() => ({
  state: { home: '/nonexistent' }, pickCodeFolder: vi.fn(), checkExtraFolders: vi.fn(),
}));
vi.mock('../../../platform/host', async (original) => {
  const actual = await original<typeof import('../../../platform/host')>();
  return {
    ...actual,
    host: { getApiOrigin: () => 'http://sidecar.test', isWeb: false, pickCodeFolder, get homeDir() { return state.home; } },
    factoryLaunch: { ...actual.factoryLaunch, checkExtraFolders },
  };
});

type Check = (folders: readonly string[], env: Record<string, string>, homeDir: string) => Promise<unknown>;
/* Desktop main's check, at a commit that has one. */
const desktopCheck = (sessionSettings as { checkExtraFolders?: Check }).checkExtraFolders;

const BASE = '60a87475a';
const FIXTURES = join(__dirname, '__fixtures__');

/* Picks each case's folder in a fresh row over an empty saved list, and
   records what the pick did. */
async function pickEach(): Promise<PickRecord[]> {
  const records: PickRecord[] = [];
  for (const each of PICK_CASES) {
    const folder = join(state.home, each.folder);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ project_id: 'alpha', folders: [] }));
    pickCodeFolder.mockResolvedValue({ ok: true, path: folder });
    const user = userEvent.setup();
    render(<FactoryProjectExtraFoldersRow projectId="alpha" />);
    await user.click(await screen.findByRole('button', { name: 'Add extra folder' }));
    const outcome = await waitFor((): PickOutcome => {
      if (screen.queryByRole('button', { name: 'Add anyway' })) return 'warned';
      if (screen.queryByRole('alert')) return 'refused';
      if (screen.queryByTitle(folder)) return 'added';
      throw new Error(`${each.name}: the pick did nothing yet`);
    }).catch((): PickOutcome => 'nothing');
    records.push({ name: each.name, outcome });
    cleanup();
    vi.restoreAllMocks();
  }
  return records;
}

describe.skipIf(process.platform === 'win32')('a Project’s extra folder picks, both ways', () => {
  beforeAll(async () => {
    state.home = await makePickHome();
    checkExtraFolders.mockImplementation(async (folders: readonly string[]) =>
      desktopCheck ? desktopCheck(folders, { HOME: state.home }, state.home) : null);
  });

  afterAll(() => {
    rmSync(state.home, { recursive: true, force: true });
  });

  it('warns on every must-warn pick, refuses the config folder, and adds the rest', async () => {
    const head = await pickEach();
    const capture = process.env.EXTRA_FOLDER_PICKS_CAPTURE;
    if (capture) {
      mkdirSync(dirname(capture), { recursive: true });
      writeFileSync(capture, JSON.stringify(head, null, 2) + '\n');
      return;
    }
    const base = JSON.parse(readFileSync(join(FIXTURES, `extra-folder-picks-${BASE}.json`), 'utf8')) as PickRecord[];
    const expected: Record<string, PickOutcome> = { must_warn: 'warned', must_stay_free: 'added', must_refuse: 'refused' };
    expect(head).toEqual(PICK_CASES.map((each) => ({ name: each.name, outcome: expected[each.expect] })));
    /* The base row added every pick, the config folder included, which the
       sidecar's Save then refused. */
    expect(base).toEqual(PICK_CASES.map((each) => ({ name: each.name, outcome: 'added' })));
  }, 60_000);
});
