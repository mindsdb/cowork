import type { FindingsSyncState } from '../../shared/factory-contract';
import type { PageDetail, PageVersion } from '../cowork/factory/library/pages';
import type { Scene } from './factory-work-item-scenes';

export const DOCUMENT_ID = 'pg_57890000000000000000000000000000';
export const DOCUMENT_TITLE = 'Findings · Add retry to the sync job';
const LAST_SAVE = '2026-12-01T10:52:00-05:00';
const DECISION = 'A 404 won’t change on a retry, so the job fails at once.';

const BODY = `## Signed plan

1. Wrap the API call in a retry with backoff: 1, 2 and 4 seconds.
2. Keep the API client’s timeout on each try.
3. Log each try with its number and its wait.

## Decisions

### Plan

- **Keep the client’s timeout.** The API client already has a timeout setting, so the retry wraps the call and keeps that timeout.

### Build

- **Retry only timeouts and 5xx errors.** ${DECISION}
- **Stop after three tries.** A fourth wait would push the nightly import past its 6 AM window.

## Change log

**2026-12-01 10:52** · Build: handed you its build plan to approve.

**2026-12-01 10:21** · Build: asked you which errors retry, and you said not a 404.

**2026-12-01 09:52** · Plan: handed off to Build with the plan.

## Findings

### Build

#### Where the sync job calls the API

Only \`fetchBatch\` in \`src/sync/client.ts\` calls the API, so the retry wraps that one call and no other caller changes.

#### Why the job gives up today

On a timeout, \`runSync\` logs the error and returns, so the rows after the failed batch never load.`;

/** The Library and card boards share the same work item, Markdown and document identity. */
export function findingsDocumentScene(base: Scene, state: FindingsSyncState['state'] = 'synced'): Scene {
  const item = base.snapshot.work_items.find(row => row.id === base.workItemId)!;
  const note = base.pages.find(row => row.page_id === item.notes_page_id)!;
  const source = item.sources.find(link => link.provider === 'linear')!;
  const destination = {
    owner_user_id: item.owner_user_id, page_id: DOCUMENT_ID, project_id: item.project_id, work_item_id: item.id,
    workspace_id: 'northwind', viewer_id: 'alex-morgan', issue_id: 'issue-128', connection: 'Northwind', team: 'NW',
    ticket: source.ref, ticket_url: source.url,
  };
  const conflict = state === 'conflict';
  const synced = state !== 'local' && state !== 'needs_consent';
  const localEdit = BODY.replace(DECISION, 'A 404 won’t change on a retry, so the job fails at once and logs the response body.');
  const remoteEdit = BODY.replace(DECISION, 'A 429 retries too, after the wait the API asks for. ' + DECISION);
  const head = conflict ? 8 : 6;
  const page: PageDetail = {
    ...note, page_id: DOCUMENT_ID, title: DOCUMENT_TITLE, kind: 'findings', is_findings_document: true,
    path: 'findings/add-retry-to-the-sync-job.md',
    writer_name: 'Build', writer_flow_agent: 'build', writer_session_id: 'build', version: head, head_version: head,
    updated_at: conflict ? '2026-12-01T11:02:00-05:00' : LAST_SAVE, read_at: LAST_SAVE, body_markdown: conflict ? remoteEdit : BODY,
  };
  const saved: PageVersion = {
    page_id: DOCUMENT_ID, version: 6, base_version: 5, sha256: 'v6', actor: { kind: 'session', id: 'build' },
    actor_name: 'Build', actor_flow_agent: 'build', created_at: LAST_SAVE, summary: 'Build’s findings', restored_from: null,
  };
  const versions: PageVersion[] = conflict ? [
    { ...saved, version: 8, base_version: 7, sha256: 'v8', actor: { kind: 'external', id: null, provider: 'linear' },
      actor_name: undefined, actor_flow_agent: undefined, created_at: page.updated_at, summary: null },
    { ...saved, version: 7, base_version: 6, sha256: 'v7', actor: { kind: 'user', id: item.owner_user_id }, actor_name: undefined,
      actor_flow_agent: undefined, created_at: '2026-12-01T11:01:00-05:00', summary: null },
    saved,
  ] : [saved];
  return {
    ...base, pages: [page, note], sends: [], versions: [...versions, ...base.versions],
    events: [...base.events, { seq: (base.events.at(-1)?.seq ?? 0) + 1, kind: 'report.written', session_id: page.writer_session_id,
      work_item_id: item.id, at: saved.created_at, harness: 'claude_code', source: 'sidecar',
      data: { page_id: DOCUMENT_ID, version: saved.version, report_kind: 'findings' } }],
    versionBody: (version, id) => id === DOCUMENT_ID ? (version === 8 ? remoteEdit : version === 7 ? localEdit : BODY)
      : base.versionBody(version, id),
    snapshot: { ...base.snapshot, work_items: base.snapshot.work_items.map(row => row === item ? {
      ...row, sources: state === 'local' ? [] : row.sources, findings_page_id: DOCUMENT_ID,
    } : row) },
    tray: { notes: [], writer: { session_id: 'build', agent_name: 'Build', harness: 'claude_code' }, returned: null },
    findingsSync: {
      state, page_id: DOCUMENT_ID, destination: state === 'local' ? null : destination,
      document_url: synced ? 'https://linear.app/northwind/document/add-retry-findings' : null,
      last_synced_at: synced ? (conflict ? page.updated_at : '2026-12-01T11:00:00-05:00') : null,
      error: state === 'unavailable' ? 'connection_unavailable' : null,
      common_version: synced ? head : null, conflict_version: conflict ? 7 : null,
    },
  };
}
