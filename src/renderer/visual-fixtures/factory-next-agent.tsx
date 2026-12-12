import './factory-next-agent-bridge';
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';

import '../cowork/styles/globals.css';
import '../styles.css';
import '../cowork/styles/tailwind.css';
import { ask as openAsk } from '../cowork/factory/inbox/inboxFixtures';
import { FactoryAskCards } from '../cowork/factory/asks/FactoryAskCards';
import { WorkItemStartAsks } from '../cowork/factory/start/WorkItemStartAsks';
import { changeLocale, type AppLocale } from '../lib/i18n';

/* The next-agent card an agent's hand-off opens: Start work hands off to
   Build, as the D-NextMore board draws it, and Build hands off to Review, as
   R7-Asks draws it. Open with `npm run dev:renderer` at
   /factory-next-agent-fixture.html; ?case=review shows Build to Review,
   ?theme=dark the dark pass in the Normal style, and ?lng=de another language.
   ?case=rows gives the hand-off a Markdown summary, and ?case=five opens five
   permission asks on an agent, as the agent page lists them, so the rows
   scroll. */

const params = new URLSearchParams(window.location.search);
const theme = params.get('theme') === 'dark' ? 'dark' : 'light';
document.body.dataset.theme = theme;
document.body.dataset.skin = 'normal';
document.body.classList.add(theme === 'dark' ? 'gf-theme-dark' : 'gf-theme-light');
document.body.style.background = 'var(--bg)';
document.documentElement.style.overflow = 'auto';
document.body.style.overflow = 'auto';
document.body.style.height = 'auto';

/* The sidecar reads the card makes, answered as a free checkout would. */
const originalFetch = window.fetch.bind(window);
window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (url.includes('/coding/models')) return Response.json({ items: [] });
  if (url.includes('/coding/projects/')) return Response.json({ resources: [] });
  /* No first start and no hand-off opening yet: the agent hasn't started. */
  if (url.includes('/first-start') || url.includes('/launch-opening')) return new Response(null, { status: 404 });
  return originalFetch(input, init);
};

const OPUS = 'claude-opus-5-5';
const MODELS = [{ id: OPUS, name: 'Opus 5.5' }, { id: 'claude-sonnet-5-5', name: 'Sonnet 5.5' }];
const MODEL_META = { modelEfforts: {
  [OPUS]: { efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
  'claude-sonnet-5-5': { efforts: ['low', 'medium', 'high'] },
} };

const review = params.get('case') === 'review';
const ask = openAsk('handoff', {
  kind: 'next_agent', opened_seq: 7, agent_name: review ? 'Build' : 'Start work', project_id: 'p-1',
  opened_at: new Date(Date.now() - 60_000).toISOString(),
  work_item_id: review ? 'wi_12' : 'wi_14', session_id: review ? 'build-12' : 'start-14',
  summary: review ? 'Ready for review' : 'Ready to build', questions: [],
  handoff: { kind: 'next', flow_agent: review ? 'build' : 'start_work', report_written: true },
  proposal: {
    flow_agent: review ? 'review' : 'build', harness: 'claude_code', launch_mode: 'own_login', model: OPUS,
    effort: review ? 'high' : 'xhigh', ultracode: false, proposed_by_session_id: null, proposed_by_name: null,
    start_line: review ? 'Review the retry change on the sync job, then save your findings with library_write.'
      : 'Build the fix for the flaky login test from Start work’s notes.',
  },
});

const rowsCase = params.get('case');
const HANDOFF = [
  'TLDR; Start work wrote the plan for `fee(amount)` in billing_core.py, and Build can start.',
  '',
  '## What Build does',
  '1. Add `fee(amount)` to **billing_core.py**.',
  '2. Cover zero, negative and rounding cases in `test_billing_core.py`.',
  '3. Run `pytest -q` and save the output.',
  '',
  '- Keep the public API as it is.',
  '- Write the report with library_write.',
].join('\n');
const permission = (id: string, command: string, minutes: number) => openAsk(id, {
  kind: 'permission', opened_seq: 8 + minutes, agent_name: 'Start work', project_id: 'p-1', work_item_id: 'wi_14',
  session_id: 'start-14', summary: 'Bash', opened_at: new Date(Date.now() - minutes * 60_000).toISOString(),
  grant: { type: 'command', command, paths: [], hosts: [], remember: null },
});
const five = ['npm test', 'pytest -q', 'git status', 'ls -la', 'make lint'].map((command, index) => permission(`perm-${index}`, command, index + 1));

function Fixture() {
  const [ready, setReady] = useState(false);
  useEffect(() => { changeLocale((params.get('lng') || 'en') as AppLocale).then(() => setReady(true)); }, []);
  if (!ready) return null;
  return <main style={{ maxWidth: 1040, margin: '0 auto', padding: '24px' }}>
    {rowsCase === 'five' ? <FactoryAskCards layout="rows" inAgentView asks={five} onAnswer={async () => {}} onOpenTerminal={() => {}} /> :
    <WorkItemStartAsks asks={[rowsCase === 'rows' ? { ...ask, summary: HANDOFF } : ask]} workItemId={review ? 'wi_12' : 'wi_14'} storeKey="fixture" projectId="p-1"
      answer={async () => {}} models={MODELS} modelMeta={MODEL_META} />}
  </main>;
}

createRoot(document.getElementById('root')!).render(<StrictMode><Fixture /></StrictMode>);
