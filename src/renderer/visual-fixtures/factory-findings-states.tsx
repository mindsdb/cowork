import { WorkItemFindings } from '../cowork/factory/inbox/WorkItemFindings';
import { FindingsSyncLine } from '../cowork/factory/library/FindingsSync';
import { DOCUMENT_TITLE } from './factory-findings-document';
import { sceneOf } from './factory-work-item-scenes';
import type { FindingsSyncState } from '../../shared/factory-contract';

const ROWS = [
  ['synced', 'In step'], ['pending', 'Syncing'], ['conflict', 'Linear has a newer version'],
  ['unavailable', 'Couldn’t sync'], ['local', 'Only in the Library'],
] as const;

/** Isolated presentation samples for the two components on the Linear sync parts board. */
export function FindingsStates() {
  const samples = ROWS.map(([state, label]) => {
    const scene = sceneOf('findings-document', { findingsState: state });
    return { state, label, page: scene.pages[0], sync: scene.findingsSync!, agents: scene.snapshot.sessions };
  });
  return <main style={{ maxWidth: 1240, margin: '48px auto', padding: '0 24px', color: 'var(--text-default)' }}>
    <h1 style={{ fontSize: 30, marginBottom: 24 }}>The Linear chip</h1>
    <h2>In the Library</h2>
    {samples.map(({ state, label, sync }) => <section key={state} aria-label={label}
      style={{ display: 'grid', gridTemplateColumns: '220px 1fr', padding: '18px 0', borderBottom: '1px solid var(--border-subtle)' }}>
      <strong>{label}</strong><div><b>{DOCUMENT_TITLE}</b><FindingsSyncLine itemId={state}
        sync={{ state: sync, failure: null, busy: false, run: async () => {} }} editBase={state === 'conflict' ? 6 : undefined} /></div>
    </section>)}
    <h2 style={{ margin: '32px 0 12px' }}>On the work item’s Findings card</h2>
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
      {samples.map(({ state, label, page, agents, sync }) => <section key={state} aria-label={label}>
        <WorkItemFindings page={page} workItemId={state} ticket={sync.destination?.ticket} agents={agents}
          onOpenFinding={() => { window.location.search = '?scene=findings-document&view=library&sync=' + state; }} />
      </section>)}
    </div>
  </main>;
}

export function partsState(id: string): FindingsSyncState | undefined {
  const row = ROWS.find(([state]) => state === id);
  return row && sceneOf('findings-document', { findingsState: row[0] }).findingsSync;
}
