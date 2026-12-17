import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { EditorView } from '@codemirror/view';
import userEvent from '@testing-library/user-event';
import { AUTH_PROJECT_ID, BILLING_PROJECT_ID, LAYERS } from '../factory/skills/skillLayerFixtures';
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
/* isMac: the Markdown editor and the skill editor name their shortcuts by it. */
const hostState = vi.hoisted(() => ({ isWeb: false, isMac: () => true }));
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

function badges(row) {
  const holder = within(row).queryByTestId('skill-badges');
  return holder ? [...holder.children].map((child) => child.textContent) : null;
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
    expect(await screen.findByText('Pick a project in Factory to see its team skills here.')).toBeInTheDocument();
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

  it('keeps a bound source whose clone is gone, with its error and no rows', async () => {
    serve({
      sources: [GONE], items: [],
      bindings: [{ source_id: GONE.id, enabled_paths: ['checks/SKILL.md'] }],
    });
    renderPage();
    const group = await screen.findByRole('region', { name: 'Team skills from ops-skills' });
    expect(within(group).getByText('This source can’t be read: The skill source’s clone is missing.')).toBeInTheDocument();
    expect(within(group).queryAllByRole('article')).toEqual([]);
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
    // The team groups sit between the user's own skills and the Built-in section.
    const order = [screen.getByRole('article', { name: 'weekly-report' }), teamGroup('factory-skills'), screen.getByRole('region', { name: 'Built-in' })];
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
    expect(badges(kickoff)).toEqual(['Replaced in auth by factory-skills']);
    // auth's review-own-pr is the user's own copy, which wins over the team's.
    const review = builtInRow('review-own-pr');
    expect(badges(review)).toEqual(['Built-in']);
    expect(review).toHaveAccessibleName('review-own-pr');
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
   holds a Factory name, kickoff-ticket, and another name, deploy-check. */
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

  it("offers both forms for a Factory skill's name, and the thin form follows replaced/team.md", async () => {
    const user = userEvent.setup();
    mocks.adaptSkillAndSync.mockResolvedValue({ label: 'kickoff-ticket' });
    serve(TEAM_PAGE);
    renderPage();
    const dialog = await openTeamAdapt(user, 'kickoff-ticket');
    const radios = within(dialog).getAllByRole('radio');
    expect(radios.map((radio) => radio.textContent)).toEqual([
      expect.stringContaining('Start from theirs (gets their updates)'), expect.stringContaining('Full copy'),
    ]);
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
      ['Edits not committed (3 files)', 'Agents keep running 3f2a91c.']],
    ['Update available from a commit Apply hasn\u2019t taken', { unapplied_commit: true }, {},
      ['Update available', 'Agents keep running 3f2a91c.']],
    ['Update available from the listing', {}, { update_available: true }, ['Update available']],
    ['the branch warning', { branch: 'feature/notes', on_source_branch: false }, {},
      ['The folder has feature/notes checked out. Apply takes commits on main only.']],
    ['the branch warning for a detached HEAD', { branch: null, on_source_branch: false }, {},
      ['The folder has no branch checked out. Apply takes commits on main only.']],
    ['both states', { uncommitted_count: 1, uncommitted: ['kickoff-ticket/SKILL.md'], unapplied_commit: true }, {},
      ['Edits not committed (1 file) · Update available']],
  ])('shows %s, with Open Project settings', async (_name, status, sourceFields, lines) => {
    mocks.skillSourceFolder.mockImplementation(async (id) => folderStatus(id, status));
    serve({ ...TEAM_PAGE, sources: [{ ...FACTORY_SKILLS, ...sourceFields }, PLATFORM] });
    renderPage();
    const group = await statusLine();
    const line = await within(group).findByTestId('team-folder-status');
    for (const text of lines) expect(line).toHaveTextContent(text);
    expect(within(line).getByRole('button', { name: 'Open Project settings' })).toBeInTheDocument();
    expect(within(group).getByRole('article', { name: 'kickoff-ticket' })).toBeInTheDocument();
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
    ['skill_folder_unavailable', 'The source’s folder can’t be read: it moved, isn’t a Git working tree, or its history lacks the applied commit.', true],
    ['skill_source_not_found', 'This skill’s source is no longer in the Skills Library.', false],
  ])('says a %s refusal of the status read in its own words, with Retry only where a later read can answer', async (code, words, retry) => {
    const refused = Object.assign(new Error(`The sidecar's English for ${code}.`), { status: 409, code });
    mocks.skillSourceFolder.mockRejectedValue(refused);
    serve(TEAM_PAGE);
    renderPage();
    const group = await statusLine();
    const line = await within(group).findByTestId('team-folder-status');
    expect(line).toHaveTextContent(`The folder’s status couldn’t be read: ${words}`);
    expect(line).not.toHaveTextContent('English');
    expect(within(line).queryByRole('button', { name: 'Retry' }) !== null).toBe(retry);
    expect(within(group).getByRole('article', { name: 'kickoff-ticket' })).toBeInTheDocument();
  });

  it('reads the folder again when the window takes the focus', async () => {
    serve(TEAM_PAGE);
    renderPage();
    const group = await statusLine();
    const reads = mocks.skillSourceFolder.mock.calls.length;
    mocks.skillSourceFolder.mockImplementation(async (id) => folderStatus(id, { uncommitted: ['a'], uncommitted_count: 1 }));
    act(() => { fireEvent.focus(window); });
    expect(await within(group).findByText('Edits not committed (1 file)')).toBeInTheDocument();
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

    const editor = await screen.findByRole('dialog', { name: 'kickoff-ticket' });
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
    // Saved, so Close asks nothing, and the group's line shows the read after the save.
    await user.click(within(editor).getAllByRole('button', { name: 'Close' }).at(-1));
    expect(await within(teamGroup('factory-skills')).findByText('Edits not committed (1 file)')).toBeInTheDocument();
  });
});
