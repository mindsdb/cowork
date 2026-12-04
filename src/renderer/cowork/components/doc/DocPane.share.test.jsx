// Opening a doc in the browser: the shared link when it is published (behind
// its access choice), else the rendered page from disk on desktop.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const state = vi.hoisted(() => ({
  publishedUrl: '', isElectron: true, publishTarget: null, menuProps: null, orgMode: false,
  publishOptions: null, refresh: null,
}));
const openExternal = vi.fn(async () => {});
const openPath = vi.fn(async () => ({ ok: true }));

// The agent saves the doc: a newer rev arrives through the doc stream.
function deliverAgentEdit() {
  act(() => {
    stream.handlers.onEvent({
      type: 'doc.updated', by: 'agent', rev: 3,
      doc: { schema: 'cowork.doc/1', id: 'a1', title: 'Plan', rev: 3, tabs: [{ id: 't_1', title: 'Plan', blocks: [] }] },
    });
  });
}

vi.mock('./docApi');

vi.mock('../../../platform/host', () => ({
  host: {
    get isElectron() { return state.isElectron; },
    get isWeb() { return !state.isElectron; },
    openExternal: (...a) => openExternal(...a),
    openPath: (...a) => openPath(...a),
    getApiOrigin: () => 'http://localhost:1',
  },
  isElectron: true,
  isWeb: false,
}));

vi.mock('../../../lib/orgMode', () => ({ useOrgMode: () => state.orgMode }));

vi.mock('../artifact/publish/usePublish', () => ({
  usePublish: (target, options) => {
    state.publishTarget = target;
    state.publishOptions = options;
    return { publishedUrl: state.publishedUrl, refresh: state.refresh };
  },
}));
vi.mock('../artifact/publish/PublishMenu', () => ({
  PublishMenu: (props) => { state.menuProps = props; return <button type="button">Share</button>; },
}));

import DocPane from './DocPane';
import { fetchDoc, resetDocApi, stream } from './docApi';

beforeEach(() => {
  resetDocApi();
  fetchDoc.mockResolvedValue({
    doc: { schema: 'cowork.doc/1', id: 'a1', title: 'Plan', rev: 2, tabs: [{ id: 't_1', title: 'Plan', blocks: [] }] },
    capabilities: { canEdit: true },
    card: { id: 'a1', title: 'Plan', format: 'doc', folder: '/p/.anton/artifacts/plan', path: '/p/.anton/artifacts/plan/doc.cdoc.json', htmlPath: '/p/.anton/artifacts/plan/doc.html' },
  });
  state.publishedUrl = '';
  state.isElectron = true;
  state.orgMode = false;
  state.refresh = vi.fn();
  openExternal.mockClear();
  openPath.mockClear();
});

afterEach(() => { vi.useRealTimers(); });

describe('DocPane sharing', () => {
  it('hands a Share asked for outside the pane to its menu, which opens it once', async () => {
    const request = {};
    render(<DocPane projectRef="p1" artifactId="a1" shareRequest={request} />);
    await screen.findByRole('button', { name: 'Share' });
    expect(state.menuProps.openRequest).toBe(request);
  });

  it('asks the menu to open nothing by itself otherwise', async () => {
    render(<DocPane projectRef="p1" artifactId="a1" />);
    await screen.findByRole('button', { name: 'Share' });
    expect(state.menuProps.openRequest).toBeNull();
  });

  it('shares the rendered page, not the doc file', async () => {
    render(<DocPane projectRef="p1" artifactId="a1" />);
    expect(await screen.findByRole('button', { name: 'Share' })).toBeInTheDocument();
    expect(state.publishTarget).toMatchObject({ path: '/p/.anton/artifacts/plan/doc.html', file_path: '/p/.anton/artifacts/plan/doc.html' });
    expect(state.publishTarget.folder).toBeUndefined();
    // The server republishes the page after each save: no Update step.
    expect(state.menuProps).toMatchObject({ noun: 'doc', followsEdits: true });
  });

  it('offers Share in org mode too', async () => {
    state.orgMode = true;
    render(<DocPane projectRef="p1" artifactId="a1" />);
    expect(await screen.findByRole('button', { name: 'Share' })).toBeInTheDocument();
    expect(state.publishOptions).toMatchObject({ enabled: true });
  });

  it.each([
    { org: true, calls: 0, title: 'in org mode an edit does not reread who the doc is shared with' },
    { org: false, calls: 1, title: 'on desktop a published doc rereads its publish state after an edit' },
  ])('$title', async ({ org, calls }) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    state.orgMode = org;
    state.publishedUrl = 'https://view.mindshub.ai/view/abc/123';
    render(<DocPane projectRef="p1" artifactId="a1" />);
    await screen.findByRole('button', { name: 'Share' });
    act(() => { vi.advanceTimersByTime(1200); });
    state.refresh.mockClear();
    deliverAgentEdit();
    act(() => { vi.advanceTimersByTime(1300); });
    expect(state.refresh).toHaveBeenCalledTimes(calls);
  });

  it('opens the shared link once published', async () => {
    state.publishedUrl = 'https://view.mindshub.ai/view/abc/123';
    const user = userEvent.setup();
    render(<DocPane projectRef="p1" artifactId="a1" />);
    await user.click(await screen.findByRole('button', { name: 'Open the shared page' }));
    expect(openExternal).toHaveBeenCalledWith('https://view.mindshub.ai/view/abc/123');
    expect(openPath).not.toHaveBeenCalled();
  });

  it('opens the page from disk on desktop before it is shared', async () => {
    const user = userEvent.setup();
    render(<DocPane projectRef="p1" artifactId="a1" />);
    await user.click(await screen.findByRole('button', { name: 'Open in browser' }));
    expect(openPath).toHaveBeenCalledWith('/p/.anton/artifacts/plan/doc.html');
  });

  it('asks to share first on the web, where there is no file to open', async () => {
    state.isElectron = false;
    render(<DocPane projectRef="p1" artifactId="a1" />);
    expect(await screen.findByRole('button', { name: 'Open in browser' })).toBeDisabled();
  });
});
