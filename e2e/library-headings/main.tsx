import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { LibraryReader } from '../../src/renderer/cowork/factory/library/LibraryReader';
import { LibraryPage } from '../../src/renderer/cowork/factory/library/LibraryPage';
import type { PageDetail } from '../../src/renderer/cowork/factory/library/pages';
import { WorkItemOpenerProvider } from '../../src/renderer/cowork/factory/inbox/workItemOpener';
import { changeLocale } from '../../src/renderer/lib/i18n';
import '../../src/renderer/cowork/styles/tailwind.css';
import '../../src/renderer/cowork/styles/globals.css';
import './fixture.css';

const records = [
  'A reader follows the original report from the work item and checks the current plan beside it.',
  'A second reader holds the findings at the observation that prompted the change.',
  'The comparison preserves the version of the report and the address of the passage under discussion.',
];

function observations(count: number) {
  return Array.from({ length: count }, (_, i) => records[i % records.length]).join('\n\n');
}

const plan = [
  '# Summary', 'Readers need to keep their place while comparing a plan with its findings.',
  '[Inspect the second cause](library:pg_plan#doc-cause-1) · [See risks](library:pg_plan#doc-risks)',
  observations(12), '## Cause', 'The two pages name the same section.', observations(12),
  '#### Measurements', observations(12), '## Fix', observations(12),
  '## Cause', 'The second cause belongs to the revised plan.', observations(12),
  '## Risks', 'A late response could move a reader that already opened another page.',
].join('\n\n');

const findings = [
  '# Summary', 'The findings describe what a reader sees while comparing two Library pages.',
  '[Jump to the cause](library:pg_findings#doc-cause)', observations(15),
  '## Cause', 'The findings have their own Cause section.', observations(15),
  '## Evidence', observations(5),
].join('\n\n');

function LongRequestPage() {
  const page: PageDetail = {
    page_id: 'pg_checks', project_id: 'cowork', project_name: 'Cowork', kind: 'findings',
    title: 'Reader verification', path: 'findings/reader-verification.md',
    writer_session_id: null, writer_flow_agent: null, work_item_id: null, work_item_title: null,
    head_version: 1, version: 1, updated_at: '2026-12-03T12:00:00Z', read_at: null,
    trashed_at: null, file_missing: false, file_state: params.has('writable') ? 'ok' : 'unreadable',
    asked: Array.from({ length: 36 }, (_, i) => records[i % records.length]).join(' '),
    body_markdown: [
      '# Summary', '[Read the final check](#doc-check-100)',
      ...Array.from({ length: 100 }, (_, i) => `## Check ${i + 1}\n\n${records[i % records.length]}`),
    ].join('\n\n'),
  };
  const noop = () => {};
  return <WorkItemOpenerProvider value={noop}><div className="workspace-mode-panel h-full">
    <LibraryPage summary={page} opened={page} listed connected onLinkedPage={noop}
      onDisplayed={noop} onMarkUnread={noop} markDisabled markError={null} />
  </div></WorkItemOpenerProvider>;
}

/* The reader boards' finding (R8-Reader-Linear-v3), in the dark theme, for
   the design pairs and the 1440 by 900 checks. It shows as the workspace
   shows a page, with no list to go back to and so no Library crumb, as the
   long request's page does. */
function BoardPage() {
  const page: PageDetail = {
    page_id: 'pg_login', project_id: 'auth', project_name: 'auth', kind: 'findings',
    title: 'Login flake: the cookie parser throws on an empty Set-Cookie header', path: 'findings/login-flake.md',
    writer_session_id: 'build', writer_name: 'Build', writer_flow_agent: null, work_item_id: '00000012-0000-4000-8000-000000000012',
    work_item_title: 'Fix the flaky login test', head_version: 1, version: 1,
    updated_at: '2026-12-03T12:00:00Z', read_at: '2026-12-03T12:00:00Z', trashed_at: null,
    file_missing: false, file_state: params.has('readonly') ? 'unreadable' : 'ok', asked: null,
    body_markdown: [
      '## What I found',
      '17 of 20 runs passed. In the three that failed, every failure follows a login response with an empty `Set-Cookie` header. The test isn\'t flaky: the cookie parser throws.',
      '## Where it stands',
      'Part b is done. The header still arrives empty when the session store is down, so part a stays open.',
      '## What I recommend', 'Keep both parts, and run the login test 50 times before review.',
      '## Needs your word', '- Should part a wait for the session store fix?\n- Is 100 runs on CI too slow for every PR?',
      '## Replies to your notes', '> ...the session store is down...\n\n**You:** Is this only on staging?',
      '## How I checked', 'I ran `pnpm test login --repeat 20` on the branch and logged each response\'s headers.',
    ].join('\n\n'),
  };
  const noop = () => {};
  return <WorkItemOpenerProvider value={noop}><div className="workspace-mode-panel h-full">
    <LibraryPage summary={page} opened={page} listed connected onLinkedPage={noop}
      onDisplayed={noop} onMarkUnread={noop} markDisabled markError={null} />
  </div></WorkItemOpenerProvider>;
}

function Fixture() {
  const [note, setNote] = useState('');
  const noteMode = new URLSearchParams(location.search).has('note');
  const report = note ? `${note}\n\n${findings}` : findings;
  const loadPage = async (pageId: string) => {
    if (pageId === 'pg_plan') return { pageId, text: plan };
    if (pageId === 'pg_findings') return { pageId, text: report };
    return null;
  };
  return <main>
    <section aria-label="Plan pane">
      <header>Reading plan</header>
      <div className="fixture-document"><LibraryReader pageId="pg_plan" text={plan} loadPage={loadPage} /></div>
    </section>
    <section aria-label="Findings pane">
      <header>Findings
        {noteMode && <button type="button" onClick={async () => setNote(await navigator.clipboard.readText())}>
          Paste clipboard into findings
        </button>}
      </header>
      <div className="fixture-document"><LibraryReader pageId="pg_findings" text={report} loadPage={loadPage} /></div>
    </section>
  </main>;
}

const params = new URLSearchParams(location.search);
/* `?board&light` draws the board's page in the light theme. */
document.body.dataset.theme = !params.has('light') && (params.has('dark') || params.has('board')) ? 'dark' : 'light';
/* The app's own skin, which gives the parts the boards' Normal Dark values. */
document.body.dataset.skin = 'normal';
/* `?lang=de` draws the page in another language, for the chip's German check. */
const lang = params.get('lang');
void (lang ? changeLocale(lang as Parameters<typeof changeLocale>[0]) : Promise.resolve()).then(() => {
  createRoot(document.getElementById('root')!).render(
    params.has('board') ? <BoardPage /> : params.has('long-request') ? <LongRequestPage /> : <Fixture />,
  );
});
