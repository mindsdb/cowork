import { fixtureAgent } from './factory-agent-bridge';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import '../cowork/styles/globals.css';
import '../styles.css';
import '../cowork/styles/tailwind.css';
import { FactoryAgentTab } from '../cowork/factory/agent/FactoryAgentTab';
import { LaunchChecks, LaunchRefusalNote, RefusalCard } from '../cowork/factory/launch/LaunchChecks';
import { FactoryProjectSettingsProvider } from '../cowork/factory/projectSettings/FactoryProjectSettings';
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
   and ?theme=dark the dark pass. */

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

const page = params.get('case') === 'setup' ? (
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
        latest: [], asks: [], answer: async () => undefined }} onClose={() => {}} onOutcome={() => {}} />
  </main>
);

createRoot(document.getElementById('root')!).render(<StrictMode>{page}</StrictMode>);
