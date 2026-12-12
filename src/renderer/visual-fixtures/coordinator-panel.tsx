import './coordinator-panel-bridge';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import '../cowork/styles/globals.css';
import '../styles.css';
import '../cowork/styles/tailwind.css';
import { CoordinatorPanel } from '../cowork/factory/coordinator/CoordinatorPanel';

/* The coordinator's panel at the canvas's width, with the sidecar's answers
   supplied by the fixture's bridge.
   Open with `npm run dev:renderer` at /coordinator-panel-fixture.html for a
   running coordinator with one reply; ?case=asks adds its own ask,
   ?case=none shows the start card, ?case=states the first load, the start
   card, the load error and Reconnecting side by side, and ?theme=light the
   light pass. */

const params = new URLSearchParams(window.location.search);
document.body.dataset.theme = params.get('theme') === 'light' ? 'light' : 'dark';
document.body.style.background = 'var(--bg)';
document.documentElement.style.overflow = 'auto';
document.body.style.overflow = 'auto';
document.body.style.height = 'auto';

const fixtureCase = params.get('case');

function Panel({ projectId, height = 920, serverOnline = true }: { projectId: string; height?: number; serverOnline?: boolean }) {
  return <div style={{ width: 440, height, display: 'flex', flexDirection: 'column' }}>
    <CoordinatorPanel storeKey={'fixture/' + projectId} projectId={projectId} projectName="general" open onClose={() => {}}
      serverOnline={serverOnline} />
  </div>;
}

const page = fixtureCase === 'states' ? (
  <main data-shot="coordinator-states" style={{ display: 'inline-flex', gap: 16, padding: 16 }}>
    <Panel projectId="p-loading" height={520} />
    <Panel projectId="p-none" height={520} />
    <Panel projectId="p-failed" height={520} />
    <Panel projectId="p-stale" height={520} serverOnline={false} />
  </main>
) : (
  <main data-shot="coordinator-panel" style={{ display: "inline-block" }}><Panel projectId={fixtureCase === 'none' ? 'p-none' : 'p1'} /></main>
);

createRoot(document.getElementById('root')!).render(<StrictMode>{page}</StrictMode>);
