import { SNAPSHOT } from './coordinator-panel-bridge';
import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';

import '../cowork/styles/globals.css';
import '../styles.css';
import '../cowork/styles/tailwind.css';
import { MarkdownContent } from '../cowork/components/markdown/MarkdownContent';
import Button from '../cowork/components/ui/Button';
import { useTranslation } from '../lib/i18n';
import { readCoordinator } from '../cowork/factory/coordinator/coordinatorApi';
import type { OpenLibraryTab } from '../cowork/factory/library/LibraryPage';
import { CoordinatorPanel } from '../cowork/factory/coordinator/CoordinatorPanel';
import { undoChange } from '../cowork/factory/asks/changeUndo';
import { parseInboxSnapshot } from '../cowork/factory/inbox/inboxModel';
import { InboxSnapshotProvider } from '../cowork/factory/inbox/inboxSnapshot';
import { LOGIN_TEST_ID } from './factory-sample-ids';
import { useAgentResume } from '../cowork/factory/resume/AgentResume';

/* The coordinator's panel at the canvas's width, with the sidecar's answers
   supplied by the fixture's bridge.
   Open with `npm run dev:renderer` at /coordinator-panel-fixture.html for a
   running coordinator with one reply; ?case=asks adds its own ask, and
   ?case=asks-long one whose question is many lines of Markdown, which
   ?case=asks-expired draws once its wait ran out;
   ?case=restart and ?case=replace draw the coordinator's Restart and Replace
   cards, ?case=writing and ?case=starting the Replace card while the old
   coordinator writes its note and once its successor starts from it,
   and ?case=restart-long the Restart card under a long transcript and
   an answered question; ?case=restart&note=markdown adds a Resume button
   that opens the stopped coordinator's note in its Resume popover, with the
   note in Markdown, and ?note=long a note the popover folds behind Details;
   ?case=none shows the start card, whose line follows ?mode=auto,
   ?case=states the first load, the start card, the load error and
   Reconnecting side by side, and ?theme=light the light pass. ?width=1440
   sets the panel's width in px, where 440 is the default, ?height=600 its
   height, 920 by default, and ?style=normal draws it in the Normal style.
   The bridge names the change card's cases; ?case=change-undone undoes the
   applied row as the page loads. */

const params = new URLSearchParams(window.location.search);
document.body.dataset.theme = params.get('theme') === 'light' ? 'light' : 'dark';
document.body.style.background = 'var(--bg)';
document.documentElement.style.overflow = 'auto';
document.body.style.overflow = 'auto';
document.body.style.height = 'auto';

const fixtureCase = params.get('case');
// The C-Change boards draw in the Normal style.
if (fixtureCase?.startsWith('change') || params.get('style') === 'normal') document.body.dataset.skin = 'normal';
const panelWidth = Number(params.get('width')) || 440;
const panelHeight = Number(params.get('height')) || 920;
// The model a running coordinator's pick names.
const MODELS = [{ id: 'claude-opus-5-5', name: 'Opus 5.5' }];
/* The Inbox snapshot the app's workspace provides its pages, so a note's byline names its writer as the app does. */
const INBOX = parseInboxSnapshot(SNAPSHOT);

function Panel({ projectId, height = panelHeight, serverOnline = true }: { projectId: string; height?: number; serverOnline?: boolean }) {
  const { t } = useTranslation('factory');
  const [note, setNote] = useState<{ title: string; markdown: string } | null>(null);
  const openNote: OpenLibraryTab = async page => {
    const coordinator = await readCoordinator(projectId, new AbortController().signal);
    const stopNote = coordinator.lifecycle?.note;
    if (stopNote?.page_id === page.id) setNote({ title: page.title ?? '', markdown: stopNote.markdown });
  };
  return <InboxSnapshotProvider value={INBOX}><div style={{ width: panelWidth, height, display: 'flex', flexDirection: 'column' }}>
    {note ? <article className="space-y-3 p-4 text-ink">
      <Button size="sm" variant="subtle" onClick={() => setNote(null)}>{t('workspace.back')}</Button>
      <h2>{note.title}</h2>
      <MarkdownContent text={note.markdown} reader />
    </article> : <CoordinatorPanel storeKey={'fixture/' + projectId} projectId={projectId} projectName="general"
      serverOnline={serverOnline} onOpenPage={openNote} models={MODELS} />}
  </div></InboxSnapshotProvider>;
}

/* Opens the stopped coordinator's Resume popover, as an agent's row or page
   does, over the note the bridge's ?note= case holds. */
function ResumeTrigger() {
  const { requestResume, popover } = useAgentResume();
  return <><button type="button" style={{ margin: 16 }} onClick={event => { void requestResume('coord-1', { origin: 'agents', anchor: event.currentTarget }); }}>
    Open the Resume popover
  </button>{popover}</>;
}

const page = fixtureCase === 'states' ? (
  <main data-shot="coordinator-states" style={{ display: 'inline-flex', gap: 16, padding: 16 }}>
    <Panel projectId="p-loading" height={520} />
    <Panel projectId="p-none" height={520} />
    <Panel projectId="p-failed" height={520} />
    <Panel projectId="p-stale" height={520} serverOnline={false} />
  </main>
) : (
  <main data-shot="coordinator-panel" style={{ display: "inline-block" }}>
    {params.get('note') && <InboxSnapshotProvider value={INBOX}><ResumeTrigger /></InboxSnapshotProvider>}
    <Panel projectId={fixtureCase === 'none' ? 'p-none' : 'p1'} />
  </main>
);

/* The bridge's answered card made the flaky login test high priority from medium. */
if (fixtureCase === 'change-undone') void undoChange('change-1', 0, LOGIN_TEST_ID, { priority: 3 });

createRoot(document.getElementById('root')!).render(<StrictMode>{page}</StrictMode>);
