import { emptyTrayAnswer } from '../../src/renderer/cowork/factory/library/trayFixtures';
import type { PageSummary } from '../../src/renderer/cowork/factory/library/pages';
import type { LinearTarget, PageSyncState, UploadPreview } from '../../src/shared/library-linear';

/** A synthetic diagram stored as a page image, just as the reader loads it from the sidecar. */
async function diagram(labels: string[]) {
  const canvas = new OffscreenCanvas(520, 64);
  const context = canvas.getContext('2d')!;
  context.fillStyle = '#edf1f9';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.font = '14px sans-serif';
  for (const [index, label] of labels.entries()) {
    const x = 14 + index * 170;
    context.fillStyle = '#d4def1';
    context.fillRect(x, 13, 146, 38);
    context.fillStyle = '#20324c';
    context.fillText(label, x + 73, 32);
    if (index + 1 < labels.length) context.fillText('→', x + 158, 32);
  }
  return new Response(await canvas.convertToBlob({ type: 'image/png' }));
}

/** An image address without a place to break, as a signed link has. */
const LONG_IMAGE = 'http://images.example.com/' + 'a1b2c3d4'.repeat(20) + '.png';

/** The two destinations and the page on the Library upload boards. */
export function linearFixture(page: PageSummary, mode: string) {
  const ticket: LinearTarget = { id: 'ticket-131', ref: 'ticket-131', kind: 'issue',
    label: 'NW-131 · Fix the flaky login test', status: 'In Progress', url: 'https://linear.app/example/issue/NW-131' };
  const project: LinearTarget = { id: 'project-1', ref: 'project-1', kind: 'project',
    label: 'Login and sessions', url: 'https://linear.app/example/project/northwind' };
  const long: LinearTarget = { id: 'ticket-140', ref: 'ticket-140', kind: 'issue', status: 'In Progress',
    label: 'NW-140 · Restore the workspace, its panes and the last open view when the app reopens after an update that restarts it while a session runs',
    url: 'https://linear.app/example/issue/NW-140' };
  const targets = [ticket, project, long];
  const destination = ({ status: _status, ...target }: LinearTarget) => ({ ...target, owner_user_id: 'owner', page_id: page.page_id,
    project_id: page.project_id, connection: 'Linear', team: 'NW', workspace_id: 'workspace', viewer_id: 'reader' });
  const body = [
    'The session store keeps the current workspace and restores it when the app reopens.',
    '## How a session opens', '![Session flow](../images/session-flow.png)',
    '## Where the session is stored', '![Storage layout](../images/storage-layout.png)',
  ].join('\n\n');
  let state: PageSyncState = { page_id: page.page_id, state: 'local', destination: null, document_url: null,
    last_synced_at: null, common_version: null, conflict_version: null, error: null, error_image: null,
    conflict_images: false };
  function link(target: LinearTarget) {
    state = { ...state, state: 'synced', destination: destination(target),
      document_url: 'https://linear.app/example/document/session-storage', common_version: 1,
      last_synced_at: new Date(Date.now() - 120000).toISOString() };
  }
  if (['synced', 'pending', 'conflict', 'unavailable', 'stopped', 'long-image', 'long-name'].includes(mode)) {
    link(mode === 'long-name' ? { ...project, label: 'Login, sessions and everything that restores a workspace after a restart '.repeat(3).trim() } : ticket);
    if (mode === 'conflict') Object.assign(state, { state: 'conflict', conflict_version: 2 });
    if (mode === 'pending' || mode === 'stopped') state.state = mode;
    if (mode === 'unavailable') Object.assign(state, { state: 'unavailable', error: 'image_upload_failed', error_image: 'images/session-flow.png' });
    if (mode === 'long-image') Object.assign(state, { state: 'unavailable', error: 'unsupported_image', error_image: LONG_IMAGE });
  }
  const base = '/factory/library/pages/' + page.page_id;
  return async (url: URL, init?: RequestInit): Promise<Response | undefined> => {
    const path = url.pathname;
    if (path.endsWith('/factory/version')) return Response.json({
      factory_api_version: '123456789abc', factory_api_markers: ['library-linear-upload'],
    });
    if (path.endsWith(base + '/files/images/session-flow.png')) return diagram(['Open workspace', 'Read session', 'Restore view']);
    if (path.endsWith(base + '/files/images/storage-layout.png')) return diagram(['Workspace', 'Session file', 'Last open view']);
    if (path.endsWith(base + '/read')) return Response.json({ ...page, head_version: 1, read_at: new Date().toISOString() });
    if (path.endsWith(base + '/versions')) return Response.json({ runs: [], versions: [{ page_id: page.page_id, version: 1,
      actor: { kind: 'user', id: 'owner' }, created_at: page.updated_at, summary: null, base_version: null, restored_from: null }] });
    if (path.endsWith(base)) return Response.json({ ...page, head_version: 1, version: 1, body_markdown: body, file_state: 'ok' });
    const tray = emptyTrayAnswer(url.href);
    if (tray) return tray;
    if (path.includes(base + '/versions/')) {
      const version = Number(path.split('/').pop());
      return Response.json({ page_id: page.page_id, version,
        body_markdown: version === 1 ? 'Keep the session for one hour.' : 'Keep the session for two hours.' });
    }
    if (!path.includes(base + '/linear-sync')) return undefined;
    const payload = init?.body ? JSON.parse(String(init.body)) : {};
    if (path.endsWith('/targets')) {
      const q = (url.searchParams.get('q') ?? '').toLowerCase();
      return Response.json({ targets: targets.filter(target => target.label.toLowerCase().includes(q)) });
    }
    if (path.endsWith('/preview')) {
      const target = targets.find(t => t.ref === payload.ref && t.kind === payload.kind);
      if (!target) return Response.json({ detail: 'out_of_scope' }, { status: 409 });
      if (target === long) return Response.json({ detail: { error: 'unsupported_image', image: LONG_IMAGE } }, { status: 409 });
      return Response.json({ page_id: page.page_id, title: page.title, version: 1, image_count: 2,
        image_names: ['session-flow.png', 'storage-layout.png'], image_digest: 'fixture', hidden_comments: 0,
        destination: destination(target) } satisfies UploadPreview);
    }
    if (path.endsWith('/confirm')) link(payload.preview.destination);
    if (path.endsWith('/retry') || path.endsWith('/resolve')) {
      link(ticket);
      state.conflict_version = null; state.error = null; state.error_image = null;
    }
    if (path.endsWith('/stop')) state = { ...state, state: 'stopped', conflict_version: null };
    return Response.json(state);
  };
}
