import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import '../cowork/styles/globals.css';
import '../styles.css';
import '../cowork/styles/tailwind.css';
import Sidebar from '../cowork/components/Sidebar';
import { ToastProvider } from '../cowork/components/ui/Toast';
import SkillsView from '../cowork/views/SkillsView';
import { AUTH, AUTH_SKILL_SOURCES, BILLING, LIBRARY, skillLayerRoute } from './skill-layers-scenario';

/* Cowork's Skills library with each Factory skill's layer, in the ENG-5314
   boards' scenario (skill-layers-scenario.ts): your own feature, which
   replaces the built-in everywhere, your own kickoff-ticket for billing, a
   weekly-report of your own, and the Built-in section folded open with
   debug, review-own-pr and start-work, the packaged feature and
   kickoff-ticket your copies stand beside, and the organization's managed
   security beside the packaged security it replaces. Factory's picked
   project is auth, so the page lists auth's team skills: factory-skills'
   kickoff-ticket, which replaces the packaged kickoff-ticket there, with
   Adapt, and platform-skills' deploy-check and release-check from a folder
   on this computer, with Edit. ?folder= picks platform-skills' status line:
   `clean` (none, the default), `uncommitted` (Edits not committed),
   `update` (Update available), `branch` (the branch warning), `both` (all
   three) or `failed` (a status read that failed). ?editor=open opens
   deploy-check's editor on its SKILL.md. Open with
   `npm run dev:renderer` at /skills-library-fixture.html; ?theme=dark for
   the dark pass. F-SkillsLibrary-Layers draws it at 1440 by 1120. The HTML
   entry sets the desktop bridge, and this module answers every read. Saves
   and switches don't reach a server. This entry is not an input of either
   production build. */

const parameters = new URLSearchParams(window.location.search);
const theme = parameters.get('theme') === 'dark' ? 'dark' : 'light';
// The Factory editor boards use the dark library at 1440 × 900 with ?theme=dark&scene=dependency-editor.
const dependencyEditor = parameters.get('scene') === 'dependency-editor';
const folderScene = parameters.get('folder') ?? 'clean';
const editorOpen = parameters.get('editor') === 'open';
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
  seeded('debug', 'Find the cause of a reported failure and verify the repair.'),
  packaged('feature', FEATURE),
  packaged('kickoff-ticket', KICKOFF),
  seeded('review-own-pr', 'Verify the Factory work item’s changes, obtain the fix-plan decision and update its existing PRs.'),
  { ...packaged('security', SECURITY), label: 'security', section: 'org' },
  packaged('security', SECURITY),
  seeded('start-work', 'Draft and scope a Factory work item, obtain the ticket decision and hand it to its next agent.'),
];
const PROJECTS = [AUTH, BILLING];

/* A folder source on this computer, beside the scenario's factory-skills. */
const PLATFORM_SOURCE = {
  id: 'src_7d21b0e4', name: 'platform-skills', kind: 'folder', repository: '/Users/me/src/platform-skills', branch: 'main',
  current_revision: '5b7e0c94a1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6', available_revision: '5b7e0c94a1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6',
  update_available: false, last_checked_at: '2026-12-13T09:00:00Z', item_count: 2, enabled_project_count: 1, diff: '', error: null,
};
const platformItem = (name, description) => ({
  id: `${PLATFORM_SOURCE.id}:${name}/SKILL.md`, kind: 'skill', name, description, origin: 'team',
  source_id: PLATFORM_SOURCE.id, source_name: PLATFORM_SOURCE.name, path: `${name}/SKILL.md`,
  version: PLATFORM_SOURCE.current_revision, enabled: true, enabled_project_ids: [AUTH.id],
});
const PLATFORM_ITEMS = [
  platformItem('deploy-check', 'Check a service’s health checks, rollout limits and alerts before it deploys.'),
  platformItem('release-check', 'Confirm the changelog, the version and the migration notes before a release tag.'),
];
const TEAM_LIBRARY = { sources: [...LIBRARY.sources, PLATFORM_SOURCE], items: [...LIBRARY.items, ...PLATFORM_ITEMS] };
/* platform-skills' folder as the folder status read answers it, for each ?folder= scene. */
const FOLDER_STATUS = {
  clean: {},
  uncommitted: { uncommitted: ['deploy-check/SKILL.md', 'deploy-check/references/rollout.md'], uncommitted_count: 2 },
  update: { unapplied_commit: true },
  branch: { branch: 'notes/rollout-limits', on_source_branch: false },
  both: {
    branch: 'notes/rollout-limits', on_source_branch: false, unapplied_commit: true,
    uncommitted: ['deploy-check/SKILL.md'], uncommitted_count: 1,
  },
};
const folderStatus = () => ({
  source_id: PLATFORM_SOURCE.id, branch: 'main', on_source_branch: true, uncommitted: [], uncommitted_count: 0,
  unapplied_commit: false, ...FOLDER_STATUS[folderScene],
});
/* deploy-check's folder in the working tree, as the team skill folder read answers it. */
const DEPLOY_CHECK_FILES = {
  'SKILL.md': [
    '---', 'name: deploy-check', 'description: Check a service’s health checks, rollout limits and alerts before it deploys.', '---',
    '', '# Deploy check', '', 'Before a deploy goes out, confirm each of these:', '',
    '1. The service’s health check answers on its readiness path.',
    '2. The rollout keeps at most 25% of pods unavailable. See `references/rollout.md`.',
    '3. An alert pages the owning team when the error rate passes 2% for 5 minutes.', '',
  ].join('\n'),
  'references/rollout.md': '# Rollout limits\n\n- maxUnavailable: 25%\n- maxSurge: 1\n',
};
const fileSha = (path, content) => [...`${path}:${content.length}`].map((c) => c.charCodeAt(0).toString(16)).join('').padEnd(64, '0').slice(0, 64);
const deployCheckDocument = (path = 'SKILL.md', content = DEPLOY_CHECK_FILES[path]) => ({
  item_id: PLATFORM_ITEMS[0].id, source_id: PLATFORM_SOURCE.id, skill_path: 'deploy-check',
  files: Object.entries(DEPLOY_CHECK_FILES).map(([file, text]) => ({ path: file, size: text.length, sha256: fileSha(file, text) })),
  selected_path: path, content, sha256: fileSha(path, content),
});

/* auth's Project, as Code mode's Project read answers it: its switched-on team skills. */
const AUTH_PROJECT = {
  id: AUTH.id, name: AUTH.name,
  skill_sources: [...AUTH_SKILL_SOURCES, { source_id: PLATFORM_SOURCE.id, enabled_paths: PLATFORM_ITEMS.map((item) => item.path) }],
};

window.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, location.href);
  const path = url.pathname.replace(/\/$/, '');
  if (path.endsWith(`/coding/skills/sources/${PLATFORM_SOURCE.id}/folder`) && folderScene === 'failed') {
    return Response.json({ detail: 'The folder /Users/me/src/platform-skills is gone.' }, {
      status: 409, headers: { 'X-MindsHub-Error-Code': 'skill_folder_unavailable' },
    });
  }
  if (path.endsWith('/coding/skills/library/folder') && init?.method === 'PUT') {
    const write = JSON.parse(String(init.body));
    return Response.json(deployCheckDocument(write.path, write.content));
  }
  const scenario = skillLayerRoute(url);
  const body = path.endsWith(`/coding/skills/sources/${PLATFORM_SOURCE.id}/folder`) ? folderStatus()
    : path.endsWith('/coding/skills/library/folder') ? deployCheckDocument(url.searchParams.get('path') ?? 'SKILL.md')
    : path.endsWith('/coding/skills/library') ? TEAM_LIBRARY
    : path.endsWith(`/coding/projects/${AUTH.id}`) ? AUTH_PROJECT
    : scenario !== undefined ? scenario
    : path.endsWith('/skills') ? { skills: SKILLS, canShare: false }
      : path.endsWith('/skills/sharing-capabilities') ? { enabled: false }
        : path.endsWith('/hub/teams') ? { reachable: true, teams: [] }
          : path.endsWith('/projects') ? PROJECTS
            : undefined;
  return body === undefined
    ? new Response('{}', { status: 404, headers: { 'Content-Type': 'application/json' } })
    : Response.json(body);
};

/* ?editor=open clicks deploy-check's Edit once the page draws it. */
if (editorOpen) {
  const opener = new MutationObserver(() => {
    const edit = document.querySelector('button[aria-label="Edit deploy-check"]');
    if (!edit) return;
    opener.disconnect();
    edit.click();
  });
  opener.observe(document.body, { childList: true, subtree: true });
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
          <SkillsView factoryEnabled={dependencyEditor} onCreateWithCowork={() => {}} onTryInChat={() => {}}
            skillScopeKey="fixture" pickedProjectId={AUTH.id} />
        </main>
      </div>
    </ToastProvider>
  </StrictMode>,
);
