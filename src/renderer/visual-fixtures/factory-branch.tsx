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
   /factory-branch-fixture.html; ?case=work shows the Work page, and
   ?theme=dark the dark pass in the Normal style. */

const params = new URLSearchParams(window.location.search);
const theme = params.get('theme') === 'dark' ? 'dark' : 'light';
document.body.dataset.theme = theme;
document.body.dataset.skin = 'normal';
document.body.classList.add(theme === 'dark' ? 'gf-theme-dark' : 'gf-theme-light');
document.body.style.background = 'var(--bg)';
document.documentElement.style.overflow = 'auto';
document.body.style.overflow = 'auto';
document.body.style.height = 'auto';

/* The sidecar's branch prefix route, filled from the GitHub login. */
const originalFetch = window.fetch.bind(window);
window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (url.endsWith('/factory/branch-prefix')) {
    const body = init?.method === 'PUT' ? JSON.parse(String(init.body)) : { branch_prefix: 'alex' };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  return originalFetch(input, init);
};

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
  <div style={{ display: 'flex', height: '100vh' }}>
    <SettingsSectionPanel><FactoryWorkPane /></SettingsSectionPanel>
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
