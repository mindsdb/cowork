import { fixtureAgent } from './factory-agent-bridge';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import '../cowork/styles/globals.css';
import '../styles.css';
import '../cowork/styles/tailwind.css';
import { FactoryAgentTab } from '../cowork/factory/agent/FactoryAgentTab';
import { LaunchChecks, LaunchRefusalNote, RefusalCard } from '../cowork/factory/launch/LaunchChecks';
import { FactoryProjectSettingsProvider } from '../cowork/factory/projectSettings/FactoryProjectSettings';
import { FactoryProjectExtraFoldersRow } from '../cowork/factory/projectSettings/FactoryProjectExtraFoldersRow';
import { EXTRA_FOLDER_REFUSAL_CODES, type ExtraFolderRefusalCode } from '../../shared/factory-contract';
import { useTranslation } from '../lib/i18n';
import type { LaunchCheck } from '../../shared/factory-launch-checks';

/* A hosted Claude Code agent's page, and the checks and refusals the Start
   box and the next-agent ask show. The fixture’s bridge supplies a recorded
   launch so the Terminal can be viewed on its own.
   Open with `npm run dev:renderer` at /factory-agent-fixture.html;
   ?case=exited shows the agent after it exited, ?case=exited-alone after its
   process was killed without Cowork asking (code 137), with Resume and End
   agent in its tab's header, ?case=codex-trust a Codex tab's trust step,
   ?case=checks the checks and refusals, a missing extra folder's included,
   ?case=extra-folders Project settings' Extra folders row in each state of
   R12-ExtraFolders (a capture picks, removes and saves to reach them), and
   ?theme=dark the dark pass. */

const params = new URLSearchParams(window.location.search);
document.body.dataset.theme = params.get('theme') === 'dark' ? 'dark' : 'light';
document.body.style.background = 'var(--bg)';
document.documentElement.style.overflow = 'auto';
document.body.style.overflow = 'auto';
document.body.style.height = 'auto';

const CHECKS: readonly LaunchCheck[] = [
  { code: 'cli_missing', level: 'refusal' },
  { code: 'sidecar_waiting', level: 'wait' },
  {
    code: 'shell_read_failed',
    level: 'warning',
    detail: {
      reason: 'shell_failed',
      shell: '/bin/zsh',
      shellFile: '~/.zshrc',
      exit: '1',
      stderr: '~/.zshrc:12',
    },
  },
  { code: 'claude_below_2_1_337', level: 'warning', detail: { version: '2.1.300' } },
  { code: 'shim_missing', level: 'warning', detail: { helpers: ['cowork-mcp'] } },
];

/* The Start box's own refusals, as HostedStartNotes draws them. */
function StartBoxRefusals() {
  const { t } = useTranslation('factory');
  const noop = () => {};
  return <>
    <RefusalCard role="note" title={t('startBox.cloneTitle')} body={t('startBox.cloneBody', { agent: 'Start work' })}
      action={{ label: t('branch.noRepository.settings'), onClick: noop }} />
    <RefusalCard role="note" title={t('startBox.unsupported')} body={t('startBox.unsupportedBody')} />
    <RefusalCard title={t('startBox.projectReadFailed')} body={t('startBox.projectReadFailedBody')}
      action={{ label: t('startBox.retry'), onClick: noop }} />
  </>;
}

/* R12-ExtraFolders' states. Each row is a project of its own, whose list the
   sidecar answers below; a capture reaches the unsaved states by picking and
   removing. Save on "saving" never answers, and Save on a refusal's row
   answers that refusal for the last folder sent. */
const NOTES = '/Users/alex/factory-notes';
const PROMPTS = '/Users/alex/factory-prompts';
const EXTRA_FOLDER_STATES: readonly { id: string; label: string; folders: string[]; refusal?: ExtraFolderRefusalCode }[] = [
  { id: 'none', label: '1 · None yet', folders: [] },
  { id: 'picked', label: '2 · Two folders picked, not saved', folders: [] },
  { id: 'saving', label: '3 · Saving: Cowork checks each folder', folders: [NOTES] },
  { id: 'saved', label: '4 · Saved', folders: [NOTES, PROMPTS] },
  { id: 'removed', label: '5 · One removed, not saved', folders: [NOTES, PROMPTS] },
  ...EXTRA_FOLDER_REFUSAL_CODES.map((code, index) => ({
    id: code, label: `6${'abcdefgh'[index]} · ${code}`, folders: [NOTES], refusal: code,
  })),
];
const extraFoldersRoute = /\/api\/v1\/factory\/projects\/([^/]+)\/extra-folders$/;
const fixtureFetch = window.fetch.bind(window);
window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : input, window.location.href);
  const match = extraFoldersRoute.exec(url.pathname);
  const state = match && EXTRA_FOLDER_STATES.find(candidate => candidate.id === match[1]);
  if (!state) return fixtureFetch(input, init);
  if (init?.method !== 'PUT') return Response.json({ project_id: state.id, folders: state.folders });
  if (state.id === 'saving') return new Promise<Response>(() => {});
  const { folders } = JSON.parse(String(init.body)) as { folders: string[] };
  if (state.refusal) return Response.json({ detail: { code: state.refusal, folder: folders.at(-1) } }, { status: 422 });
  return Response.json({ project_id: state.id, folders });
};

function ExtraFolderStates() {
  return <FactoryProjectSettingsProvider connections={[]} defaultEngineId="" defaultModel="" models={[]} modelMeta={{}}
    skillScopeKey="fixture" onOpenConnectors={() => {}} onOpenSkills={() => {}}>
    <main data-shot="extra-folders" style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 682px)', gap: '16px 16px', padding: 30, alignItems: 'start' }}>
      {EXTRA_FOLDER_STATES.map(state => <section key={state.id} data-state={state.id} style={{ display: 'grid', gap: 6 }}>
        <p className="font-body text-xs text-ink-3 m-0">{state.label}</p>
        <div className="divide-y divide-line rounded-md border border-solid border-line px-3">
          <FactoryProjectExtraFoldersRow projectId={state.id} />
        </div>
      </section>)}
    </main>
  </FactoryProjectSettingsProvider>;
}

const page = params.get('case') === 'anton-version' ? (
  <FactoryProjectSettingsProvider connections={[]} defaultEngineId="" defaultModel="" models={[]} modelMeta={{}}
    skillScopeKey="fixture" onOpenConnectors={() => {}} onOpenSkills={() => {}} onOpenBackendSettings={() => {}}>
    <main style={{ padding: 24, maxWidth: 560 }} data-shot="anton-version">
      <LaunchRefusalNote agent="Build" harness="anton"
        refusal={{ code: 'anton_too_old', problem: 'too_old', installed: '2.26.12.10.1rc4', required: '2.26.12.10.1rc5' }} />
    </main>
  </FactoryProjectSettingsProvider>
) : params.get('case') === 'setup' ? (
  <main style={{ padding: 24, maxWidth: 560 }} data-shot="setup-failure">
    <LaunchRefusalNote agent="Start work" harness="claude_code" refusal={{ code: 'setup_failed', output: 'Repository setup exited with code 1.', timedOut: false }}
      onRetry={() => {}} onStartAnyway={() => {}} />
  </main>
) : params.get('case') === 'checks' ? (
  <main style={{ padding: 32, maxWidth: 640, display: 'grid', gap: 24 }}>
    <section data-shot="launch-checks">
      <LaunchChecks checks={CHECKS} agent="Start work" heading onRetry={() => {}} />
    </section>
    <section data-shot="launch-refusals" style={{ display: 'grid', gap: 8 }}>
      <LaunchRefusalNote refusal={{ code: 'go_refused', go: 'go_used' }} agent="Start work" harness="claude_code" />
      <LaunchRefusalNote refusal={{ code: 'launch_failed', reason: 'worktree_failed' }} agent="Start work" harness="claude_code" onRetry={() => {}} />
      <LaunchRefusalNote refusal={{ code: 'go_unanswered' }} agent="Start work" harness="claude_code" onRetry={() => {}} />
    </section>
    <section data-shot="start-box-refusals" style={{ display: 'grid', gap: 8 }}>
      <StartBoxRefusals />
    </section>
    {/* D-Refusals' card for a missing extra folder: under the Start box,
        with Retry, and on an answered ask, without. */}
    <FactoryProjectSettingsProvider connections={[]} defaultEngineId="" defaultModel="" models={[]} modelMeta={{}}
      skillScopeKey="fixture" onOpenConnectors={() => {}} onOpenSkills={() => {}}>
      <section data-shot="extra-folder-refusal" style={{ display: 'grid', gap: 8, maxWidth: 456 }}>
        <LaunchRefusalNote refusal={{ code: 'extra_folder_unavailable', folder: '/Users/alex/factory-notes' }} agent="Build"
          harness="claude_code" projectId="auth" onRetry={() => {}} />
        <LaunchRefusalNote refusal={{ code: 'launch_failed', reason: 'extra_folder_unavailable' }} agent="Build"
          harness="claude_code" projectId="auth" />
      </section>
    </FactoryProjectSettingsProvider>
  </main>
) : (
  <main data-shot={params.get('case') === 'exited-alone' ? 'agent-exited-alone' : params.get('case') === 'codex-trust' ? 'agent-codex-trust' : 'agent-page'}
    style={{ height: 620, width: 1100, display: 'flex', border: '1px solid var(--line)' }}>
    <FactoryAgentTab sessionId={fixtureAgent.sessionId} section="terminal" active receipt={fixtureAgent}
      inbox={{ load: { snapshot: null, loading: false, stale: false, failed: false, syncedAt: null, retry() {} },
        latest: [], asks: [], answer: async () => undefined }} onBack={() => {}} onOutcome={() => {}} />
  </main>
);

createRoot(document.getElementById('root')!).render(<StrictMode>{params.get('case') === 'extra-folders' ? <ExtraFolderStates /> : page}</StrictMode>);
