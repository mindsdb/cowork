import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import '../cowork/styles/globals.css';
import '../styles.css';
import '../cowork/styles/tailwind.css';
import { EditorView } from '@codemirror/view';

import { FACTORY_SKILL_LAYERS_PATH } from '../../shared/factory-contract';
import Sidebar from '../cowork/components/Sidebar';
import { FactoryProjectSettingsProvider } from '../cowork/factory/projectSettings/FactoryProjectSettings';
import { ToastProvider } from '../cowork/components/ui/Toast';
import SkillsView from '../cowork/views/SkillsView';
import { AUTH, BILLING, SCENARIO_LAYERS, skillLayerRoute } from './skill-layers-scenario';

/* Cowork's Skills library in the team skills boards' scenario, on top of
   the skill layer boards' one (skill-layers-scenario.ts): your own feature,
   which replaces the built-in everywhere, your own kickoff-ticket for
   billing, a weekly-report of your own, and the Built-in section folded
   open, with the organization's managed security beside the packaged one.
   Factory's picked project is auth, and two team sources are switched on
   there. factory-skills is a folder at /Users/alex/code/factory-skills on main at
   3f2a91c with coordinator, kickoff-ticket and release-notes; its
   coordinator and kickoff-ticket replace those built-ins in auth, and it
   holds 2 uncommitted files. review-skills is a Git URL source at
   github.com/northwind/review-skills on main at 8c04d7e with standup-notes.
   The home folder is /Users/alex, so factory-skills' folder reads
   ~/code/factory-skills.

   Query flags:
   - ?folder= picks factory-skills' status line: `uncommitted` (the
     default: Edits not committed · 2 files), `clean` (no line), `update`
     (Update available), `branch` (the branch warning), `both` (2 files on
     another branch), `gone` (the clone is gone: the error line and no
     rows) or `failed` (a status read that failed).
   - ?git=update gives review-skills a fetched update (Update available).
   - ?adapted=standup-notes adds your full copy of review-skills'
     standup-notes, which is in effect in auth: the library lists the copy
     in the team skill's place, with the team's item in its `supersedes`,
     so the team row reads "Replaced by yours" with "Open yours".
   - ?project=none draws the page with no picked project.
   - ?editor=open opens kickoff-ticket's editor on its SKILL.md;
     ?editor=changed then saves an edit another writer beat, so the
     Changed on disk bar shows.
   - ?theme=dark for the dark pass, and ?scene=dependency-editor for the
     Factory editor boards.

   Open with `npm run dev:renderer` at /skills-library-fixture.html. The
   HTML entry sets the desktop bridge, and this module answers every read.
   Saves and switches don't reach a server. This entry is not an input of
   either production build. All data is synthetic. */

const parameters = new URLSearchParams(window.location.search);
const theme = parameters.get('theme') === 'dark' ? 'dark' : 'light';
// The Factory editor boards use the dark library at 1440 × 900 with ?theme=dark&scene=dependency-editor.
const dependencyEditor = parameters.get('scene') === 'dependency-editor';
const folderScene = parameters.get('folder') ?? 'uncommitted';
const gitUpdate = parameters.get('git') === 'update';
const adaptedStandup = parameters.get('adapted') === 'standup-notes';
const noProject = parameters.get('project') === 'none';
const editorScene = parameters.get('editor');
document.body.dataset.theme = theme;
document.body.dataset.skin = 'normal';
/* The window's own background, as the app paints it behind its transparent shell (styles.css). */
document.body.classList.add(theme === 'dark' ? 'gf-theme-dark' : 'gf-theme-light');
/* The board draws the Built-in section open, as a person who opened it once sees it. */
localStorage.setItem('anton:skills-builtin-open', 'true');

const DAY = 86_400_000;
const daysAgo = (days) => new Date(Date.now() - days * DAY).toISOString();
const OWN = { canEdit: true, canDelete: true, canDisable: true };
const READ_ONLY = { canEdit: false, canDelete: false, canDisable: false };
const FEATURE = 'Deliver a new capability through Start work, Build and Review.';
const KICKOFF = 'Plan, implement and verify an approved Factory work item on its branch, then hand the result to Review.';
const SECURITY = 'Review a reported security concern and verify the defensive change.';
const COORDINATOR = 'Coordinate a Factory project’s work and propose agents from its available context.';

/* Your own copies of Factory skills, as an adapt saves them. */
const yours = (label, description, projects, updatedDaysAgo) => ({
  label, description, declarative: 'Follow `replaced/built-in.md`, with these changes:\n\n- Keep it short.', enabled: true,
  isBuiltin: false, canEdit: true, factoryOnly: true, projects, capabilities: OWN, updatedAt: daysAgo(updatedDaysAgo),
  adaptation: { form: 'thin', state: 'up_to_date', adaptedFrom: 'v1', current: 'v1' },
});
/* A built-in no copy of yours names: the seeded copy, under its bare name. */
const seeded = (label, description) => ({
  label, description, declarative: 'Shipped.', enabled: true, isBuiltin: true, canEdit: false, projects: [],
  capabilities: { canEdit: false, canDelete: true, canDisable: false }, canAdapt: true,
});
/* The packaged built-in a copy of yours, or a managed skill, stands beside, under Factory's prefix. */
const packaged = (name, description) => ({
  label: `cowork-factory:${name}`, description, declarative: 'Shipped.', enabled: true, isBuiltin: true,
  factoryOnly: true, projects: [], capabilities: READ_ONLY,
});

const SKILLS = [
  { ...yours('feature', FEATURE, [], 2), ...(dependencyEditor && {
    adaptation: undefined,
    factoryAgents: 'start-work: start-work, build: build-lite, review: review-own-pr', factoryRequires: '',
  }) },
  yours('kickoff-ticket', KICKOFF, [BILLING.name], 1),
  { ...yours('weekly-report', 'Summarize the week’s merged PRs and open tickets for Monday’s sync.', [], 5),
    factoryOnly: false, adaptation: undefined },
  seeded('coordinator', COORDINATOR),
  seeded('debug', 'Find the cause of a reported failure and verify the repair.'),
  packaged('feature', FEATURE),
  packaged('kickoff-ticket', KICKOFF),
  seeded('review-own-pr', 'Verify the Factory work item’s changes, obtain the fix-plan decision and update its existing PRs.'),
  { ...packaged('security', SECURITY), label: 'security', section: 'org' },
  packaged('security', SECURITY),
  seeded('start-work', 'Draft and scope a Factory work item, obtain the ticket decision and hand it to its next agent.'),
];
const PROJECTS = [AUTH, BILLING];

const APPLIED = '3f2a91c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6';
const REVIEW_APPLIED = '8c04d7e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7';
const STANDUP = 'Draft the team’s standup notes from yesterday’s commits and reviews.';

/* ?adapted=standup-notes: your full copy of review-skills' standup-notes,
   adapted at its applied revision. */
const YOUR_STANDUP = {
  label: 'standup-notes', description: STANDUP, declarative: 'List yesterday’s merged PRs, then today’s plan.', enabled: true,
  isBuiltin: false, canEdit: true, projects: [], capabilities: OWN, updatedAt: daysAgo(0),
  adaptation: { form: 'copy', state: 'up_to_date', adaptedFrom: `team:src_8c04d7e1@${REVIEW_APPLIED}`, current: REVIEW_APPLIED },
};
if (adaptedStandup) SKILLS.push(YOUR_STANDUP);
const GONE = folderScene === 'gone';

/* factory-skills, a folder on this computer. Its id is the one auth's
   skill layer answer names, so its coordinator and kickoff-ticket replace
   those built-ins there. */
const FACTORY_SKILLS = {
  id: 'src_3f9a1c2e', name: 'factory-skills', kind: 'folder', repository: '/Users/alex/code/factory-skills', branch: 'main',
  current_revision: APPLIED, available_revision: APPLIED, update_available: false, last_checked_at: '2026-12-17T09:00:00Z',
  item_count: GONE ? 0 : 3, enabled_project_count: 1, diff: '',
  error: GONE ? "the skill source's clone is missing; reconnect it" : null,
};
/* review-skills, a Git URL source. */
const REVIEW_SKILLS = {
  id: 'src_8c04d7e1', name: 'review-skills', kind: 'git', repository: 'https://github.com/northwind/review-skills', branch: 'main',
  current_revision: REVIEW_APPLIED, available_revision: gitUpdate ? 'a91e3b20c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9' : REVIEW_APPLIED,
  update_available: gitUpdate, last_checked_at: '2026-12-17T09:00:00Z', item_count: 1, enabled_project_count: 1,
  diff: gitUpdate ? ' standup-notes/SKILL.md | 3 ++-' : '', error: null,
};
const teamItem = (source, path, name, description) => ({
  id: `${source.id}:${path}/SKILL.md`, kind: 'skill', name, description, origin: 'team',
  source_id: source.id, source_name: source.name, path: `${path}/SKILL.md`,
  version: source.current_revision, enabled: true, enabled_project_ids: [AUTH.id],
});
const FACTORY_ITEMS = GONE ? [] : [
  teamItem(FACTORY_SKILLS, 'skills/coordinator', 'coordinator', COORDINATOR),
  teamItem(FACTORY_SKILLS, 'skills/kickoff-ticket', 'kickoff-ticket', KICKOFF),
  teamItem(FACTORY_SKILLS, 'skills/release-notes', 'release-notes', 'Draft the release notes from the PRs merged since the last tag.'),
];
const REVIEW_ITEMS = [
  teamItem(REVIEW_SKILLS, 'standup-notes', 'standup-notes', STANDUP),
];
/* Your copy as Code mode's catalog lists it while it is in effect: one of
   yours, under its `adapted:` id, with the team's item it replaces. */
const ADAPTED_STANDUP = {
  id: 'adapted:standup-notes', kind: 'skill', name: 'standup-notes', description: STANDUP, origin: 'personal',
  source_id: null, source_name: 'Yours', path: 'standup-notes', version: YOUR_STANDUP.updatedAt, enabled: true,
  enabled_project_ids: [], supersedes: REVIEW_ITEMS,
};
const TEAM_LIBRARY = {
  sources: [FACTORY_SKILLS, REVIEW_SKILLS], items: [...FACTORY_ITEMS, ...(adaptedStandup ? [ADAPTED_STANDUP] : REVIEW_ITEMS)],
};

/* The skill layer read: the skill layer boards' answer, with auth's
   coordinator won by factory-skills too. */
const AUTH_KICKOFF = SCENARIO_LAYERS.projects.find((answer) => answer.project_id === AUTH.id).skills['kickoff-ticket'];
const TEAM_LAYERS = {
  ...SCENARIO_LAYERS,
  projects: SCENARIO_LAYERS.projects.map((answer) => (answer.project_id !== AUTH.id ? answer
    : { ...answer, skills: { ...answer.skills, coordinator: AUTH_KICKOFF } })),
};
const layersFor = (projectId) => (projectId === null ? TEAM_LAYERS
  : { ...TEAM_LAYERS, projects: TEAM_LAYERS.projects.filter((answer) => answer.project_id === projectId) });

/* factory-skills' folder as the folder status read answers it, for each ?folder= scene. */
const UNCOMMITTED = { uncommitted: ['skills/kickoff-ticket/SKILL.md', 'skills/kickoff-ticket/references/checklist.md'], uncommitted_count: 2 };
const FOLDER_STATUS = {
  clean: {},
  uncommitted: UNCOMMITTED,
  update: { unapplied_commit: true },
  branch: { branch: 'feature/review-rules', on_source_branch: false },
  both: { ...UNCOMMITTED, branch: 'feature/review-rules', on_source_branch: false },
};
const folderStatus = () => ({
  source_id: FACTORY_SKILLS.id, branch: 'main', on_source_branch: true, uncommitted: [], uncommitted_count: 0,
  unapplied_commit: false, ...FOLDER_STATUS[folderScene],
});

/* kickoff-ticket's folder in the working tree, as the team skill folder read answers it. */
const KICKOFF_FILES = {
  'SKILL.md': [
    '---', 'name: kickoff-ticket', `description: ${KICKOFF}`, 'metadata:', '  cowork.builtin: "kickoff-ticket"', '---',
    '', '# Build', '', 'Before each step, read the team\'s checklist in `references/checklist.md`.', '',
    '1. **Build plan.** Read the work item and its ticket. Write the plan page with its scope, checks and parts.',
    '2. **Code.** Implement the plan on the work item\'s branch. Run `pnpm test auth` before each commit.',
    '3. **Sign-off.** Append what you built to the description, then open the Sign-off ask.', '',
  ].join('\n'),
  'references/checklist.md': '# Checklist\n\n- The auth tests pass.\n- The PR names the work item.\n',
};
const fileSha = (path, content) => [...`${path}:${content.length}`].map((c) => c.charCodeAt(0).toString(16)).join('').padEnd(64, '0').slice(0, 64);
const kickoffDocument = (path = 'SKILL.md', content = KICKOFF_FILES[path]) => ({
  item_id: FACTORY_ITEMS[1].id, source_id: FACTORY_SKILLS.id, skill_path: 'skills/kickoff-ticket',
  files: Object.entries(KICKOFF_FILES).map(([file, text]) => ({ path: file, size: text.length, sha256: fileSha(file, text) })),
  selected_path: path, content, sha256: fileSha(path, content),
});
/* standup-notes, as Code's read-only skill view reads it. */
const STANDUP_DOCUMENT = {
  item: REVIEW_ITEMS[0], files: [REVIEW_ITEMS[0].path], selected_path: REVIEW_ITEMS[0].path,
  content: `---\nname: standup-notes\ndescription: ${REVIEW_ITEMS[0].description}\n---\n# Standup notes\n\nList yesterday's merged PRs and reviews, then today's plan.\n`,
};

/* auth's Project, as Code mode's Project read answers it: its switched-on team skills. */
const AUTH_PROJECT = {
  id: AUTH.id, name: AUTH.name,
  skill_sources: [
    { source_id: FACTORY_SKILLS.id, enabled_paths: ['skills/coordinator/SKILL.md', 'skills/kickoff-ticket/SKILL.md', 'skills/release-notes/SKILL.md'] },
    { source_id: REVIEW_SKILLS.id, enabled_paths: [REVIEW_ITEMS[0].path] },
  ],
};

const refusal = (status, code, detail) => Response.json({ detail }, { status, headers: { 'X-MindsHub-Error-Code': code } });

window.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, location.href);
  const path = url.pathname.replace(/\/$/, '');
  const folderRoute = path.endsWith(`/coding/skills/sources/${FACTORY_SKILLS.id}/folder`);
  if (folderRoute && folderScene === 'failed') {
    return refusal(409, 'skill_folder_unavailable', 'The folder ~/code/factory-skills is gone.');
  }
  if (path.endsWith('/coding/skills/library/folder') && init?.method === 'PUT') {
    /* ?editor=changed: another writer saved the file first. */
    if (editorScene === 'changed') return refusal(409, 'skill_file_changed', 'The file changed on disk since it was read.');
    const write = JSON.parse(String(init.body));
    return Response.json(kickoffDocument(write.path, write.content));
  }
  const body = folderRoute ? folderStatus()
    : path.endsWith('/coding/skills/library/folder') ? kickoffDocument(url.searchParams.get('path') ?? 'SKILL.md')
    : path.endsWith('/coding/skills/library/content') ? STANDUP_DOCUMENT
    : path.endsWith('/coding/skills/library') ? TEAM_LIBRARY
    : path.endsWith(`/coding/projects/${AUTH.id}`) ? AUTH_PROJECT
    : path.endsWith(FACTORY_SKILL_LAYERS_PATH) ? layersFor(url.searchParams.get('project_id'))
    : skillLayerRoute(url) ?? (path.endsWith('/skills') ? { skills: SKILLS, canShare: false }
      : path.endsWith('/skills/sharing-capabilities') ? { enabled: false }
        : path.endsWith('/hub/teams') ? { reachable: true, teams: [] }
          : path.endsWith('/projects') ? PROJECTS
            : undefined);
  return body === undefined
    ? new Response('{}', { status: 404, headers: { 'Content-Type': 'application/json' } })
    : Response.json(body);
};

/* Runs `act` once `find` returns an element, then stops watching. */
function whenDrawn(find, act) {
  const watcher = new MutationObserver(() => {
    const found = find();
    if (!found) return;
    watcher.disconnect();
    act(found);
  });
  watcher.observe(document.body, { childList: true, subtree: true });
}

/* ?editor=open clicks kickoff-ticket's Edit once the page draws it.
   ?editor=changed then adds a blank line at the end and saves, which the
   write refuses as changed on disk. */
if (editorScene === 'open' || editorScene === 'changed') {
  whenDrawn(() => document.querySelector('button[aria-label="Edit kickoff-ticket"]'), (edit) => {
    edit.click();
    if (editorScene !== 'changed') return;
    whenDrawn(() => document.querySelector('[role="dialog"] .cm-content'), (content) => {
      const view = EditorView.findFromDOM(content);
      view?.dispatch({ changes: { from: view.state.doc.length, insert: '\n' } });
      whenDrawn(
        () => [...document.querySelectorAll('[role="dialog"] button')].find((button) => button.textContent === 'Save' && !button.disabled),
        (save) => save.click(),
      );
    });
  });
}

/* Three recent tasks in the side bar, as the board's Cowork shell lists them. */
const TASKS = ['Summarize the Q4 pipeline review', 'Draft the onboarding email', 'Compare vector database options']
  .map((title, index) => ({ id: `task-${index}`, title, status: 'idle', updatedAt: daysAgo(index + 1) }));

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <ToastProvider>
      <div data-shot="window" style={{ display: 'flex', width: 'calc(100vw - 18px)', height: 'calc(100vh - 18px)', margin: 9, gap: 9, overflow: 'hidden' }}>
        <Sidebar tasks={TASKS} onNavigate={() => {}} activeRoute="skills" showWorkspaceSwitch showFactory factoryDot
          activeWorkspace="cowork" onWorkspaceChange={() => {}} showCompare serverOnline onToggleCollapsed={() => {}} />
        <main style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
          {/* App's Project settings opener, so the status line offers Open Project settings. */}
          <FactoryProjectSettingsProvider connections={[]} defaultEngineId="" defaultModel="" models={[]} modelMeta={{}}
            skillScopeKey="fixture" onOpenConnectors={() => {}} onOpenSkills={() => {}}>
            <SkillsView factoryEnabled={dependencyEditor} onCreateWithCowork={() => {}} onTryInChat={() => {}}
              skillScopeKey="fixture" pickedProjectId={noProject ? null : AUTH.id} />
          </FactoryProjectSettingsProvider>
        </main>
      </div>
    </ToastProvider>
  </StrictMode>,
);
