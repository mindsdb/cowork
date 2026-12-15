import './factory-work-bridge';
import { StrictMode, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';

import '../cowork/styles/globals.css';
import '../styles.css';
import '../cowork/styles/tailwind.css';
import { BranchLine } from '../cowork/factory/start/BranchLine';
import type { BranchLine as BranchLineState } from '../cowork/factory/start/useBranchLine';
import { FactoryProjectSettingsProvider } from '../cowork/factory/projectSettings/FactoryProjectSettings';
import { FactoryWorkPane } from '../cowork/factory/work/FactoryWorkPane';
import { SettingsSectionPanel } from '../cowork/views/settings/settingsLayout';
import type { BranchCheck, BranchRefusal, BranchRepository } from '../../shared/factory-branch';
import { SYNC_JOB_BRANCH } from './factory-sample-ids';

/* The branch line on a next-agent ask for Build, in each state its check or
   Start can leave it, and Settings › Factory › Work with a filled branch
   prefix. The ask's card around the line comes from another change, so only
   the line shows here. Open with `npm run dev:renderer` at
   /factory-branch-fixture.html; ?case=work shows the Work page, with every
   route it reads answered as R12-Work draws it, in the Settings
   dialog's 898px page column on the dialog's surface. With ?folder=saved
   the worktrees folder is a folder of the user's, and with ?folder=refused
   a pick of another folder is refused as inside a Git checkout, as
   R12-Work's strip draws them, at the strip's 682px card. ?theme=dark
   is the dark pass in the Normal style. */

const params = new URLSearchParams(window.location.search);
const theme = params.get('theme') === 'dark' ? 'dark' : 'light';
document.body.dataset.theme = theme;
document.body.dataset.skin = 'normal';
document.body.classList.add(theme === 'dark' ? 'gf-theme-dark' : 'gf-theme-light');
document.body.style.background = 'var(--bg)';
document.documentElement.style.overflow = 'auto';
document.body.style.overflow = 'auto';
document.body.style.height = 'auto';

/* The sidecar's Work routes: the branch prefix, filled from the GitHub login;
   "Suggest each agent's picks" on and new work items in Manual; the
   worktrees folder in Cowork's data folder; the coordinator for new work;
   and the user's default picks. A PUT answers what it sent. */
const folderCase = params.get('folder');
const WORK_ROUTES: Readonly<Record<string, Record<string, unknown> | unknown[]>> = {
  '/factory/branch-prefix': { branch_prefix: 'alex' },
  '/factory/work-settings': { suggest_picks: true, new_work_item_mode: 'manual' },
  '/factory/worktrees-folder': { folder: folderCase ? '/Users/alex/Projects/mindsdb-worktrees' : null, default_folder: null },
  '/factory/new-work-coordinator': { use_coordinator: true },
  '/factory/default-picks': [
    { harness: 'claude_code', model: 'claude-opus-5-5', effort: 'high', ultracode: false },
    { harness: 'codex', model: 'gpt-sol-6-1', effort: 'medium', ultracode: false },
  ],
};
const originalFetch = window.fetch.bind(window);
window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const route = Object.keys(WORK_ROUTES).find(path => new URL(url, window.location.href).pathname.endsWith(path));
  if (route) {
    if (init?.method === 'PUT' && route === '/factory/worktrees-folder' && folderCase === 'refused') {
      return Response.json({ detail: { code: 'worktrees_folder_git' } }, { status: 422 });
    }
    const body = init?.method === 'PUT' ? { ...WORK_ROUTES[route], ...JSON.parse(String(init.body)) } : WORK_ROUTES[route];
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  return originalFetch(input, init);
};
const MODELS = [{ id: 'claude-opus-5-5', name: 'Opus 5.5' }, { id: 'gpt-sol-6-1', name: 'GPT-6.1 Sol' }];

const NAME = SYNC_JOB_BRANCH;
const repository = (repo: string, state: BranchRepository['state'], git: string | null = null): BranchRepository => ({
  resource_id: `res-${repo}`, repo, state, git,
});
const check = (repositories: BranchRepository[], extra: Partial<BranchCheck> = {}): BranchCheck => ({
  name: NAME, own: false, refusal: null, startable: true, repositories, ...extra,
});
const line = (state: Partial<BranchLineState> & Pick<BranchLineState, 'check'>): BranchLineState => ({
  active: true, name: NAME, editable: true, empty: false, refusal: null, startOff: false, target: undefined,
  edit: () => {}, refused: () => {}, clearRefusal: () => {}, ...state,
});
const takenRefusal: BranchRefusal = {
  error: 'branch_taken',
  repositories: [repository('northwind/sync', 'taken', `refs/heads/${NAME}`), repository('northwind/web', 'free')],
};

const CASES: { label: string; line: BranchLineState }[] = [
  { label: 'Free in every repository', line: line({ check: { ok: true, check: check([repository('northwind/sync', 'free'), repository('northwind/web', 'free')]) } }) },
  { label: 'Taken on a remote: Start stays off', line: line({ startOff: true, check: { ok: true, check: check([
    repository('northwind/sync', 'taken', `a1b2c3d4e5f6\trefs/heads/${NAME}`), repository('northwind/web', 'free')], { startable: false }) } }) },
  { label: 'A remote the check couldn’t reach: Start stays on', line: line({ check: { ok: true, check: check([
    repository('northwind/sync', 'unreachable', "fatal: unable to access 'https://github.com/northwind/sync.git/': Could not resolve host: github.com"),
    repository('northwind/web', 'free')]) } }) },
  { label: 'A repository with no checkout here: Start stays off', line: line({ startOff: true, check: { ok: true, check: check([
    repository('northwind/sync', 'free'), repository('northwind/docs', 'missing', 'Repository northwind/docs has no checkout on this computer')],
  { startable: false }) } }) },
  { label: 'A check that got no answer: Start stays on', line: line({ check: { ok: false, error: 'unavailable' } }) },
  { label: 'Start found the name taken', line: line({ startOff: true, refusal: takenRefusal, check: null }) },
  { label: 'Start couldn’t make the branch', line: line({ check: null, refusal: {
    error: 'git_failed', resource_id: 'res-northwind/web', repo: 'northwind/web',
    git: "fatal: couldn't find remote ref staging" } }) },
  { label: 'A name Git refuses', line: line({ name: 'alex/wi-3f9a1c2e..sync', startOff: true, check: { ok: false, error: 'invalid_branch_name' } }) },
  { label: 'The work item’s own branch, on a later start', line: line({ editable: false, check: { ok: true, check: check(
    [repository('northwind/sync', 'own'), repository('northwind/web', 'own')], { own: true }) } }) },
  { label: 'A Project with no repository', line: line({ name: '', startOff: true, check: { ok: true, check: check([], {
    name: '', refusal: 'no_repository', startable: false }) } }) },
  { label: 'A Project whose folders have no remote', line: line({ name: '', startOff: true, check: { ok: true, check: check([], {
    name: '', refusal: 'no_remote_repository', startable: false }) } }) },
];

function Frame({ children }: { children: ReactNode }) {
  return <FactoryProjectSettingsProvider connections={[]} defaultEngineId="" defaultModel="" models={[]}
    modelMeta={{} as never} skillScopeKey="fixture" onOpenConnectors={() => {}} onOpenSkills={() => {}}>
    {children}
  </FactoryProjectSettingsProvider>;
}

const page = params.get('case') === 'work' ? (
  <div data-shot="work" style={{ display: 'flex', width: folderCase ? 738 : 898, minHeight: '100vh', background: 'var(--surface)' }}>
    <SettingsSectionPanel><FactoryWorkPane models={MODELS} /></SettingsSectionPanel>
  </div>
) : (
  <Frame>
    <main style={{ maxWidth: 760, margin: '0 auto', padding: '24px', display: 'flex', flexDirection: 'column', gap: 20 }}>
      {CASES.map(({ label, line: state }) => <section key={label} data-case={label} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <p className="font-body text-xs text-ink-3 m-0">{label}</p>
        <BranchLine line={state} agent="Build" projectId="p-1" launching={false} />
      </section>)}
    </main>
  </Frame>
);

createRoot(document.getElementById('root')!).render(<StrictMode>{page}</StrictMode>);
