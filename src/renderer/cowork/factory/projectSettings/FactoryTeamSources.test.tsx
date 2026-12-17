import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ProjectSkillSource, SkillLibraryItem, SkillLibrarySource } from '../../code/api';

const { codingApi, pickCodeFolder } = vi.hoisted(() => ({
  codingApi: {
    skillLibrary: vi.fn(),
    refreshSkillSource: vi.fn(),
    applySkillSource: vi.fn(),
    addSkillSource: vi.fn(),
    setProjectSkillSource: vi.fn(),
    setSkillSourceProjects: vi.fn(),
    updateProject: vi.fn(),
  },
  pickCodeFolder: vi.fn(),
}));
vi.mock('../../code/api', () => ({ codingApi }));
vi.mock('../../../platform/host', async importOriginal => {
  const original = await importOriginal<typeof import('../../../platform/host')>();
  return { ...original, host: { ...original.host, pickCodeFolder, homeDir: '/Users/me' } };
});
vi.mock('../skills/useSkillLayers', () => ({ useSkillLayers: vi.fn() }));
vi.mock('../skills/skillLayersApi', () => ({ readSkillSourceUpdate: vi.fn() }));

import { resetSkillLibraryCache } from '../../code/useSkillLibrary';
import { readSkillSourceUpdate } from '../skills/skillLayersApi';
import { AUTH_PROJECT_ID, LAYERS, TEAM } from '../skills/skillLayerFixtures';
import { useSkillLayers, type SkillLayersView } from '../skills/useSkillLayers';
import { FactoryTeamSources, type TeamSourcesOptions } from './FactoryTeamSources';

const APPLIED = '3f2a91c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6';
const FETCHED = '8c04d7e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7';

/* factory-skills as the catalog lists it before and after its check finds an
   update. Its id is the one TEAM, auth's winner of kickoff-ticket, names. */
const SOURCE: SkillLibrarySource = {
  id: 'src_3f9a1c2e', name: 'factory-skills', repository: 'https://github.com/northwind/factory-skills', branch: 'main',
  current_revision: APPLIED, available_revision: APPLIED, update_available: false, last_checked_at: '2026-12-12T09:00:00Z',
  item_count: 2, enabled_project_count: 1, diff: '', error: null,
};
const UPDATED: SkillLibrarySource = { ...SOURCE, available_revision: FETCHED, update_available: true, diff: ' kickoff-ticket/SKILL.md | 5 +++--' };
const OTHER: SkillLibrarySource = {
  ...SOURCE, id: 'src_7b2d', name: 'platform-guides', repository: '/Users/me/platform-guides', current_revision: 'a36aac54ffff', available_revision: 'a36aac54ffff',
};

function item(source: SkillLibrarySource, name: string): SkillLibraryItem {
  return {
    id: `${source.id}:${name}/SKILL.md`, kind: 'skill', name, description: '', origin: 'team', source_id: source.id,
    source_name: source.name, path: `${name}/SKILL.md`, enabled: true, enabled_project_ids: [],
  };
}
const KICKOFF = item(SOURCE, 'kickoff-ticket');
const RELEASE_NOTES = item(SOURCE, 'release-notes');
const GUIDE = item(OTHER, 'platform-guide');

const PATCH = [
  'diff --git a/kickoff-ticket/SKILL.md b/kickoff-ticket/SKILL.md',
  'index 3f2a91c..8c04d7e 100644',
  '--- a/kickoff-ticket/SKILL.md',
  '+++ b/kickoff-ticket/SKILL.md',
  '@@ -14,4 +14,5 @@ ## Before you open a PR',
  ' 1. Rebase on the base branch and resolve any conflicts.',
  '-2. Run the unit tests for the files you changed.',
  '-3. Open the PR as a draft.',
  '+2. Run the auth tests with `make test-auth` and fix every failure.',
  '+3. Run the unit tests for the files you changed.',
  '+4. Open the PR as a draft, with the test summary in its body.',
  ' Never push to the base branch.',
  '',
].join('\n');

/* The desktop's catalog as the routes change it: a check records the fetched
   revision and Apply moves the source to it. */
let catalog: SkillLibrarySource[];
const reloadLayers = vi.fn();

function layers(load: SkillLayersView['load']) {
  vi.mocked(useSkillLayers).mockReturnValue({ load, reload: reloadLayers });
}

/* The dialog's draft, as ProjectSettingsModal holds it, and what Save would send. */
function Draft({ initial = [], ...options }: { initial?: ProjectSkillSource[] } & TeamSourcesOptions) {
  const [selected, setSelected] = useState(initial);
  const [checked] = useState(() => new Set<string>());
  return <>
    <FactoryTeamSources projectId={AUTH_PROJECT_ID} projectName="auth" selected={selected} onChange={setSelected} checked={checked} {...options} />
    <output aria-label="Draft">{JSON.stringify(selected)}</output>
  </>;
}

const KICKOFF_ON: ProjectSkillSource[] = [{ source_id: SOURCE.id, enabled_paths: ['kickoff-ticket/SKILL.md'] }];

beforeEach(() => {
  vi.clearAllMocks();
  resetSkillLibraryCache();
  catalog = [SOURCE];
  layers({ status: 'ready', layers: LAYERS });
  codingApi.skillLibrary.mockImplementation(async () => ({
    sources: catalog, items: [KICKOFF, RELEASE_NOTES, GUIDE].filter((entry) => catalog.some((source) => source.id === entry.source_id)),
  }));
  codingApi.refreshSkillSource.mockImplementation(async (id: string) => {
    if (id === SOURCE.id) catalog = catalog.map((source) => (source.id === id ? UPDATED : source));
    return catalog.find((source) => source.id === id);
  });
  codingApi.applySkillSource.mockImplementation(async (id: string) => {
    catalog = catalog.map((source) => (source.id === id ? { ...source, current_revision: source.available_revision, update_available: false, diff: '' } : source));
    return catalog.find((source) => source.id === id);
  });
  vi.mocked(readSkillSourceUpdate).mockResolvedValue({
    kind: 'update',
    update: { source_id: SOURCE.id, name: 'factory-skills', applied_revision: APPLIED, available_revision: FETCHED, patch: PATCH, truncated: false },
  });
});

async function sourceRow(name: string) {
  return screen.findByRole('group', { name });
}

describe('FactoryTeamSources', () => {
  it('checks every source for updates when it opens, and a failed check shows on its own row only', async () => {
    catalog = [SOURCE, OTHER];
    codingApi.refreshSkillSource.mockImplementation(async (id: string) => {
      if (id === OTHER.id) throw Object.assign(new Error('Skill source cache is unavailable; reconnect the source'), { status: 409 });
      catalog = catalog.map((source) => (source.id === id ? UPDATED : source));
      return UPDATED;
    });
    render(<Draft />);

    const factorySkills = await sourceRow('factory-skills');
    expect(await within(factorySkills).findByText('Update available')).toBeVisible();
    expect(codingApi.refreshSkillSource.mock.calls.map(([id]) => id).sort()).toEqual([OTHER.id, SOURCE.id].sort());
    /* The sources are read again once the checks record what they fetched. */
    expect(codingApi.skillLibrary).toHaveBeenCalledTimes(2);
    expect(within(factorySkills).getByText('https://github.com/northwind/factory-skills')).toBeVisible();
    expect(within(factorySkills).getByText((_text, node) => node?.textContent === 'Revision 3f2a91c' && node.tagName === 'SPAN')).toBeVisible();
    expect(within(factorySkills).getByRole('button', { name: 'Apply' })).toBeEnabled();
    expect(within(factorySkills).getByText('Updates every project that uses factory-skills')).toBeVisible();
    expect(within(factorySkills).queryByRole('alert')).toBeNull();

    const platform = await sourceRow('platform-guides');
    expect(within(platform).getByRole('alert')).toHaveTextContent('Couldn’t check for updates: Skill source cache is unavailable; reconnect the source');
    expect(within(platform).queryByText('Update available')).toBeNull();
    expect(within(platform).queryByRole('button', { name: 'Apply' })).toBeNull();
    expect(screen.getByRole('switch', { name: 'platform-guide in auth' })).toBeEnabled();
    expect(screen.getByRole('button', { name: /Add a source/ })).toBeEnabled();
  });

  it("shows a folder source under the home folder as ~/…, with the whole path in its title, and a Git URL as it is", async () => {
    catalog = [SOURCE, OTHER];
    render(<Draft />);
    const platform = await sourceRow('platform-guides');
    const folder = within(platform).getByText('~/platform-guides');
    expect(folder.tagName).toBe('CODE');
    expect(folder).toHaveAttribute('title', '/Users/me/platform-guides');
    expect(within(platform).queryByText('/Users/me/platform-guides')).toBeNull();
    const url = within(await sourceRow('factory-skills')).getByText('https://github.com/northwind/factory-skills');
    expect(url).toHaveAttribute('title', 'https://github.com/northwind/factory-skills');
  });

  it('shows a check that answered with a failed fetch on its row', async () => {
    codingApi.refreshSkillSource.mockResolvedValue({ ...SOURCE, error: 'fatal: could not read from remote repository' });
    render(<Draft />);
    const row = await sourceRow('factory-skills');
    expect(await within(row).findByRole('alert')).toHaveTextContent('Couldn’t check for updates: fatal: could not read from remote repository');
    expect(within(row).queryByText('Update available')).toBeNull();
  });

  it('shows no Update available while the source is on its fetched revision', async () => {
    codingApi.refreshSkillSource.mockResolvedValue(SOURCE);
    render(<Draft />);
    const row = await sourceRow('factory-skills');
    await waitFor(() => expect(codingApi.refreshSkillSource).toHaveBeenCalledOnce());
    expect(within(row).queryByText('Update available')).toBeNull();
    expect(within(row).queryByRole('button', { name: 'Show changes' })).toBeNull();
    expect(within(row).queryByRole('button', { name: 'Apply' })).toBeNull();
    expect(within(row).queryByText(/Updates every project/)).toBeNull();
  });

  it("toggles the update's changes, drawn in the diff view with their counts and revisions", async () => {
    const user = userEvent.setup();
    render(<Draft />);
    const row = await sourceRow('factory-skills');
    const show = await within(row).findByRole('button', { name: 'Show changes' });
    expect(show).toHaveAttribute('aria-expanded', 'false');

    await user.click(show);
    expect(show).toHaveAttribute('aria-expanded', 'true');
    expect(readSkillSourceUpdate).toHaveBeenCalledWith(SOURCE.id, expect.any(AbortSignal));
    const file = await within(row).findByRole('group', { name: 'Changes in kickoff-ticket/SKILL.md' });
    expect(within(file).getByText('kickoff-ticket/SKILL.md')).toBeVisible();
    expect(within(file).getByText('+3')).toBeVisible();
    expect(within(file).getByText('−2')).toBeVisible();
    expect(within(file).getByText('3f2a91c → 8c04d7e')).toBeVisible();
    const diff = within(file).getByRole('table', { name: 'File diff' });
    expect(within(diff).getAllByRole('row').map((line) => line.textContent)).toEqual([
      '@@ -14,4 +14,5 @@ ## Before you open a PR',
      '1414 1. Rebase on the base branch and resolve any conflicts.',
      '15-2. Run the unit tests for the files you changed.',
      '16-3. Open the PR as a draft.',
      '15+2. Run the auth tests with `make test-auth` and fix every failure.',
      '16+3. Run the unit tests for the files you changed.',
      '17+4. Open the PR as a draft, with the test summary in its body.',
      '1718 Never push to the base branch.',
    ]);
    expect(within(row).queryByText(/too long to show in full/)).toBeNull();

    await user.click(show);
    expect(show).toHaveAttribute('aria-expanded', 'false');
    expect(within(row).queryByRole('group', { name: 'Changes in kickoff-ticket/SKILL.md' })).toBeNull();
  });

  it('says so when the patch was cut', async () => {
    const user = userEvent.setup();
    vi.mocked(readSkillSourceUpdate).mockResolvedValue({
      kind: 'update',
      update: { source_id: SOURCE.id, name: 'factory-skills', applied_revision: APPLIED, available_revision: FETCHED, patch: PATCH.slice(0, 400), truncated: true },
    });
    render(<Draft />);
    const row = await sourceRow('factory-skills');
    await user.click(await within(row).findByRole('button', { name: 'Show changes' }));
    expect(await within(row).findByText('This update is too long to show in full, so the changes stop here.')).toBeVisible();
    expect(within(row).getByRole('group', { name: 'Changes in kickoff-ticket/SKILL.md' })).toBeVisible();
  });

  it("shows the update read's 409 refusal on the row in its own words", async () => {
    const user = userEvent.setup();
    vi.mocked(readSkillSourceUpdate).mockResolvedValue({ kind: 'refused', refusal: 'skill_source_unavailable' });
    render(<Draft />);
    const row = await sourceRow('factory-skills');
    await user.click(await within(row).findByRole('button', { name: 'Show changes' }));
    expect(await within(row).findByRole('alert')).toHaveTextContent('This source’s copy on this computer is gone. Reconnect it in Code’s Skills Library.');
    expect(within(row).queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('offers Try again when the update read fails without a refusal', async () => {
    const user = userEvent.setup();
    vi.mocked(readSkillSourceUpdate).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    render(<Draft />);
    const row = await sourceRow('factory-skills');
    await user.click(await within(row).findByRole('button', { name: 'Show changes' }));
    expect(await within(row).findByRole('alert')).toHaveTextContent('Couldn’t load the changes.');
    await user.click(within(row).getByRole('button', { name: 'Try again' }));
    expect(await within(row).findByRole('group', { name: 'Changes in kickoff-ticket/SKILL.md' })).toBeVisible();
    expect(readSkillSourceUpdate).toHaveBeenCalledTimes(2);
  });

  it("offers no Show changes until the Factory's skill layer read answers", async () => {
    layers({ status: 'unavailable' });
    render(<Draft />);
    const row = await sourceRow('factory-skills');
    expect(await within(row).findByRole('button', { name: 'Apply' })).toBeVisible();
    expect(within(row).queryByRole('button', { name: 'Show changes' })).toBeNull();
    expect(readSkillSourceUpdate).not.toHaveBeenCalled();
  });

  it('applies the update for every project, then reads the sources and the layers again', async () => {
    const user = userEvent.setup();
    render(<Draft />);
    const row = await sourceRow('factory-skills');
    await user.click(await within(row).findByRole('button', { name: 'Show changes' }));
    await within(row).findByRole('group', { name: 'Changes in kickoff-ticket/SKILL.md' });
    const reads = codingApi.skillLibrary.mock.calls.length;

    await user.click(within(row).getByRole('button', { name: 'Apply' }));
    expect(codingApi.applySkillSource).toHaveBeenCalledExactlyOnceWith(SOURCE.id);
    await waitFor(() => expect(within(row).queryByText('Update available')).toBeNull());
    expect(codingApi.skillLibrary.mock.calls.length).toBe(reads + 1);
    expect(reloadLayers).toHaveBeenCalledOnce();
    expect(within(row).getByText((_text, node) => node?.textContent === 'Revision 8c04d7e' && node.tagName === 'SPAN')).toBeVisible();
    expect(within(row).queryByRole('group', { name: 'Changes in kickoff-ticket/SKILL.md' })).toBeNull();
    expect(codingApi.updateProject).not.toHaveBeenCalled();
  });

  it("shows Apply's refusal on its row and keeps the update", async () => {
    const user = userEvent.setup();
    codingApi.applySkillSource.mockRejectedValue(Object.assign(
      new Error('The update removes an item used by billing; remove it from the project first'), { status: 409 },
    ));
    render(<Draft />);
    const row = await sourceRow('factory-skills');
    await user.click(await within(row).findByRole('button', { name: 'Apply' }));
    expect(await within(row).findByRole('alert')).toHaveTextContent(
      'Couldn’t apply the update: The update removes an item used by billing; remove it from the project first',
    );
    expect(within(row).getByText('Update available')).toBeVisible();
    expect(reloadLayers).not.toHaveBeenCalled();
  });

  it("switches a skill in the dialog's draft only, with no write of its own", async () => {
    const user = userEvent.setup();
    render(<Draft initial={KICKOFF_ON} />);
    const releaseNotes = await screen.findByRole('switch', { name: 'release-notes in auth' });
    expect(releaseNotes).not.toBeChecked();
    expect(screen.getByRole('switch', { name: 'kickoff-ticket in auth' })).toBeChecked();

    await user.click(releaseNotes);
    expect(releaseNotes).toBeChecked();
    expect(JSON.parse(screen.getByRole('status', { name: 'Draft' }).textContent!)).toEqual([
      { source_id: SOURCE.id, enabled_paths: ['kickoff-ticket/SKILL.md', 'release-notes/SKILL.md'] },
    ]);
    await user.click(screen.getByRole('switch', { name: 'kickoff-ticket in auth' }));
    await user.click(releaseNotes);
    expect(JSON.parse(screen.getByRole('status', { name: 'Draft' }).textContent!)).toEqual([]);
    expect(codingApi.setProjectSkillSource).not.toHaveBeenCalled();
    expect(codingApi.setSkillSourceProjects).not.toHaveBeenCalled();
    expect(codingApi.updateProject).not.toHaveBeenCalled();
  });

  it("labels a switched-on skill whose team copy wins for this project with its layer", async () => {
    const user = userEvent.setup();
    render(<Draft initial={KICKOFF_ON} />);
    const kickoff = await screen.findByRole('switch', { name: 'kickoff-ticket in auth' });
    expect(screen.getByText('Team · factory-skills · replaces the built-in')).toBeVisible();

    /* release-notes is no Factory skill, so the layer read names it nowhere. */
    await user.click(screen.getByRole('switch', { name: 'release-notes in auth' }));
    expect(screen.getAllByText(/^Team · /)).toHaveLength(1);

    await user.click(kickoff);
    expect(screen.queryByText('Team · factory-skills · replaces the built-in')).toBeNull();
  });

  it('shows no layer for a switched-on skill whose saved layer is the built-in', async () => {
    layers({
      status: 'ready',
      layers: { ...LAYERS, projects: LAYERS.projects.map((answer) => (answer.project_id === AUTH_PROJECT_ID
        ? { ...answer, skills: { ...answer.skills, 'kickoff-ticket': { ...TEAM, layer: 'built_in', source_id: null, source_name: null, replaced: [] } } }
        : answer)) },
    });
    render(<Draft initial={KICKOFF_ON} />);
    expect(await screen.findByRole('switch', { name: 'kickoff-ticket in auth' })).toBeChecked();
    expect(screen.queryByText(/^Team · /)).toBeNull();
  });

  it("opens a skill in Factory's reader by its slug, for this project", async () => {
    const user = userEvent.setup();
    const onOpenSkill = vi.fn();
    render(<Draft onOpenSkill={onOpenSkill} />);
    await user.click(await screen.findByRole('button', { name: 'kickoff-ticket' }));
    expect(onOpenSkill).toHaveBeenCalledExactlyOnceWith('kickoff-ticket', AUTH_PROJECT_ID);
  });

  it('names a skill as plain text when nothing opens the reader', async () => {
    render(<Draft />);
    await screen.findByRole('switch', { name: 'kickoff-ticket in auth' });
    expect(screen.queryByRole('button', { name: 'kickoff-ticket' })).toBeNull();
    expect(screen.getByText('kickoff-ticket')).toBeVisible();
  });

  it('adds a source through the add route and lists it without checking it', async () => {
    const user = userEvent.setup();
    const added: SkillLibrarySource = { ...OTHER, name: 'factory-skills-test', repository: '/Users/me/factory-skills-test' };
    codingApi.addSkillSource.mockImplementation(async () => {
      catalog = [...catalog, added];
      return added;
    });
    pickCodeFolder.mockResolvedValue({ ok: true, path: '/Users/me/factory-skills-test' });
    render(<Draft />);
    await sourceRow('factory-skills');
    await waitFor(() => expect(codingApi.refreshSkillSource).toHaveBeenCalledOnce());

    await user.click(screen.getByRole('button', { name: /Add a source/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a source' });
    const add = within(dialog).getByRole('button', { name: 'Add source' });
    expect(add).toBeDisabled();
    await user.click(within(dialog).getByRole('button', { name: /Choose folder/ }));
    expect(within(dialog).getByRole('textbox', { name: 'Git URL or folder' })).toHaveValue('/Users/me/factory-skills-test');
    await user.type(within(dialog).getByRole('textbox', { name: /^Name/ }), 'factory-skills-test');
    await user.click(add);

    expect(codingApi.addSkillSource).toHaveBeenCalledExactlyOnceWith({
      name: 'factory-skills-test', repository: '/Users/me/factory-skills-test', branch: 'main',
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await sourceRow('factory-skills-test')).toBeVisible();
    expect(codingApi.refreshSkillSource).toHaveBeenCalledOnce();
  });

  it("keeps the add dialog open with the add route's refusal", async () => {
    const user = userEvent.setup();
    codingApi.addSkillSource.mockRejectedValue(Object.assign(
      new Error('No skills, instructions, or workflows were found in that repository'), { status: 409 },
    ));
    render(<Draft />);
    await user.click(await screen.findByRole('button', { name: /Add a source/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a source' });
    await user.type(within(dialog).getByRole('textbox', { name: 'Git URL or folder' }), 'https://github.com/acme/empty');
    await user.click(within(dialog).getByRole('button', { name: 'Add source' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('No skills, instructions, or workflows were found in that repository');
    expect(within(dialog).getByRole('button', { name: 'Add source' })).toBeEnabled();
  });

  it('says when there is no team source yet', async () => {
    catalog = [];
    render(<Draft />);
    expect(await screen.findByText('No team sources yet.')).toBeVisible();
    expect(codingApi.refreshSkillSource).not.toHaveBeenCalled();
  });
});
