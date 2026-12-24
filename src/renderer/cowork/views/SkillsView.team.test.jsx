import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { EditorView } from '@codemirror/view';
import userEvent from '@testing-library/user-event';
import { AUTH_ANSWER, AUTH_PROJECT_ID, BILLING_PROJECT_ID, LAYERS, TEAM } from '../factory/skills/skillLayerFixtures';
import { resetFactoryVersionStoreForTests } from '../factory/useFactoryVersion';
import { TEAM_SKILL_FOLDERS_MARKER } from '../code/skillFolderContract';
import { ADAPT_TEAM_THIN_HEADER } from '../lib/skillAdaptContract';

const mocks = vi.hoisted(() => ({
  authFetch: vi.fn(),
  reload: vi.fn(),
  toast: vi.fn(),
  reloadLayers: vi.fn(),
  useSkillLayers: vi.fn(),
  skillLibrary: vi.fn(),
  project: vi.fn(),
  /* The skill scope each library read ran under. */
  scopeSeen: vi.fn(),
  skillSourceFolder: vi.fn(),
  teamSkillFolder: vi.fn(),
  writeTeamSkillFolder: vi.fn(),
  skillDocument: vi.fn(),
  adaptSkillAndSync: vi.fn(),
  openProjectSettings: vi.fn(),
}));
const skillState = vi.hoisted(() => ({ skills: [] }));
/* isMac: the Markdown editor and the skill editor name their shortcuts by
   it. homeDir: the team skill editor names a folder under it with "~". */
const hostState = vi.hoisted(() => ({ isWeb: false, isMac: () => true, homeDir: '/Users/me' }));
const layerRead = vi.hoisted(() => ({ load: { status: 'unavailable' } }));

vi.mock('../api', () => ({
  BASE: 'http://localhost/api/v1',
  SHORT_REQUEST_TIMEOUT_MS: 5_000,
  authFetch: mocks.authFetch,
  fetchProjects: vi.fn(async () => []),
  uploadSkillFile: vi.fn(),
  fetchSkillSharingCapabilities: vi.fn(async () => ({ enabled: false })),
  fetchMindsHubTeams: vi.fn(async () => ({ reachable: true, teams: [] })),
}));

vi.mock('../lib/skillsStore', () => ({
  useSkills: () => ({ skills: skillState.skills, catalogueStatus: 'loaded', reload: mocks.reload }),
  useSkillNames: () => new Set(skillState.skills.map((skill) => skill.label)),
  saveSkillAndSync: vi.fn(),
  deleteSkillAndSync: vi.fn(),
  adaptSkillAndSync: (...args) => mocks.adaptSkillAndSync(...args),
  resetSkillAndSync: vi.fn(),
  setSkillEnabledForMeAndSync: vi.fn(),
}));

/* The hook's own read and version gate are tested in useSkillLayers.test.tsx. */
vi.mock('../factory/skills/useSkillLayers', () => ({
  useSkillLayers: (options) => {
    mocks.useSkillLayers(options);
    return { load: layerRead.load, reload: mocks.reloadLayers };
  },
}));

/* Code mode's library and Project reads answer what each test sets; the
   rest of the client stays real. */
vi.mock('../code/api', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    codingApi: {
      ...actual.codingApi, skillLibrary: mocks.skillLibrary, project: mocks.project,
      skillSourceFolder: mocks.skillSourceFolder, teamSkillFolder: mocks.teamSkillFolder,
      writeTeamSkillFolder: mocks.writeTeamSkillFolder, skillDocument: mocks.skillDocument,
    },
  };
});

/* The library hook stays real; the wrapper records the scope it reads under. */
vi.mock('../code/useSkillLibrary', async (importOriginal) => {
  const actual = await importOriginal();
  const { useContext } = await import('react');
  return {
    ...actual,
    useSkillLibrary: (...args) => {
      const scope = useContext(actual.SkillScopeContext);
      if (args[1]?.enabled !== false) mocks.scopeSeen(scope);
      return actual.useSkillLibrary(...args);
    },
  };
});

/* App's provider opens Project settings; its own tests live beside it. */
vi.mock('../factory/projectSettings/FactoryProjectSettings', () => ({
  useOpenFactoryProjectSettingsIfMounted: () => mocks.openProjectSettings,
}));

vi.mock('../components/ui/Toast', () => ({
  useToastManager: () => ({ add: mocks.toast }),
}));

vi.mock('../../platform/host', () => ({ host: hostState }));

import SkillsView from './SkillsView';
import { resetSkillLibraryCache } from '../code/useSkillLibrary';

const READ_ONLY = { canEdit: false, canDelete: false, canDisable: false };
const OWN = { canEdit: true, canDelete: true, canDisable: true };
const ACCOUNT = 'user-1:me@example.test:org-1';
const OTHER_PROJECT_ID = '9b8a7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';

/* LAYERS gives auth the team's kickoff-ticket and the user's own
   review-own-pr, whose `projects` field names auth and billing. */
const packaged = (name) => ({
  label: `cowork-factory:${name}`, description: `The packaged ${name}.`, declarative: 'Shipped.', enabled: true,
  isBuiltin: true, factoryOnly: true, projects: [], capabilities: READ_ONLY,
});
const yourReview = {
  label: 'review-own-pr', description: 'Verify the Factory work item’s changes.', declarative: 'Mine.', enabled: true,
  isBuiltin: false, canEdit: true, factoryOnly: true, projects: ['auth', 'billing'], capabilities: OWN,
};
const weeklyReport = {
  label: 'weekly-report', description: 'Summarize the week.', declarative: 'Summarize.', enabled: true,
  isBuiltin: false, canEdit: true, projects: [], capabilities: OWN,
};
const SKILLS = [yourReview, weeklyReport, packaged('kickoff-ticket'), packaged('review-own-pr')];

const source = (id, name, fields = {}) => ({
  id, name, kind: 'folder', repository: `/Users/me/src/${name}`, branch: 'main',
  current_revision: '3f2a91c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6', available_revision: '3f2a91c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6',
  update_available: false, last_checked_at: '2026-12-13T09:00:00Z', item_count: 0, enabled_project_count: 1, diff: '', error: null,
  ...fields,
});
const item = (sourceRow, name, enabledIn, kind = 'skill') => ({
  id: `${sourceRow.id}:${name}/SKILL.md`, kind, name, description: `The team's ${name}.`, origin: 'team',
  source_id: sourceRow.id, source_name: sourceRow.name, path: `${name}/SKILL.md`, version: sourceRow.current_revision,
  enabled: false, enabled_project_ids: enabledIn,
});

/* factory-skills is skillLayerFixtures' TEAM source. auth switches on its
   kickoff-ticket and review-own-pr, and its house-rules instructions;
   billing switches on its release-notes. */
const FACTORY_SKILLS = source('src_3f9a1c2e', 'factory-skills');
const PLATFORM = source('src_platform', 'platform-skills', { kind: 'git', branch: 'release', current_revision: '8c04d7e1f2a3b4c5d6e7' });
/* Bound to auth, but its clone is gone, so it lists no items. */
const GONE = source('src_gone', 'ops-skills', { error: 'The skill source’s clone is missing.' });
/* Switched on in billing only. */
const DESIGN = source('src_design', 'design-skills');

const FACTORY_ITEMS = [
  item(FACTORY_SKILLS, 'review-own-pr', [AUTH_PROJECT_ID]),
  item(FACTORY_SKILLS, 'kickoff-ticket', [AUTH_PROJECT_ID]),
  item(FACTORY_SKILLS, 'release-notes', [BILLING_PROJECT_ID]),
  item(FACTORY_SKILLS, 'house-rules', [AUTH_PROJECT_ID], 'instructions'),
];
const PLATFORM_ITEMS = [item(PLATFORM, 'deploy-check', [AUTH_PROJECT_ID])];
const DESIGN_ITEMS = [item(DESIGN, 'figma-handoff', [BILLING_PROJECT_ID])];

/* What the library read and each Project's read answer. */
const library = { page: { sources: [], items: [] } };
const projects = new Map();

function serve({ sources, items, bindings }) {
  library.page = { sources, items };
  projects.set(AUTH_PROJECT_ID, { id: AUTH_PROJECT_ID, name: 'auth', skill_sources: bindings });
}

function serveMarkers(markers) {
  mocks.authFetch.mockImplementation(async () => Response.json({
    factory_api_version: '0123456789ab', factory_api_markers: markers,
  }));
}

function renderPage(props = {}) {
  return render(<SkillsView skillScopeKey={ACCOUNT} pickedProjectId={AUTH_PROJECT_ID} {...props} />);
}

function teamGroup(name) {
  return screen.getByRole('region', { name: `Team skills from ${name}` });
}

function teamGroupNames() {
  return screen.queryAllByRole('region', { name: /^Team skills from / }).map((group) => group.getAttribute('aria-label'));
}

function builtInRow(name) {
  return within(screen.getByRole('region', { name: 'Built-in' })).getByRole('article', { name: new RegExp(`^${name}`) });
}

/* The texts in a row's badges, in order, or null when the row draws none.
   A library row draws them after its name, in its title line; a team row
   draws them in its own line under the description. */
function badges(row) {
  const holder = within(row).queryByTestId('skill-badges');
  if (holder) return [...holder.children].map((child) => child.textContent);
  const texts = [];
  for (let node = row.querySelector('[data-item-activator]')?.nextElementSibling; node; node = node.nextElementSibling) {
    texts.push(node.textContent);
  }
  return texts.length ? texts : null;
}

beforeEach(() => {
  vi.clearAllMocks();
  resetFactoryVersionStoreForTests();
  resetSkillLibraryCache();
  serveMarkers(['skill-layers', TEAM_SKILL_FOLDERS_MARKER]);
  hostState.isWeb = false;
  layerRead.load = { status: 'ready', layers: LAYERS };
  skillState.skills = SKILLS;
  mocks.reload.mockResolvedValue({ ok: true, skills: SKILLS });
  projects.clear();
  serve({ sources: [FACTORY_SKILLS], items: FACTORY_ITEMS, bindings: [] });
  mocks.skillLibrary.mockImplementation(async () => library.page);
  mocks.project.mockImplementation(async (id) => {
    const found = projects.get(id);
    if (!found) throw new Error('Project not found');
    return found;
  });
  mocks.skillSourceFolder.mockImplementation(async (id) => folderStatus(id));
  /* The Built-in section drawn open, as a person who opened it once sees it. */
  localStorage.setItem('anton:skills-builtin-open', 'true');
});

/* A folder with nothing agents don't run: on the source's branch, no edits, no new commit. */
function folderStatus(sourceId, fields = {}) {
  return {
    source_id: sourceId, branch: 'main', on_source_branch: true, uncommitted: [], uncommitted_count: 0,
    unapplied_commit: false, ...fields,
  };
}

describe('The Skills page with no picked project', () => {
  it('says to pick a project, draws no team group and reads no team skill', async () => {
    renderPage({ pickedProjectId: null });
    expect(await screen.findByText('Pick a project in Factory to see its team skills.')).toBeInTheDocument();
    expect(teamGroupNames()).toEqual([]);
    expect(mocks.skillLibrary).not.toHaveBeenCalled();
    expect(mocks.project).not.toHaveBeenCalled();
    expect(badges(builtInRow('kickoff-ticket'))).toEqual(['Built-in']);
  });
});

describe("The Skills page's team groups for the picked project", () => {
  it('draws no team group for a project with no team source, and keeps the built-in rows', async () => {
    projects.set(OTHER_PROJECT_ID, { id: OTHER_PROJECT_ID, name: 'empty', skill_sources: [] });
    renderPage({ pickedProjectId: OTHER_PROJECT_ID });
    await waitFor(() => expect(mocks.project).toHaveBeenCalledWith(OTHER_PROJECT_ID));
    await waitFor(() => expect(mocks.skillLibrary).toHaveBeenCalledWith(OTHER_PROJECT_ID));
    expect(teamGroupNames()).toEqual([]);
    expect(screen.queryByText(/Pick a project/)).toBeNull();
    expect(badges(builtInRow('kickoff-ticket'))).toEqual(['Built-in']);
    expect(badges(builtInRow('review-own-pr'))).toEqual(['Built-in']);
    expect(screen.getByText('4 skills')).toBeInTheDocument();
  });

  it("lists one source's two team skills switched on for the project, with its branch and short revision", async () => {
    serve({
      sources: [FACTORY_SKILLS], items: FACTORY_ITEMS,
      bindings: [{ source_id: FACTORY_SKILLS.id, enabled_paths: ['kickoff-ticket/SKILL.md', 'review-own-pr/SKILL.md', 'house-rules/SKILL.md'] }],
    });
    renderPage();
    const group = await screen.findByRole('region', { name: 'Team skills from factory-skills' });
    expect(within(group).getByText('factory-skills')).toBeInTheDocument();
    expect(within(group).getByTestId('team-source-revision')).toHaveTextContent('main · 3f2a91c');
    const rows = within(group).getAllByRole('article');
    // By name; the instructions item and billing's release-notes are no rows here.
    expect(rows.map((row) => row.getAttribute('aria-label'))).toEqual(['kickoff-ticket', 'review-own-pr']);
    for (const row of rows) {
      expect(within(row).getByText('Team')).toBeInTheDocument();
      expect(within(row).queryByRole('switch')).toBeNull();
    }
    expect(within(rows[0]).getByText("The team's kickoff-ticket.")).toBeInTheDocument();
    // The Team badge under the description, and the picked project at the right.
    expect(badges(rows[0])).toEqual(['Team']);
    expect(within(rows[0]).getByTestId('team-skill-project')).toHaveTextContent('auth');
    expect(within(group).getByTestId('section-count')).toHaveTextContent('2 skills');
    expect(screen.getByText('6 skills')).toBeInTheDocument();
    expect(mocks.skillLibrary).toHaveBeenCalledWith(AUTH_PROJECT_ID);
  });

  it('leaves out a source switched off for the project', async () => {
    serve({
      sources: [FACTORY_SKILLS, DESIGN], items: [...FACTORY_ITEMS, ...DESIGN_ITEMS],
      bindings: [{ source_id: FACTORY_SKILLS.id, enabled_paths: ['kickoff-ticket/SKILL.md'] }],
    });
    renderPage();
    await screen.findByRole('region', { name: 'Team skills from factory-skills' });
    expect(teamGroupNames()).toEqual(['Team skills from factory-skills']);
    expect(screen.queryByRole('article', { name: 'figma-handoff' })).toBeNull();
  });

  it("keeps a bound source whose clone is gone, with the build's own sentence, Open Project settings and no rows", async () => {
    const user = userEvent.setup();
    serve({
      sources: [GONE], items: [],
      bindings: [{ source_id: GONE.id, enabled_paths: ['checks/SKILL.md'] }],
    });
    renderPage();
    const group = await screen.findByRole('region', { name: 'Team skills from ops-skills' });
    const line = within(group).getByTestId('team-source-gone');
    expect(line).toHaveTextContent('Cowork can’t read this source’s copy. Reconnect it in Project settings.');
    expect(line).not.toHaveTextContent('clone is missing');
    expect(within(group).queryAllByRole('article')).toEqual([]);
    expect(within(group).queryByTestId('section-count')).toBeNull();
    expect(within(group).queryByTestId('team-folder-status')).toBeNull();
    await user.click(within(line).getByRole('button', { name: 'Open Project settings' }));
    expect(mocks.openProjectSettings).toHaveBeenCalledExactlyOnceWith(AUTH_PROJECT_ID, expect.objectContaining({ section: 'skills' }));
  });

  it('leaves out a source whose clone is gone when the project keeps a binding with no paths left', async () => {
    serve({
      sources: [FACTORY_SKILLS, GONE], items: FACTORY_ITEMS,
      bindings: [{ source_id: GONE.id, enabled_paths: [] }],
    });
    renderPage();
    await screen.findByRole('region', { name: 'Team skills from factory-skills' });
    await waitFor(() => expect(mocks.project).toHaveBeenCalled());
    await act(() => new Promise((resolve) => { setTimeout(resolve, 0); }));
    expect(teamGroupNames()).toEqual(['Team skills from factory-skills']);
  });

  it("says why the library can't be read when no page is held, and shows the groups once Retry answers", async () => {
    const user = userEvent.setup();
    mocks.skillLibrary.mockRejectedValueOnce(new Error('The sidecar stopped.'));
    serve({
      sources: [FACTORY_SKILLS], items: FACTORY_ITEMS,
      bindings: [{ source_id: FACTORY_SKILLS.id, enabled_paths: ['kickoff-ticket/SKILL.md'] }],
    });
    renderPage();
    const alert = await screen.findByText('Team skills couldn’t load: The sidecar stopped.');
    expect(teamGroupNames()).toEqual([]);
    // RetryAlert holds the message and its Retry in one line.
    await user.click(within(alert.parentElement).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('region', { name: 'Team skills from factory-skills' })).toBeInTheDocument();
    expect(screen.queryByText(/Team skills couldn’t load/)).toBeNull();
  });

  it("keeps the library's groups and says why when the project's own read fails", async () => {
    mocks.project.mockRejectedValue(new Error('The project read failed.'));
    serve({
      sources: [FACTORY_SKILLS, GONE], items: FACTORY_ITEMS,
      bindings: [{ source_id: GONE.id, enabled_paths: ['checks/SKILL.md'] }],
    });
    renderPage();
    expect(await screen.findByText('Team skills couldn’t load: The project read failed.')).toBeInTheDocument();
    // The items alone decide, so the gone source the project binds has no group.
    expect(teamGroupNames()).toEqual(['Team skills from factory-skills']);
  });

  it('leaves out a source whose clone is gone when the project does not bind it', async () => {
    serve({ sources: [FACTORY_SKILLS, GONE], items: FACTORY_ITEMS, bindings: [] });
    renderPage();
    await screen.findByRole('region', { name: 'Team skills from factory-skills' });
    await waitFor(() => expect(mocks.project).toHaveBeenCalled());
    expect(teamGroupNames()).toEqual(['Team skills from factory-skills']);
  });

  it('draws one group for each of two sources, in the library order', async () => {
    serve({
      sources: [FACTORY_SKILLS, PLATFORM], items: [...FACTORY_ITEMS, ...PLATFORM_ITEMS],
      bindings: [
        { source_id: FACTORY_SKILLS.id, enabled_paths: ['kickoff-ticket/SKILL.md', 'review-own-pr/SKILL.md'] },
        { source_id: PLATFORM.id, enabled_paths: ['deploy-check/SKILL.md'] },
      ],
    });
    renderPage();
    await screen.findByRole('region', { name: 'Team skills from platform-skills' });
    expect(teamGroupNames()).toEqual(['Team skills from factory-skills', 'Team skills from platform-skills']);
    const platform = teamGroup('platform-skills');
    expect(within(platform).getByTestId('team-source-revision')).toHaveTextContent('release · 8c04d7e');
    expect(within(platform).getAllByRole('article').map((row) => row.getAttribute('aria-label'))).toEqual(['deploy-check']);
    // The team groups come first, then the user's own skills, then the Built-in section.
    const order = [teamGroup('platform-skills'), screen.getByRole('article', { name: 'weekly-report' }), screen.getByRole('region', { name: 'Built-in' })];
    expect(order[0].compareDocumentPosition(order[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(order[1].compareDocumentPosition(order[2]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('filters the team rows with the search, and counts them', async () => {
    const user = userEvent.setup();
    serve({
      sources: [FACTORY_SKILLS, PLATFORM], items: [...FACTORY_ITEMS, ...PLATFORM_ITEMS],
      bindings: [
        { source_id: FACTORY_SKILLS.id, enabled_paths: ['kickoff-ticket/SKILL.md', 'review-own-pr/SKILL.md'] },
        { source_id: PLATFORM.id, enabled_paths: ['deploy-check/SKILL.md'] },
      ],
    });
    renderPage();
    await screen.findByRole('region', { name: 'Team skills from platform-skills' });
    expect(screen.getByText('7 skills')).toBeInTheDocument();
    await user.type(screen.getByPlaceholderText('Search skills'), 'deploy');
    expect(teamGroupNames()).toEqual(['Team skills from platform-skills']);
    expect(screen.getByRole('article', { name: 'deploy-check' })).toBeInTheDocument();
    expect(screen.getByText('1 of 7 skills')).toBeInTheDocument();
    await user.clear(screen.getByPlaceholderText('Search skills'));
    // A source's name matches its rows too.
    await user.type(screen.getByPlaceholderText('Search skills'), 'factory-skills');
    expect(teamGroupNames()).toEqual(['Team skills from factory-skills']);
    expect(screen.getByText('2 of 7 skills')).toBeInTheDocument();
  });
});

describe("A built-in's line when a team skill holds its name in the picked project", () => {
  it('reads "Replaced in auth by factory-skills" where the team skill wins, and not where yours wins', async () => {
    serve({
      sources: [FACTORY_SKILLS], items: FACTORY_ITEMS,
      bindings: [{ source_id: FACTORY_SKILLS.id, enabled_paths: ['kickoff-ticket/SKILL.md', 'review-own-pr/SKILL.md'] }],
    });
    renderPage();
    await screen.findByRole('region', { name: 'Team skills from factory-skills' });
    const kickoff = builtInRow('kickoff-ticket');
    expect(kickoff).toHaveAccessibleName('kickoff-ticket, Replaced in auth by factory-skills');
    expect(badges(kickoff)).toEqual(['Replaced in auth by factory-skills', 'Open the team’s']);
    // auth's review-own-pr is the user's own copy, which wins over the team's.
    const review = builtInRow('review-own-pr');
    expect(badges(review)).toEqual(['Built-in']);
    expect(review).toHaveAccessibleName('review-own-pr');
  });

  it("opens the team's skill from the built-in's row: the editor for a folder source", async () => {
    const user = userEvent.setup();
    mocks.teamSkillFolder.mockResolvedValue({
      item_id: FACTORY_ITEMS[1].id, source_id: FACTORY_SKILLS.id, skill_path: 'kickoff-ticket',
      files: [{ path: 'SKILL.md', size: 10, sha256: 'a'.repeat(64) }], selected_path: 'SKILL.md',
      content: '# Kickoff\n', sha256: 'a'.repeat(64),
    });
    serve({
      sources: [FACTORY_SKILLS], items: FACTORY_ITEMS,
      bindings: [{ source_id: FACTORY_SKILLS.id, enabled_paths: ['kickoff-ticket/SKILL.md'] }],
    });
    renderPage();
    await screen.findByRole('region', { name: 'Team skills from factory-skills' });
    await user.click(within(builtInRow('kickoff-ticket')).getByRole('button', { name: 'Open the team’s' }));
    expect(await screen.findByRole('dialog', { name: 'Edit kickoff-ticket' })).toBeInTheDocument();
    expect(mocks.teamSkillFolder).toHaveBeenCalledExactlyOnceWith(FACTORY_ITEMS[1].id, undefined);
  });

  it("opens the team's skill from the built-in's row read-only for a Git URL source", async () => {
    const user = userEvent.setup();
    const gitSource = { ...FACTORY_SKILLS, kind: 'git' };
    mocks.skillDocument.mockResolvedValue({
      item: FACTORY_ITEMS[1], files: ['kickoff-ticket/SKILL.md'], selected_path: 'kickoff-ticket/SKILL.md', content: 'Run it.\n',
    });
    serve({
      sources: [gitSource], items: FACTORY_ITEMS,
      bindings: [{ source_id: FACTORY_SKILLS.id, enabled_paths: ['kickoff-ticket/SKILL.md'] }],
    });
    renderPage();
    await screen.findByRole('region', { name: 'Team skills from factory-skills' });
    await user.click(within(builtInRow('kickoff-ticket')).getByRole('button', { name: 'Open the team’s' }));
    await waitFor(() => expect(mocks.skillDocument).toHaveBeenCalledWith(FACTORY_ITEMS[1].id, undefined));
    expect(mocks.teamSkillFolder).not.toHaveBeenCalled();
  });

  it("opens a folder source's skill read-only when the sidecar marks it as not actionable", async () => {
    const user = userEvent.setup();
    const kickoff = { ...FACTORY_ITEMS[1], actionable: false };
    mocks.skillDocument.mockResolvedValue({
      item: kickoff, files: ['kickoff-ticket/SKILL.md'], selected_path: 'kickoff-ticket/SKILL.md', content: 'Run it.\n',
    });
    serve({
      sources: [FACTORY_SKILLS], items: [FACTORY_ITEMS[0], kickoff, ...FACTORY_ITEMS.slice(2)],
      bindings: [{ source_id: FACTORY_SKILLS.id, enabled_paths: ['kickoff-ticket/SKILL.md'] }],
    });
    renderPage();
    await screen.findByRole('region', { name: 'Team skills from factory-skills' });
    await user.click(within(builtInRow('kickoff-ticket')).getByRole('button', { name: 'Open the team’s' }));
    await waitFor(() => expect(mocks.skillDocument).toHaveBeenCalledWith(kickoff.id, undefined));
    expect(mocks.teamSkillFolder).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: 'Edit kickoff-ticket' })).toBeNull();
  });

  it("offers no link where the page doesn't list the team's skill", async () => {
    serve({ sources: [FACTORY_SKILLS], items: [], bindings: [] });
    renderPage();
    await waitFor(() => expect(mocks.skillLibrary).toHaveBeenCalled());
    await waitFor(() => expect(badges(builtInRow('kickoff-ticket'))).toEqual(['Replaced in auth by factory-skills']));
  });

  it('reads the line for the picked project only', async () => {
    projects.set(BILLING_PROJECT_ID, { id: BILLING_PROJECT_ID, name: 'billing', skill_sources: [] });
    renderPage({ pickedProjectId: BILLING_PROJECT_ID });
    await waitFor(() => expect(mocks.project).toHaveBeenCalledWith(BILLING_PROJECT_ID));
    // billing's team kickoff-ticket can't be read, so the built-in keeps its badge.
    expect(badges(builtInRow('kickoff-ticket'))).toEqual(['Built-in']);
    expect(mocks.useSkillLayers).toHaveBeenCalledWith({ projectId: null, enabled: true });
  });
});

describe('The Skills page where team skills are not served', () => {
  it.each([
    ['a sidecar without the team skill folders marker', () => serveMarkers(['skill-layers'])],
    ['the web build', () => { hostState.isWeb = true; }],
    ['a page given no account scope', () => {}],
    ["a page given App's signed-out scope", () => {}],
  ])('keeps the page as it was on %s', async (name, arrange) => {
    arrange();
    serve({
      sources: [FACTORY_SKILLS], items: FACTORY_ITEMS,
      bindings: [{ source_id: FACTORY_SKILLS.id, enabled_paths: ['kickoff-ticket/SKILL.md'] }],
    });
    const scope = { 'a page given no account scope': undefined, "a page given App's signed-out scope": 'signed-out' };
    render(<SkillsView skillScopeKey={name in scope ? scope[name] : ACCOUNT} pickedProjectId={AUTH_PROJECT_ID} />);
    await screen.findByText('4 skills');
    /* Lets the version read, where one runs, answer before the checks. */
    await act(() => new Promise((resolve) => { setTimeout(resolve, 20); }));
    expect(teamGroupNames()).toEqual([]);
    expect(screen.queryByText(/Pick a project/)).toBeNull();
    expect(badges(builtInRow('kickoff-ticket'))).toEqual(['Built-in']);
    expect(mocks.skillLibrary).not.toHaveBeenCalled();
    expect(mocks.project).not.toHaveBeenCalled();
  });
});

describe("The Skills page's library read", () => {
  it("runs in the account's skill scope, never the signed-out one", async () => {
    serve({
      sources: [FACTORY_SKILLS], items: FACTORY_ITEMS,
      bindings: [{ source_id: FACTORY_SKILLS.id, enabled_paths: ['kickoff-ticket/SKILL.md'] }],
    });
    renderPage();
    await screen.findByRole('region', { name: 'Team skills from factory-skills' });
    expect(mocks.scopeSeen).toHaveBeenCalled();
    expect(new Set(mocks.scopeSeen.mock.calls.map(([scope]) => scope))).toEqual(new Set([ACCOUNT]));
  });
});

/* factory-skills is a folder source; platform-skills a Git URL source that
   holds a Factory name, kickoff-ticket, and another name, deploy-check.
   PLATFORM_WINS_KICKOFF is LAYERS with auth's kickoff-ticket won by
   platform-skills' team skill. */
const PLATFORM_WINS_KICKOFF = {
  ...LAYERS,
  projects: LAYERS.projects.map((answer) => (answer.project_id !== AUTH_PROJECT_ID ? answer : {
    ...AUTH_ANSWER,
    skills: { ...AUTH_ANSWER.skills, 'kickoff-ticket': { ...TEAM, source_id: 'src_platform', source_name: 'platform-skills' } },
  })),
};
const PLATFORM_KICKOFF = item(PLATFORM, 'kickoff-ticket', [AUTH_PROJECT_ID]);
const TEAM_PAGE = {
  sources: [FACTORY_SKILLS, PLATFORM],
  items: [...FACTORY_ITEMS, ...PLATFORM_ITEMS, PLATFORM_KICKOFF],
  bindings: [
    { source_id: FACTORY_SKILLS.id, enabled_paths: ['kickoff-ticket/SKILL.md'] },
    { source_id: PLATFORM.id, enabled_paths: ['deploy-check/SKILL.md', 'kickoff-ticket/SKILL.md'] },
  ],
};

function teamRow(source, name) {
  return within(teamGroup(source)).getByRole('article', { name });
}

describe("A team row's action", () => {
  it('is Edit for a folder source and Adapt for a Git URL source, never both', async () => {
    serve(TEAM_PAGE);
    renderPage();
    await screen.findByRole('region', { name: 'Team skills from platform-skills' });
    const folderRow = teamRow('factory-skills', 'kickoff-ticket');
    expect(within(folderRow).getByRole('button', { name: 'Edit kickoff-ticket' })).toHaveTextContent('Edit');
    expect(within(folderRow).queryByRole('button', { name: /Adapt/ })).toBeNull();
    for (const name of ['deploy-check', 'kickoff-ticket']) {
      const gitRow = teamRow('platform-skills', name);
      expect(within(gitRow).getByRole('button', { name: `Adapt ${name}` })).toHaveTextContent('Adapt');
      expect(within(gitRow).queryByRole('button', { name: /Edit/ })).toBeNull();
    }
  });

  it("is neither for an item the sidecar marks as not actionable, whose folder it can't walk", async () => {
    const [review, kickoff, ...rest] = FACTORY_ITEMS;
    const [deploy] = PLATFORM_ITEMS;
    serve({
      ...TEAM_PAGE,
      items: [review, { ...kickoff, actionable: false }, ...rest, { ...deploy, actionable: false }, PLATFORM_KICKOFF],
    });
    renderPage();
    await screen.findByRole('region', { name: 'Team skills from platform-skills' });
    expect(within(teamRow('factory-skills', 'kickoff-ticket')).queryByRole('button')).toBeNull();
    expect(within(teamRow('platform-skills', 'deploy-check')).queryByRole('button')).toBeNull();
    expect(badges(teamRow('platform-skills', 'deploy-check'))).toEqual(['Team']);
    expect(within(teamRow('platform-skills', 'kickoff-ticket')).getByRole('button', { name: 'Adapt kickoff-ticket' })).toBeInTheDocument();
  });

  it('is neither for a source whose listing names no kind', async () => {
    const unnamed = { ...FACTORY_SKILLS, kind: undefined };
    serve({ ...TEAM_PAGE, sources: [unnamed] });
    renderPage();
    await screen.findByRole('region', { name: 'Team skills from factory-skills' });
    const row = teamRow('factory-skills', 'kickoff-ticket');
    expect(within(row).queryByRole('button')).toBeNull();
    expect(mocks.skillSourceFolder).not.toHaveBeenCalled();
  });
});

describe("Adapt on a Git URL source's team skill", () => {
  async function openTeamAdapt(user, name) {
    await user.click(within(await screen.findByRole('region', { name: 'Team skills from platform-skills' }))
      .getByRole('button', { name: `Adapt ${name}` }));
    return screen.findByRole('dialog', { name: `Adapt ${name}` });
  }

  it("offers both forms where the picked project's answer gives the Factory name to this source's skill, and the thin form follows replaced/team.md", async () => {
    const user = userEvent.setup();
    mocks.adaptSkillAndSync.mockResolvedValue({ label: 'kickoff-ticket' });
    layerRead.load = { status: 'ready', layers: PLATFORM_WINS_KICKOFF };
    serve(TEAM_PAGE);
    renderPage();
    const dialog = await openTeamAdapt(user, 'kickoff-ticket');
    const radios = within(dialog).getAllByRole('radio');
    expect(radios.map((radio) => radio.textContent)).toEqual([
      expect.stringContaining('Start from the team’s version'), expect.stringContaining('Full copy'),
    ]);
    expect(radios[1]).toHaveTextContent('When platform-skills changes it, you see Update available and decide.');
    expect(within(dialog).queryByText(/is for Factory’s skills only/)).toBeNull();
    expect(radios[0]).toBeChecked();
    expect(radios[0]).toHaveTextContent('Yours follows the team’s skill and lists only your changes');
    await user.click(within(dialog).getByRole('button', { name: 'Continue' }));

    const editor = await screen.findByRole('dialog', { name: 'Adapt kickoff-ticket' });
    const body = within(editor).getByRole('textbox', { name: 'Instructions' });
    expect(body).toHaveValue(`${ADAPT_TEAM_THIN_HEADER}\n\n`);
    // The thin form reads nothing of the team's text.
    expect(mocks.skillDocument).not.toHaveBeenCalled();
    await user.click(body);
    await user.keyboard('{Control>}{End}{/Control}- Skip the plan review.');
    await user.click(within(editor).getByRole('button', { name: 'Save' }));
    expect(mocks.adaptSkillAndSync).toHaveBeenCalledExactlyOnceWith('kickoff-ticket', {
      form: 'thin', declarative: `${ADAPT_TEAM_THIN_HEADER}\n\n- Skip the plan review.`, teamItemId: PLATFORM_KICKOFF.id,
    });
  });

  it("offers only Full copy for another name, opened on the team's text at the applied revision", async () => {
    const user = userEvent.setup();
    mocks.adaptSkillAndSync.mockResolvedValue({ label: 'deploy-check' });
    mocks.skillDocument.mockResolvedValue({
      item: PLATFORM_ITEMS[0], files: ['deploy-check/SKILL.md'], selected_path: 'deploy-check/SKILL.md',
      content: '---\nname: deploy-check\ndescription: Check a deploy.\n---\nRun the checks.\n',
    });
    serve(TEAM_PAGE);
    renderPage();
    const dialog = await openTeamAdapt(user, 'deploy-check');
    const radios = within(dialog).getAllByRole('radio');
    expect(radios).toHaveLength(1);
    expect(radios[0]).toHaveTextContent('Full copy');
    expect(radios[0]).toBeChecked();
    await user.click(within(dialog).getByRole('button', { name: 'Continue' }));

    const editor = await screen.findByRole('dialog', { name: 'Adapt deploy-check' });
    expect(mocks.skillDocument).toHaveBeenCalledExactlyOnceWith(PLATFORM_ITEMS[0].id);
    expect(within(editor).getByRole('note')).toHaveTextContent('This is the team skill’s whole text.');
    const body = within(editor).getByRole('textbox', { name: 'Instructions' });
    expect(body.value.trim()).toBe('Run the checks.');
    await user.click(within(editor).getByRole('button', { name: 'Save' }));
    expect(mocks.adaptSkillAndSync).toHaveBeenCalledExactlyOnceWith('deploy-check', {
      form: 'copy', declarative: body.value, teamItemId: PLATFORM_ITEMS[0].id,
    });
  });

  it("shows a thin version the team's steps once the user clears Use inherited steps, from a file with Windows line endings", async () => {
    const user = userEvent.setup();
    serveMarkers(['skill-layers', TEAM_SKILL_FOLDERS_MARKER, 'skill-stage-steps']);
    mocks.skillDocument.mockResolvedValue({
      item: PLATFORM_KICKOFF, files: ['kickoff-ticket/SKILL.md'], selected_path: 'kickoff-ticket/SKILL.md',
      content: '---\r\nname: kickoff-ticket\r\nmetadata:\r\n  cowork.steps: "design: Design (stop)"\r\n---\r\nRun it.\r\n',
    });
    layerRead.load = { status: 'ready', layers: PLATFORM_WINS_KICKOFF };
    serve(TEAM_PAGE);
    renderPage({ factoryEnabled: true });
    const dialog = await openTeamAdapt(user, 'kickoff-ticket');
    await user.click(within(dialog).getByRole('radio', { name: /Start from the team/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Continue' }));

    const editor = within(await screen.findByRole('dialog', { name: 'Adapt kickoff-ticket' }));
    expect(editor.getByRole('textbox', { name: 'Instructions' })).toHaveValue(`${ADAPT_TEAM_THIN_HEADER}\n\n`);
    const inherit = await editor.findByRole('checkbox', { name: 'Use inherited steps' });
    expect(inherit).toBeChecked();
    await user.click(inherit);
    expect(editor.getByRole('textbox', { name: 'Steps' })).toHaveValue('design: Design (stop)');
  });

  it("opens a full copy with the team's step declaration, sends none while it is untouched, and sends an edit of it", async () => {
    const user = userEvent.setup();
    serveMarkers(['skill-layers', TEAM_SKILL_FOLDERS_MARKER, 'skill-stage-steps']);
    mocks.adaptSkillAndSync.mockRejectedValueOnce(new Error('Try again.')).mockResolvedValue({ label: 'kickoff-ticket' });
    mocks.skillDocument.mockResolvedValue({
      item: PLATFORM_KICKOFF, files: ['kickoff-ticket/SKILL.md'], selected_path: 'kickoff-ticket/SKILL.md',
      content: '---\nname: kickoff-ticket\nmetadata:\n  cowork.steps: "design: Design (stop), risks: Risks"\n---\nRun it.\n',
    });
    serve(TEAM_PAGE);
    renderPage({ factoryEnabled: true });
    const dialog = await openTeamAdapt(user, 'kickoff-ticket');
    await user.click(within(dialog).getByRole('radio', { name: /Full copy/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Continue' }));

    const editor = within(await screen.findByRole('dialog', { name: 'Adapt kickoff-ticket' }));
    const steps = await editor.findByRole('textbox', { name: 'Steps' });
    expect(steps).toHaveValue('design: Design (stop), risks: Risks');
    expect(steps).toBeEnabled();
    expect(editor.getByRole('checkbox', { name: 'Use inherited steps' })).not.toBeChecked();
    const sent = { form: 'copy', declarative: 'Run it.\n', teamItemId: PLATFORM_KICKOFF.id };
    await user.click(editor.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.adaptSkillAndSync).toHaveBeenLastCalledWith('kickoff-ticket', sent));

    fireEvent.change(steps, { target: { value: 'design: Design (stop), risks: Risks, demo: Demo' } });
    await user.click(editor.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.adaptSkillAndSync).toHaveBeenLastCalledWith('kickoff-ticket', {
      ...sent, factorySteps: 'design: Design (stop), risks: Risks, demo: Demo',
    }));
  });

  it("offers only Full copy for a Factory name that another source's team skill wins in the picked project", async () => {
    const user = userEvent.setup();
    serve(TEAM_PAGE);
    renderPage();
    // LAYERS gives auth's kickoff-ticket to factory-skills, not platform-skills.
    const dialog = await openTeamAdapt(user, 'kickoff-ticket');
    expect(within(dialog).getAllByRole('radio').map((radio) => radio.textContent)).toEqual([expect.stringContaining('Full copy')]);
    expect(within(dialog).getByText('Start from the team’s version is for Factory’s skills only.')).toBeInTheDocument();
  });

  it.each([
    ['team_skill_unavailable', 409, 'Cowork can’t read this source’s copy. Reconnect it in Project settings.'],
    ['team_skill_unavailable', 503, 'The team’s skill source is changing or can’t be read right now. Try again in a moment.'],
    ['skill_name_taken', 409, 'You already have a skill named deploy-check. Rename or delete it to adapt the team’s.'],
    ['team_skill_mismatch', 422, 'This team skill isn’t named deploy-check anymore. Open the Skills page again and adapt it from there.'],
    ['team_skill_not_found', 404, 'This team skill is no longer in the Skills Library.'],
    ['team_skill_invalid', 422, 'The team’s skill can’t be copied: its SKILL.md isn’t text Cowork can read or has no frontmatter, or one of its files has a name Cowork can’t copy. Fix it in its source first.'],
    ['team_skill_too_large', 422, 'This team skill’s folder is too large to copy into your skills.'],
    ['team_name_unusable', 422, 'A skill name holds only lowercase letters, digits and single hyphens, so this team skill can’t be adapted under its name. Rename it in its source first.'],
    ['adapt_form_unavailable', 422, 'Start from the team’s version works only for a team skill that replaces a Factory skill. Choose Full copy instead.'],
    [null, 500, 'The sidecar said no.'],
  ])('says a %s (%s) refusal of the save in its own words', async (code, status, words) => {
    const user = userEvent.setup();
    mocks.adaptSkillAndSync.mockRejectedValue(Object.assign(new Error('The sidecar said no.'), { code, status }));
    mocks.skillDocument.mockResolvedValue({
      item: PLATFORM_ITEMS[0], files: ['deploy-check/SKILL.md'], selected_path: 'deploy-check/SKILL.md', content: 'Run the checks.\n',
    });
    serve(TEAM_PAGE);
    renderPage();
    const dialog = await openTeamAdapt(user, 'deploy-check');
    await user.click(within(dialog).getByRole('button', { name: 'Continue' }));
    const editor = await screen.findByRole('dialog', { name: 'Adapt deploy-check' });
    await user.click(within(editor).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledExactlyOnceWith({ title: words, type: 'danger' }));
  });

  it("offers only Full copy while the layer read that names Factory's skills hasn't answered", async () => {
    const user = userEvent.setup();
    layerRead.load = { status: 'unavailable' };
    serve(TEAM_PAGE);
    renderPage();
    const dialog = await openTeamAdapt(user, 'kickoff-ticket');
    expect(within(dialog).getAllByRole('radio').map((radio) => radio.textContent)).toEqual([expect.stringContaining('Full copy')]);
  });

  it("keeps the dialog open with the reason when the team's text can't be read", async () => {
    const user = userEvent.setup();
    mocks.skillDocument.mockRejectedValue(new Error('The skill source’s clone is missing.'));
    serve(TEAM_PAGE);
    renderPage();
    const dialog = await openTeamAdapt(user, 'deploy-check');
    await user.click(within(dialog).getByRole('button', { name: 'Continue' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('The skill source’s clone is missing.');
    expect(screen.queryByRole('textbox', { name: 'Instructions' })).toBeNull();
  });
});

describe("A folder source's status line", () => {
  async function statusLine() {
    const group = await screen.findByRole('region', { name: 'Team skills from factory-skills' });
    await waitFor(() => expect(mocks.skillSourceFolder).toHaveBeenCalledWith(FACTORY_SKILLS.id));
    return group;
  }

  it("shows a Git URL source's fetched update, with Open Project settings, and reads no folder for it", async () => {
    serve({ ...TEAM_PAGE, sources: [FACTORY_SKILLS, { ...PLATFORM, update_available: true }] });
    renderPage();
    const group = await screen.findByRole('region', { name: 'Team skills from platform-skills' });
    const line = await within(group).findByTestId('team-folder-status');
    expect(line).toHaveTextContent('Update available');
    expect(within(line).getByRole('button', { name: 'Open Project settings' })).toBeInTheDocument();
    await waitFor(() => expect(mocks.skillSourceFolder).toHaveBeenCalledWith(FACTORY_SKILLS.id));
    expect(mocks.skillSourceFolder).not.toHaveBeenCalledWith(PLATFORM.id);
  });

  it('says nothing for a folder that holds nothing agents miss, and reads no Git URL source', async () => {
    serve(TEAM_PAGE);
    renderPage();
    const group = await statusLine();
    await act(() => new Promise((resolve) => { setTimeout(resolve, 0); }));
    expect(within(group).queryByTestId('team-folder-status')).toBeNull();
    expect(mocks.skillSourceFolder).not.toHaveBeenCalledWith(PLATFORM.id);
    expect(within(teamGroup('platform-skills')).queryByTestId('team-folder-status')).toBeNull();
  });

  it.each([
    ['Edits not committed, with the count', { uncommitted: ['kickoff-ticket/SKILL.md'], uncommitted_count: 3 }, {},
      ['Edits not committed · 3 files'], null],
    ['Update available from a commit Apply hasn\u2019t taken', { unapplied_commit: true }, {}, ['Update available'], null],
    ['Update available from the listing', {}, { update_available: true }, ['Update available'], null],
    ['the branch warning', { branch: 'feature/notes', on_source_branch: false }, {},
      [], 'This folder is on feature/notes. Apply takes commits on main only.'],
    ['the branch warning for a detached HEAD', { branch: null, on_source_branch: false }, {},
      [], 'This folder has no branch checked out. Apply takes commits on main only.'],
    ['both states', { uncommitted_count: 1, uncommitted: ['kickoff-ticket/SKILL.md'], unapplied_commit: true }, {},
      ['Edits not committed · 1 file', 'Update available'], null],
    ['edits on another branch', { uncommitted_count: 2, uncommitted: ['a', 'b'], branch: 'feature/review-rules', on_source_branch: false }, {},
      ['Edits not committed · 2 files'], 'This folder is on feature/review-rules. Apply takes commits on main only.'],
  ])('shows %s as the first line in the box, with Open Project settings', async (_name, status, sourceFields, tags, warning) => {
    mocks.skillSourceFolder.mockImplementation(async (id) => folderStatus(id, status));
    serve({ ...TEAM_PAGE, sources: [{ ...FACTORY_SKILLS, ...sourceFields }, PLATFORM] });
    renderPage();
    const group = await statusLine();
    const line = await within(group).findByTestId('team-folder-status');
    // Each state is its own amber tag, and the line comes before the rows.
    expect([...line.querySelectorAll('.work-picks-copy-badge')].map((tag) => tag.textContent)).toEqual(tags);
    expect(line).not.toHaveTextContent('Agents keep running');
    if (warning) expect(line).toHaveTextContent(warning);
    expect(within(line).getByRole('button', { name: 'Open Project settings' })).toBeInTheDocument();
    const row = within(group).getByRole('article', { name: 'kickoff-ticket' });
    expect(line.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows a failed read with Retry and keeps the rows, then the status once Retry answers', async () => {
    const user = userEvent.setup();
    mocks.skillSourceFolder.mockRejectedValueOnce(new Error('The folder is gone.'));
    serve(TEAM_PAGE);
    renderPage();
    const group = await statusLine();
    const line = await within(group).findByTestId('team-folder-status');
    expect(line).toHaveTextContent('The folder’s status couldn’t be read: The folder is gone.');
    expect(within(group).getByRole('article', { name: 'kickoff-ticket' })).toBeInTheDocument();

    mocks.skillSourceFolder.mockImplementation(async (id) => folderStatus(id, { unapplied_commit: true }));
    await user.click(within(line).getByRole('button', { name: 'Retry' }));
    expect(await within(group).findByText('Update available')).toBeInTheDocument();
  });

  it.each([
    ['skill_folder_unavailable', 409, 'The source’s folder can’t be read: it moved, isn’t a Git working tree, or its history lacks the applied commit.', true],
    ['skill_folder_git_unreadable', 503, 'Cowork couldn’t read this folder’s Git state.', true],
    ['skill_source_not_found', 404, 'This skill’s source is no longer in the Skills Library.', false],
  ])('says a %s refusal of the status read in its own words, with Retry only where a later read can answer', async (code, status, words, retry) => {
    const refused = Object.assign(new Error(`The sidecar's English for ${code}.`), { status, code });
    mocks.skillSourceFolder.mockRejectedValue(refused);
    serve(TEAM_PAGE);
    renderPage();
    const group = await statusLine();
    const line = await within(group).findByTestId('team-folder-status');
    // A coded refusal says what failed itself, so the line doesn't lead with a second "couldn't be read".
    expect(line.textContent).toBe(`${words}${retry ? 'Retry' : ''}`);
    expect(line).not.toHaveTextContent('English');
    expect(within(line).queryByRole('button', { name: 'Retry' }) !== null).toBe(retry);
    expect(within(group).getByRole('article', { name: 'kickoff-ticket' })).toBeInTheDocument();
  });

  it("shows the clone-gone line with Open Project settings and no Retry when the status read finds the source's clone gone", async () => {
    const user = userEvent.setup();
    const refused = Object.assign(new Error('The clone is gone.'), { status: 409, code: 'skill_source_unavailable' });
    mocks.skillSourceFolder.mockRejectedValue(refused);
    serve(TEAM_PAGE);
    renderPage();
    const group = await statusLine();
    const line = await within(group).findByTestId('team-source-gone');
    expect(line).toHaveTextContent('Cowork can’t read this source’s copy. Reconnect it in Project settings.');
    expect(within(group).queryByTestId('team-folder-status')).toBeNull();
    expect(within(line).queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(within(group).getByRole('article', { name: 'kickoff-ticket' })).toBeInTheDocument();
    await user.click(within(line).getByRole('button', { name: 'Open Project settings' }));
    expect(mocks.openProjectSettings).toHaveBeenCalledExactlyOnceWith(AUTH_PROJECT_ID, expect.objectContaining({ section: 'skills' }));
  });

  it("shows the clone-gone line in place of a status an earlier read holds once a read finds the clone gone", async () => {
    mocks.skillSourceFolder.mockImplementation(async (id) => folderStatus(id, { unapplied_commit: true }));
    serve(TEAM_PAGE);
    renderPage();
    const group = await statusLine();
    expect(await within(group).findByText('Update available')).toBeInTheDocument();

    mocks.skillSourceFolder.mockRejectedValue(
      Object.assign(new Error('The clone is gone.'), { status: 409, code: 'skill_source_unavailable' }),
    );
    act(() => { fireEvent.focus(window); });
    expect(await within(group).findByTestId('team-source-gone')).toHaveTextContent(
      'Cowork can’t read this source’s copy. Reconnect it in Project settings.',
    );
    expect(within(group).queryByTestId('team-folder-status')).toBeNull();
    expect(within(group).queryByText('Update available')).toBeNull();
    expect(within(group).getByRole('article', { name: 'kickoff-ticket' })).toBeInTheDocument();
  });

  it('reads the folder again when the window takes the focus', async () => {
    serve(TEAM_PAGE);
    renderPage();
    const group = await statusLine();
    const reads = mocks.skillSourceFolder.mock.calls.length;
    mocks.skillSourceFolder.mockImplementation(async (id) => folderStatus(id, { uncommitted: ['a'], uncommitted_count: 1 }));
    act(() => { fireEvent.focus(window); });
    expect(await within(group).findByText('Edits not committed · 1 file')).toBeInTheDocument();
    expect(mocks.skillSourceFolder.mock.calls.length).toBe(reads + 1);
  });

  it("opens the picked project's settings at Skills, and reads the library, the project and the folder again once they close", async () => {
    const user = userEvent.setup();
    mocks.skillSourceFolder.mockImplementation(async (id) => folderStatus(id, { unapplied_commit: true }));
    serve(TEAM_PAGE);
    renderPage();
    const group = await statusLine();
    await user.click(await within(group).findByRole('button', { name: 'Open Project settings' }));
    expect(mocks.openProjectSettings).toHaveBeenCalledExactlyOnceWith(AUTH_PROJECT_ID, {
      workspace: 'cowork', section: 'skills', onClose: expect.any(Function),
    });

    const reads = {
      library: mocks.skillLibrary.mock.calls.length, project: mocks.project.mock.calls.length,
      folder: mocks.skillSourceFolder.mock.calls.length,
    };
    mocks.skillSourceFolder.mockImplementation(async (id) => folderStatus(id));
    act(() => { mocks.openProjectSettings.mock.calls[0][1].onClose(); });
    await waitFor(() => expect(within(group).queryByTestId('team-folder-status')).toBeNull());
    expect(mocks.skillLibrary.mock.calls.length).toBeGreaterThan(reads.library);
    expect(mocks.project.mock.calls.length).toBeGreaterThan(reads.project);
    expect(mocks.skillSourceFolder.mock.calls.length).toBeGreaterThan(reads.folder);
  });
});

describe("Edit on a folder source's team skill", () => {
  it('opens the editor on the working tree, and a save reads the folder status again', async () => {
    const user = userEvent.setup();
    const document = {
      item_id: FACTORY_ITEMS[1].id, source_id: FACTORY_SKILLS.id, skill_path: 'kickoff-ticket',
      files: [{ path: 'SKILL.md', size: 10, sha256: 'a'.repeat(64) }], selected_path: 'SKILL.md',
      content: '# Kickoff\n', sha256: 'a'.repeat(64),
    };
    mocks.teamSkillFolder.mockResolvedValue(document);
    mocks.writeTeamSkillFolder.mockImplementation(async (write) => ({ ...document, content: write.content, sha256: 'b'.repeat(64) }));
    serve(TEAM_PAGE);
    renderPage();
    await screen.findByRole('region', { name: 'Team skills from factory-skills' });
    await user.click(within(teamRow('factory-skills', 'kickoff-ticket')).getByRole('button', { name: 'Edit kickoff-ticket' }));

    const editor = await screen.findByRole('dialog', { name: 'Edit kickoff-ticket' });
    expect(within(editor).getByText('factory-skills · ~/src/factory-skills/kickoff-ticket')).toBeInTheDocument();
    await within(editor).findByRole('textbox', { name: 'Text of SKILL.md' }, { timeout: 3000 });
    expect(mocks.teamSkillFolder).toHaveBeenCalledExactlyOnceWith(FACTORY_ITEMS[1].id, undefined);
    const view = EditorView.findFromDOM(editor.querySelector('.cm-editor'));
    const reads = mocks.skillSourceFolder.mock.calls.length;
    mocks.skillSourceFolder.mockImplementation(async (id) => folderStatus(id, { uncommitted: ['kickoff-ticket/SKILL.md'], uncommitted_count: 1 }));
    act(() => view.dispatch({ changes: { from: view.state.doc.line(1).to, insert: '!' }, userEvent: 'input.type' }));
    await user.click(within(editor).getByRole('button', { name: 'Save' }));

    expect(mocks.writeTeamSkillFolder).toHaveBeenCalledExactlyOnceWith({
      item_id: FACTORY_ITEMS[1].id, path: 'SKILL.md', content: '# Kickoff!\n', base_sha256: 'a'.repeat(64),
    });
    await within(editor).findByText('Saved');
    await waitFor(() => expect(mocks.skillSourceFolder.mock.calls.length).toBe(reads + 1));
    // Saved, so Cancel asks nothing, and the group's line shows the read after the save.
    await user.click(within(editor).getByRole('button', { name: 'Cancel' }));
    expect(await within(teamGroup('factory-skills')).findByText('Edits not committed · 1 file')).toBeInTheDocument();
  });
});

/* Code mode's catalog, where the person's adapted copy of platform-skills'
   deploy-check is the one a Code task in auth loads: the copy in the team
   skill's place, under its `adapted:` id, with the team's item in its
   `supersedes` (cowork-server's SkillLibraryService.catalog). */
const YOUR_DEPLOY = {
  label: 'deploy-check', description: 'My deploy check.', declarative: 'Mine.', enabled: true,
  isBuiltin: false, canEdit: true, projects: [], capabilities: OWN,
  adaptation: { form: 'copy', state: 'up_to_date', adaptedFrom: `team:${PLATFORM.id}@${PLATFORM.current_revision}`, current: PLATFORM.current_revision },
};
/* The copy's `name` is its display name, which its frontmatter may set apart
   from its slug; its `path` is the slug, the person's skill's label. */
const adaptedCopy = (teamItem) => ({
  id: `adapted:${teamItem.name}`, kind: 'skill', name: `My ${teamItem.name}`, description: 'My deploy check.', origin: 'personal',
  source_id: null, source_name: 'Yours', path: teamItem.name, version: '2026-12-17T09:00:00+00:00', enabled: true,
  enabled_project_ids: [], supersedes: [teamItem],
});

describe('A team skill whose adapted copy is in effect in the picked project', () => {
  it('keeps its row, muted, with Replaced by yours and Open yours, and no Team badge, Edit or Adapt', async () => {
    const user = userEvent.setup();
    skillState.skills = [...SKILLS, YOUR_DEPLOY];
    serve({ ...TEAM_PAGE, items: [...FACTORY_ITEMS, adaptedCopy(PLATFORM_ITEMS[0]), PLATFORM_KICKOFF] });
    renderPage();
    const group = await screen.findByRole('region', { name: 'Team skills from platform-skills' });
    const row = within(group).getByRole('article', { name: 'deploy-check, Replaced by yours' });
    expect(badges(row)).toEqual(['Replaced by yours', 'Open yours']);
    expect(within(row).getByText('deploy-check')).toHaveClass('text-ink-3');
    expect(within(row).getByTestId('team-skill-project')).toHaveTextContent('auth');
    expect(within(row).queryByRole('button', { name: /Adapt|Edit/ })).toBeNull();
    // The team's other skill keeps its Team badge and Adapt, and the group counts both.
    expect(badges(teamRow('platform-skills', 'kickoff-ticket'))).toEqual(['Team']);
    expect(within(teamRow('platform-skills', 'kickoff-ticket')).getByRole('button', { name: 'Adapt kickoff-ticket' })).toBeInTheDocument();
    expect(within(group).getByTestId('section-count')).toHaveTextContent('2 skills');

    await user.click(within(row).getByRole('button', { name: 'Open yours' }));
    // The detail of the person's own copy, which edits.
    expect(await screen.findByRole('button', { name: 'Edit deploy-check' })).toBeInTheDocument();
  });

  it("keeps a folder source's row with no Edit", async () => {
    skillState.skills = [...SKILLS, { ...YOUR_DEPLOY, label: 'kickoff-ticket' }];
    const [review, kickoff, ...rest] = FACTORY_ITEMS;
    serve({ ...TEAM_PAGE, items: [review, adaptedCopy(kickoff), ...rest, ...PLATFORM_ITEMS, PLATFORM_KICKOFF] });
    renderPage();
    const group = await screen.findByRole('region', { name: 'Team skills from factory-skills' });
    const row = within(group).getByRole('article', { name: 'kickoff-ticket, Replaced by yours' });
    expect(within(row).queryByRole('button', { name: /Edit/ })).toBeNull();
  });

  it("opens the person's own skill, not a built-in under the copy's name", async () => {
    const user = userEvent.setup();
    const builtin = { ...packaged('deploy-check'), label: 'deploy-check', description: 'The packaged deploy-check.' };
    skillState.skills = [...SKILLS, builtin, YOUR_DEPLOY];
    serve({ ...TEAM_PAGE, items: [...FACTORY_ITEMS, adaptedCopy(PLATFORM_ITEMS[0]), PLATFORM_KICKOFF] });
    renderPage();
    const group = await screen.findByRole('region', { name: 'Team skills from platform-skills' });
    const row = within(group).getByRole('article', { name: 'deploy-check, Replaced by yours' });
    await user.click(within(row).getByRole('button', { name: 'Open yours' }));
    expect(await screen.findByRole('button', { name: 'Edit deploy-check' })).toBeInTheDocument();
  });

  it("offers no Open yours where the person's skills don't list the copy", async () => {
    serve({ ...TEAM_PAGE, items: [...FACTORY_ITEMS, adaptedCopy(PLATFORM_ITEMS[0]), PLATFORM_KICKOFF] });
    renderPage();
    const group = await screen.findByRole('region', { name: 'Team skills from platform-skills' });
    const row = within(group).getByRole('article', { name: 'deploy-check, Replaced by yours' });
    expect(badges(row)).toEqual(['Replaced by yours']);
  });
});
