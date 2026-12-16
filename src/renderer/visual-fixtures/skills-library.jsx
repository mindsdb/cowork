import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import '../cowork/styles/globals.css';
import '../styles.css';
import '../cowork/styles/tailwind.css';
import Sidebar from '../cowork/components/Sidebar';
import { ToastProvider } from '../cowork/components/ui/Toast';
import SkillsView from '../cowork/views/SkillsView';
import { AUTH, BILLING, skillLayerRoute } from './skill-layers-scenario';

/* Cowork's Skills library with each Factory skill's layer, in the ENG-5314
   boards' scenario (skill-layers-scenario.ts): your own feature, which
   replaces the built-in everywhere, your own kickoff-ticket for billing, a
   weekly-report of your own, and the Built-in section folded open with
   debug, review-own-pr and start-work, the packaged feature and
   kickoff-ticket your copies stand beside, and the organization's managed
   security beside the packaged security it replaces. Open with
   `npm run dev:renderer` at /skills-library-fixture.html; ?theme=dark for
   the dark pass. F-SkillsLibrary-Layers draws it at 1440 by 1120. The HTML
   entry sets the desktop bridge, and this module answers every read. Saves
   and switches don't reach a server. This entry is not an input of either
   production build. */

const parameters = new URLSearchParams(window.location.search);
const theme = parameters.get('theme') === 'dark' ? 'dark' : 'light';
// The Factory editor boards use the dark library at 1440 × 900 with ?theme=dark&scene=dependency-editor.
const dependencyEditor = parameters.get('scene') === 'dependency-editor';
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

window.fetch = async (input) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, location.href);
  const path = url.pathname.replace(/\/$/, '');
  const scenario = skillLayerRoute(url);
  const body = scenario !== undefined ? scenario
    : path.endsWith('/skills') ? { skills: SKILLS, canShare: false }
      : path.endsWith('/skills/sharing-capabilities') ? { enabled: false }
        : path.endsWith('/hub/teams') ? { reachable: true, teams: [] }
          : path.endsWith('/projects') ? PROJECTS
            : undefined;
  return body === undefined
    ? new Response('{}', { status: 404, headers: { 'Content-Type': 'application/json' } })
    : Response.json(body);
};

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
          <SkillsView factoryEnabled={dependencyEditor} onCreateWithCowork={() => {}} onTryInChat={() => {}} />
        </main>
      </div>
    </ToastProvider>
  </StrictMode>,
);
