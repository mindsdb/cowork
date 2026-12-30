// DocPane against a mocked docs API: it renders the doc, follows the agent's
// writes live, sends the person's edits as ops, and reports what they look at.
import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('./docApi');
const realtime = vi.hoisted(() => ({ connection: null }));
vi.mock('../../../lib/realtimeConnection', () => ({ getRealtimeConnection: () => realtime.connection }));

import DocPane, { deletionNotice, exportChoices, writeErrorText } from './DocPane';
import { headerCorner } from '../layout/headerCorner';
import * as api from './docApi';
import { createBackend } from './coedit/fakeDocServer';
import { host } from '../../../platform/host';
import { COMMIT_MS } from './EditableText';
import { setDocsEnabled } from '../../../lib/docsEnabled';
import { onArtifactRenamed } from '../../lib/artifactsStore';

/**
 * A query on a doc just loaded, once the effects of the render that showed it
 * have run: `findBy*` resolves right after the commit, and acting then races
 * the passive effects (the selection listener, the title the lists hear).
 */
async function settled(query) {
  const el = await query;
  await act(async () => {});
  return el;
}

const doc = (rev = 2, extra = []) => ({
  schema: 'cowork.doc/1',
  id: 'a1',
  title: 'Vendor shortlist',
  rev,
  updated_at: new Date().toISOString(),
  tabs: [{
    id: 't_1',
    title: 'Vendor shortlist',
    blocks: [
      { id: 'b_lead', type: 'paragraph', text: 'Acme is the **pick**.', v: 1, by: 'agent' },
      { id: 'b_task', type: 'task', text: 'Sign by Friday', done: false, indent: 0, v: 1, by: 'agent' },
      ...extra,
    ],
  }],
});

beforeEach(() => {
  api.resetDocApi();
  api.fetchDoc.mockResolvedValue({ doc: doc(), capabilities: { canEdit: true } });
  api.postDocOps.mockImplementation(async (_p, _a, { ops }) => {
    const next = doc(3);
    if (ops[0]?.op === 'update' && ops[0].id === 'b_task') next.tabs[0].blocks[1].done = ops[0].set.done;
    return { doc: next, rev: 3, results: [] };
  });
});

describe('DocPane', () => {
  it('renders the doc as a page', async () => {
    render(<DocPane projectRef="p1" artifactId="a1" />);
    expect(await screen.findByRole('textbox', { name: 'Title' })).toHaveTextContent('Vendor shortlist');
    expect(screen.getByText('pick').tagName).toBe('STRONG');
    expect(screen.getByRole('checkbox', { name: 'Mark done' })).toBeInTheDocument();
  });

  it('shows the agent writing a section as it lands', async () => {
    render(<DocPane projectRef="p1" artifactId="a1" />);
    await screen.findByRole('textbox', { name: 'Title' });
    act(() => {
      api.stream.handlers.onEvent({
        type: 'doc.updated',
        by: 'agent',
        rev: 3,
        touched: { t_1: ['b_new'] },
        doc: doc(3, [{ id: 'b_new', type: 'heading', level: 2, text: 'Risks', v: 3, by: 'agent' }]),
      });
    });
    expect(await screen.findByText('Risks')).toBeInTheDocument();
    expect(screen.getByText('Agent is writing')).toBeInTheDocument();
    expect(document.querySelector('[data-block-id="b_new"]').className).toContain('doc-block--flash');
  });

  it('ignores the echo of its own write and older revisions', async () => {
    render(<DocPane projectRef="p1" artifactId="a1" />);
    await screen.findByRole('textbox', { name: 'Title' });
    act(() => api.stream.handlers.onEvent({ type: 'doc.updated', by: 'agent', rev: 1, doc: doc(1, [{ id: 'b_old', type: 'paragraph', text: 'Stale', v: 1 }]) }));
    expect(screen.queryByText('Stale')).toBeNull();
  });

  it('sends a person\'s edit as an op and keeps the result', async () => {
    const user = userEvent.setup();
    render(<DocPane projectRef="p1" artifactId="a1" />);
    await user.click(await screen.findByRole('checkbox', { name: 'Mark done' }));
    await waitFor(() => expect(api.postDocOps).toHaveBeenCalled());
    const [, , body] = api.postDocOps.mock.calls[0];
    expect(body.ops).toEqual([{ op: 'update', id: 'b_task', set: { done: true } }]);
    expect(body.tab).toBe('t_1');
    expect(await screen.findByRole('checkbox', { name: 'Mark not done' })).toBeInTheDocument();
  });

  it('reports the open doc for the next chat message', async () => {
    const onViewChange = vi.fn();
    render(<DocPane projectRef="p1" artifactId="a1" onViewChange={onViewChange} />);
    // Reported from an effect, which can run just after the page appears.
    await waitFor(() => expect(onViewChange).toHaveBeenLastCalledWith(expect.objectContaining({
      artifactId: 'a1', projectId: 'p1', tab: 't_1', rev: 2, mode: 'edit', title: 'Vendor shortlist',
    })));
  });

  it('is read-only for a viewer who cannot edit', async () => {
    api.fetchDoc.mockResolvedValue({ doc: doc(), capabilities: { canEdit: false } });
    render(<DocPane projectRef="p1" artifactId="a1" />);
    const title = await screen.findByLabelText('Title');
    expect(title.getAttribute('contenteditable')).toBe('false');
    expect(screen.queryByRole('button', { name: /^Options for / })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Add a block below / })).toBeNull();
  });

  it('lets a viewer copy selected words as Markdown, and nothing else from the bar', async () => {
    const user = userEvent.setup();
    api.fetchDoc.mockResolvedValue({ doc: doc(), capabilities: { canEdit: false } });
    // Only an agent's placeholder was picked: nothing to copy, and nothing said.
    api.fetchDocClipboard.mockResolvedValue({ markdown: '', html: '' });
    render(<DocPane projectRef="p1" artifactId="a1" />);
    await settled(screen.findByLabelText('Title'));
    const text = document.querySelector('[data-block-id="b_lead"] [data-doc-leaf="text"]').firstChild;
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 4);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
    act(() => { document.dispatchEvent(new Event('selectionchange')); });
    await user.click(await screen.findByRole('button', { name: 'Copy as Markdown' }));
    expect(screen.queryByRole('button', { name: /^Bold/ })).toBeNull();
    await waitFor(() => expect(api.fetchDocClipboard).toHaveBeenCalledWith('p1', 'a1', {
      tab: 't_1', blocks: [expect.objectContaining({ id: 'b_lead', text: 'Acme' })], rev: undefined,
    }));
    expect(screen.queryByText(/Copied|Copy failed/)).toBeNull();
  });

  it('claims nothing at rest, and says Saving… from the first keystroke until it is saved', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      let answer;
      api.postDocOps.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
      render(<DocPane projectRef="p1" artifactId="a1" />);
      await screen.findByRole('textbox', { name: 'Title' });
      // A doc is always saved; "Saved just now" stuck there for minutes and
      // showed even while keystrokes were still waiting to be sent.
      expect(screen.queryByText(/^Saved/)).toBeNull();
      expect(screen.queryByText('Saving…')).toBeNull();

      await user.type(screen.getByText('Sign by Friday'), '!');
      expect(screen.getByText('Saving…')).toBeInTheDocument();
      await act(async () => { vi.advanceTimersByTime(COMMIT_MS); });
      expect(api.postDocOps).toHaveBeenCalledTimes(1);
      expect(screen.getByText('Saving…')).toBeInTheDocument();
      await act(async () => { answer({ doc: doc(3), rev: 3, results: [] }); });
      expect(screen.queryByText('Saving…')).toBeNull();
      expect(screen.queryByText(/^Saved/)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not say Saving… for typing that edits nothing', async () => {
    // Found in review: any input under the pane counted, so asking the agent
    // for an edit read as "Saving…".
    const user = userEvent.setup();
    render(<DocPane projectRef="p1" artifactId="a1" onAskAgent={() => {}} />);
    await screen.findByRole('textbox', { name: 'Title' });
    await user.click(screen.getByRole('button', { name: 'Options for Paragraph “Acme is the pick.”' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Edit with agent…' }));
    await user.type(screen.getByPlaceholderText('What should change?'), 'Shorter');
    expect(screen.queryByText('Saving…')).toBeNull();
  });

  it('keeps "Edited … ago" current as time passes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setInterval', 'clearInterval', 'Date'] });
    try {
      render(<DocPane projectRef="p1" artifactId="a1" />);
      // Let EditedAgo install its interval before advancing the clock.
      expect(await settled(screen.findByText('Edited just now'))).toBeInTheDocument();
      await act(async () => { vi.advanceTimersByTime(3 * 60_000 + 1000); });
      expect(document.querySelector('.doc-byline').textContent).toContain('Edited 3m ago');
    } finally {
      vi.useRealTimers();
    }
  });

  it('says so when the doc is gone', async () => {
    api.fetchDoc.mockRejectedValue(Object.assign(new Error('gone'), { status: 404 }));
    render(<DocPane projectRef="p1" artifactId="a1" />);
    expect(await screen.findByText('This doc no longer exists.')).toBeInTheDocument();
  });
});

describe('DocPane and the title the lists show', () => {
  it('tells every list the doc\'s title, and again once the doc is renamed', async () => {
    const heard = vi.fn();
    const stop = onArtifactRenamed(heard);
    try {
      render(<DocPane projectRef="p1" artifactId="a1" />);
      await settled(screen.findByRole('textbox', { name: 'Title' }));
      expect(heard).toHaveBeenLastCalledWith({ id: 'a1', title: 'Vendor shortlist' });
      act(() => api.stream.handlers.onEvent({ type: 'doc.updated', by: 'agent', rev: 3, doc: { ...doc(3), title: 'Vendors 2027' } }));
      await waitFor(() => expect(heard).toHaveBeenLastCalledWith({ id: 'a1', title: 'Vendors 2027' }));
    } finally {
      stop();
    }
  });
});

describe('DocPane and the passage the chat sends', () => {
  const twoTabs = () => {
    const d = doc();
    d.tabs.push({ id: 't_2', title: 'Risks', blocks: [{ id: 'b_risk', type: 'paragraph', text: 'Lock-in', v: 1 }] });
    return d;
  };
  /** Picks the first `n` letters of `el`'s first words, as the person dragging over them. */
  function pick(el, n) {
    const range = document.createRange();
    range.setStart(el.firstChild, 0);
    range.setEnd(el.firstChild, n);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
    act(() => { document.dispatchEvent(new Event('selectionchange')); });
  }
  const lastView = (fn) => fn.mock.calls.at(-1)[0];

  afterEach(() => { window.getSelection().removeAllRanges(); });

  it('reports the passage picked until the caret is back in the page', async () => {
    // Found in review: a passage picked once rode on every later message.
    const onViewChange = vi.fn();
    render(<DocPane projectRef="p1" artifactId="a1" onViewChange={onViewChange} />);
    const lead = (await settled(screen.findByText('pick'))).parentElement;
    pick(lead, 4);
    await waitFor(() => expect(lastView(onViewChange).selection).toEqual({ blockIds: ['b_lead'], quote: 'Acme' }));

    const range = document.createRange();
    range.setStart(lead.firstChild, 2);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
    act(() => { document.dispatchEvent(new Event('selectionchange')); });
    await waitFor(() => expect(lastView(onViewChange)).not.toHaveProperty('selection'));
  });

  it('drops the pick when another tab opens, for good', async () => {
    // Found in review: it stayed, and went out with the other tab's id.
    api.fetchDoc.mockResolvedValue({ doc: twoTabs(), capabilities: { canEdit: true } });
    const user = userEvent.setup();
    const onViewChange = vi.fn();
    render(<DocPane projectRef="p1" artifactId="a1" onViewChange={onViewChange} />);
    pick((await settled(screen.findByText('pick'))).parentElement, 4);
    await waitFor(() => expect(lastView(onViewChange).selection).toBeDefined());

    await user.click(screen.getByRole('tab', { name: 'Risks' }));
    await waitFor(() => expect(lastView(onViewChange).tab).toBe('t_2'));
    expect(lastView(onViewChange)).not.toHaveProperty('selection');
    await user.click(screen.getByRole('tab', { name: 'Vendor shortlist' }));
    await waitFor(() => expect(lastView(onViewChange).tab).toBe('t_1'));
    expect(lastView(onViewChange)).not.toHaveProperty('selection');
  });

  it('opens on the tab it is given, and on the first when that tab is gone', async () => {
    api.fetchDoc.mockResolvedValue({ doc: twoTabs(), capabilities: { canEdit: true } });
    const first = render(<DocPane projectRef="p1" artifactId="a1" initialTab="t_2" />);
    expect(await screen.findByRole('tab', { name: 'Risks' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Lock-in')).toBeInTheDocument();
    first.unmount();

    render(<DocPane projectRef="p1" artifactId="a1" initialTab="t_gone" />);
    expect(await screen.findByRole('tab', { name: 'Vendor shortlist' })).toHaveAttribute('aria-selected', 'true');
  });
});

describe('DocPane when the app\'s server is unreachable', () => {
  it('keeps an edit made while the server is down and saves it once it answers', async () => {
    // Found killing the server mid-edit: the edit was dropped, and the doc
    // reloaded without it once the server came back.
    const user = userEvent.setup();
    let down = true;
    const sent = [];
    api.postDocOps.mockImplementation(async (_p, _a, body) => {
      sent.push(body.ops);
      if (down) throw new TypeError('Failed to fetch');
      const next = doc(3);
      next.tabs[0].blocks[1].done = true;
      return { doc: next, rev: 3, results: [] };
    });
    render(<DocPane projectRef="p1" artifactId="a1" />);
    await user.click(await screen.findByRole('checkbox', { name: 'Mark done' }));
    expect(await screen.findByText(/Your edits are kept here/)).toBeInTheDocument();
    expect(screen.getByText('Not saved yet')).toBeInTheDocument();
    // Still shown as done: the edit is kept, not rolled back.
    expect(screen.getByRole('checkbox', { name: 'Mark not done' })).toBeInTheDocument();

    down = false;
    act(() => api.stream.handlers.onReconnect());
    await waitFor(() => expect(screen.queryByText(/Your edits are kept here/)).toBeNull());
    expect(sent.at(-1)).toEqual([{ op: 'update', id: 'b_task', set: { done: true } }]);
    expect(screen.queryByText('Not saved yet')).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'Mark not done' })).toBeInTheDocument();
  });

  it('retries on its own while the stream has not noticed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      let calls = 0;
      api.postDocOps.mockImplementation(async () => {
        calls += 1;
        if (calls < 3) throw new TypeError('Failed to fetch');
        return { doc: doc(3), rev: 3, results: [] };
      });
      render(<DocPane projectRef="p1" artifactId="a1" />);
      await user.click(await screen.findByRole('checkbox', { name: 'Mark done' }));
      expect(calls).toBe(1);
      expect(await screen.findByText(/Your edits are kept here/)).toBeInTheDocument();
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      expect(calls).toBe(2);
      await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
      expect(calls).toBe(3);
      expect(screen.queryByText(/Your edits are kept here/)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('says an edit the server failed on was not saved, not that the server cannot be reached', async () => {
    // Found in review: a 5xx said "Can’t reach Cowork’s local server" and
    // promised to save the edit later, then sent it again.
    const user = userEvent.setup();
    api.postDocOps.mockRejectedValue(Object.assign(new Error('Doc request failed (500)'), { status: 500 }));
    render(<DocPane projectRef="p1" artifactId="a1" />);
    await user.click(await screen.findByRole('checkbox', { name: 'Mark done' }));
    expect(await screen.findByText('That edit couldn’t be saved. The doc shows what is saved.')).toBeInTheDocument();
    expect(screen.queryByText(/Can’t reach/)).toBeNull();
    expect(screen.queryByText('Not saved yet')).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'Mark done' })).toBeInTheDocument();
    expect(api.postDocOps).toHaveBeenCalledTimes(1);
  });

  it('still drops an edit the server refused, and says so', async () => {
    const user = userEvent.setup();
    api.postDocOps.mockRejectedValue(Object.assign(new Error('no such block'), { status: 422, code: 'no_block' }));
    render(<DocPane projectRef="p1" artifactId="a1" />);
    await user.click(await screen.findByRole('checkbox', { name: 'Mark done' }));
    expect(await screen.findByText('That edit couldn’t be saved. The doc shows what is saved.')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Mark done' })).toBeInTheDocument());
    expect(api.postDocOps).toHaveBeenCalledTimes(1);
  });
});

describe('DocPane export', () => {
  it('does not claim the file is saved while the save dialog is still open', async () => {
    // Found on the packaged app: "Saved X.docx" showed behind the macOS save
    // dialog, and stayed true-sounding after Cancel.
    const user = userEvent.setup();
    api.downloadDocExport.mockResolvedValue('Vendor-shortlist.docx');
    render(<DocPane projectRef="p1" artifactId="a1" />);
    await user.click(await screen.findByRole('button', { name: 'Export' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Word (.docx)' }));
    expect(await screen.findByText('Exporting Vendor-shortlist.docx…')).toBeInTheDocument();
    expect(screen.queryByText(/^Saved/)).toBeNull();
    expect(api.downloadDocExport).toHaveBeenCalledWith('p1', 'a1', 'docx');
  });
});


describe('DocPane adding a tab', () => {
  it('adds one from a doc of one tab, and opens it with its title ready to name', async () => {
    const two = { ...doc(3), tabs: [...doc(3).tabs, { id: 't_new', title: 'Untitled', blocks: [] }] };
    api.postDocOps.mockResolvedValue({ doc: two, rev: 3, results: [] });
    const user = userEvent.setup();
    render(<DocPane projectRef="p1" artifactId="a1" />);
    await user.click(await screen.findByRole('button', { name: 'Add tab' }));
    await waitFor(() => expect(api.postDocOps).toHaveBeenCalled());
    expect(api.postDocOps.mock.calls[0][2].ops).toEqual([{ op: 'add_tab', title: 'Untitled' }]);
    expect(await screen.findByRole('tab', { name: 'Untitled', selected: true })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Title' })).toHaveFocus());
    expect(screen.getByRole('textbox', { name: 'Title' })).toHaveTextContent('Untitled');
    expect(window.getSelection().toString()).toBe('Untitled');
  });
});


describe('DocPane renaming the doc from its header', () => {
  const twoTabs = () => ({ ...doc(), tabs: [...doc().tabs, { id: 't_2', title: 'Risks', blocks: [] }] });
  beforeEach(() => {
    api.fetchDoc.mockResolvedValue({ doc: twoTabs() });
    api.postDocOps.mockImplementation(async (_p, _a, { ops }) => {
      const next = { ...twoTabs(), rev: 3 };
      if (ops[0]?.op === 'rename_doc') next.title = ops[0].title;
      return { doc: next, rev: 3, results: [] };
    });
  });

  async function startRenaming(user) {
    await user.click(await screen.findByRole('button', { name: 'Rename doc: Vendor shortlist' }));
    const field = screen.getByRole('textbox', { name: 'Doc name' });
    expect(field).toHaveFocus();
    expect(field.selectionStart).toBe(0);
    expect(field.selectionEnd).toBe('Vendor shortlist'.length);
    return field;
  }

  it('renames the doc, not the tab, in a doc of two tabs, and tells the lists', async () => {
    const heard = vi.fn();
    const stop = onArtifactRenamed(heard);
    try {
      const user = userEvent.setup();
      render(<DocPane projectRef="p1" artifactId="a1" />);
      const field = await startRenaming(user);
      await user.clear(field);
      await user.keyboard('  Vendors 2027  {Enter}');
      await waitFor(() => expect(api.postDocOps).toHaveBeenCalled());
      expect(api.postDocOps.mock.calls[0][2].ops).toEqual([{ op: 'rename_doc', title: 'Vendors 2027' }]);
      const renamed = await screen.findByRole('button', { name: 'Rename doc: Vendors 2027' });
      expect(renamed).toHaveFocus();
      expect(heard).toHaveBeenLastCalledWith({ id: 'a1', title: 'Vendors 2027' });
      // The page's title still names the tab.
      expect(screen.getByRole('textbox', { name: 'Title' })).toHaveTextContent('Vendor shortlist');
    } finally {
      stop();
    }
  });

  it('renames on leaving the field too', async () => {
    const user = userEvent.setup();
    render(<DocPane projectRef="p1" artifactId="a1" />);
    const field = await startRenaming(user);
    await user.clear(field);
    await user.keyboard('Shortlist');
    await user.click(screen.getByRole('textbox', { name: 'Title' }));
    await waitFor(() => expect(api.postDocOps).toHaveBeenCalled());
    expect(api.postDocOps.mock.calls[0][2].ops).toEqual([{ op: 'rename_doc', title: 'Shortlist' }]);
  });

  it('puts the name back on Escape, without closing what the doc is open in', async () => {
    const outside = vi.fn();
    document.addEventListener('keydown', outside);
    try {
      const user = userEvent.setup();
      render(<DocPane projectRef="p1" artifactId="a1" />);
      const field = await startRenaming(user);
      await user.clear(field);
      await user.keyboard('Something else{Escape}');
      expect(await screen.findByRole('button', { name: 'Rename doc: Vendor shortlist' })).toHaveFocus();
      expect(outside.mock.calls.map(([e]) => e.key)).not.toContain('Escape');
      expect(api.postDocOps).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener('keydown', outside);
    }
  });

  it('sends nothing for an emptied or unchanged name', async () => {
    const user = userEvent.setup();
    render(<DocPane projectRef="p1" artifactId="a1" />);
    await user.clear(await startRenaming(user));
    await user.keyboard('   {Enter}');
    await startRenaming(user);
    await user.keyboard('{Enter}');
    expect(screen.getByRole('button', { name: 'Rename doc: Vendor shortlist' })).toBeInTheDocument();
    expect(api.postDocOps).not.toHaveBeenCalled();
  });

  it('keeps a rename the agent made while the field was open and left as it was', async () => {
    const user = userEvent.setup();
    render(<DocPane projectRef="p1" artifactId="a1" />);
    await startRenaming(user);
    act(() => api.stream.handlers.onEvent({ type: 'doc.updated', by: 'agent', rev: 3, doc: { ...twoTabs(), rev: 3, title: 'Vendors 2027' } }));
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('button', { name: 'Rename doc: Vendors 2027' })).toBeInTheDocument();
    expect(api.postDocOps).not.toHaveBeenCalled();
  });

  it('is plain text for a viewer who cannot edit', async () => {
    api.fetchDoc.mockResolvedValue({ doc: twoTabs(), capabilities: { canEdit: false } });
    render(<DocPane projectRef="p1" artifactId="a1" />);
    await screen.findByLabelText('Title');
    expect(document.querySelector('.doc-header__title')).toHaveTextContent('Vendor shortlist');
    expect(screen.queryByRole('button', { name: /^Rename doc/ })).toBeNull();
  });
});

describe('DocPane folding the tabs away', () => {
  const twoTabs = (rev = 2, extra = []) => ({
    ...doc(rev),
    tabs: [...doc(rev).tabs, { id: 't_2', title: 'Risks', blocks: [{ id: 'b_risk', type: 'paragraph', text: 'Slips.', v: 1 }, ...extra] }],
  });
  beforeEach(() => {
    localStorage.removeItem('cowork:doc-tabs-hidden:v1');
    api.fetchDoc.mockResolvedValue({ doc: twoTabs(), capabilities: { canEdit: true } });
  });
  afterEach(() => localStorage.removeItem('cowork:doc-tabs-hidden:v1'));

  it('folds the rail away and brings it back from the page, and keeps the choice for the next doc', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<DocPane projectRef="p1" artifactId="a1" />);
    await user.click(await screen.findByRole('button', { name: 'Hide tabs' }));
    expect(document.querySelector('.doc-tabs')).toHaveAttribute('data-hidden');
    const show = screen.getByRole('button', { name: 'Show tabs' });
    await waitFor(() => expect(show).toHaveFocus());
    unmount();

    render(<DocPane projectRef="p1" artifactId="a2" />);
    await user.click(await screen.findByRole('button', { name: 'Show tabs' }));
    expect(document.querySelector('.doc-tabs')).not.toHaveAttribute('data-hidden');
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Vendor shortlist', selected: true })).toHaveFocus());
    expect(screen.queryByRole('button', { name: /Show tabs/ })).toBeNull();
  });

  it('marks the way back when the agent changes a tab out of sight', async () => {
    const user = userEvent.setup();
    render(<DocPane projectRef="p1" artifactId="a1" />);
    await user.click(await screen.findByRole('button', { name: 'Hide tabs' }));
    act(() => api.stream.handlers.onEvent({
      type: 'doc.updated', by: 'agent', rev: 3, touched: { t_2: ['b_new'] },
      doc: twoTabs(3, [{ id: 'b_new', type: 'paragraph', text: 'New risk.', v: 3, by: 'agent' }]),
    }));
    expect(await screen.findByRole('button', { name: 'Show tabs (a tab has changed)' })).toBeInTheDocument();
  });

  it('puts Show tabs on the page where Hide tabs was, and keeps the doc icon in the header', async () => {
    const user = userEvent.setup();
    render(<DocPane projectRef="p1" artifactId="a1" />);
    const hide = await screen.findByRole('button', { name: 'Hide tabs' });
    expect(document.querySelector('.doc-header__icon')).toBeInTheDocument();
    expect(document.querySelector('.doc-body')).not.toHaveAttribute('data-tabs-hidden');
    await user.click(hide);
    const show = screen.getByRole('button', { name: 'Show tabs' });
    expect(show.closest('.doc-header')).toBeNull();
    expect(show.closest('.doc-tabs')).toBeNull();
    expect(show.closest('.doc-tabs-show').parentElement).toHaveClass('doc-body');
    expect(document.querySelector('.doc-body')).toHaveAttribute('data-tabs-hidden');
    expect(document.querySelector('.doc-header__icon')).toBeInTheDocument();
  });
});

describe('the header in a corner something is drawn over', () => {
  // The desktop app on a Mac, which draws the window's buttons over the page.
  function asMacApp() {
    const wasElectron = host.isElectron;
    host.isElectron = true;
    const isMac = vi.spyOn(host, 'isMac').mockReturnValue(true);
    return () => { host.isElectron = wasElectron; isMac.mockRestore(); };
  }

  it('is the window title bar when it fills the window on a Mac', () => {
    const restore = asMacApp();
    try {
      expect(headerCorner({ fillsWindow: true })).toBe('window');
      expect(headerCorner({ fillsWindow: true, expanded: true })).toBe('window');
    } finally { restore(); }
  });

  it('needs no room where nothing is drawn over the window', () => {
    expect(headerCorner({ fillsWindow: true })).toBeUndefined(); // the web
    const wasElectron = host.isElectron;
    host.isElectron = true; // Windows draws its title bar above the page
    const isMac = vi.spyOn(host, 'isMac').mockReturnValue(false);
    try {
      expect(headerCorner({ fillsWindow: true })).toBeUndefined();
    } finally { host.isElectron = wasElectron; isMac.mockRestore(); }
  });

  it('leaves room for the desktop\'s own buttons when it fills the window on Linux', () => {
    const wasElectron = host.isElectron;
    host.isElectron = true;
    const overlay = vi.spyOn(host, 'hasWindowButtonOverlay').mockReturnValue(true);
    try {
      expect(headerCorner({ fillsWindow: true })).toBe('window-buttons');
      expect(headerCorner({ expanded: true })).toBe('main');
    } finally { host.isElectron = wasElectron; overlay.mockRestore(); }
  });

  it('leaves room beside the open-sidebar button when expanded', () => {
    expect(headerCorner({ expanded: true })).toBe('main');
    expect(headerCorner({ expanded: false })).toBeUndefined();
  });

  it('marks the corner on the pane', async () => {
    const restore = asMacApp();
    try {
      render(<DocPane projectRef="p1" artifactId="a1" fillsWindow />);
      await screen.findByRole('textbox', { name: 'Title' });
      expect(screen.getByRole('region', { name: 'Vendor shortlist' })).toHaveAttribute('data-corner', 'window');
    } finally { restore(); }
  });
});

describe('the Export menu', () => {
  it('lists what the server offers here, all four from a server that does not say', () => {
    const keys = exportChoices;
    expect(keys(undefined)).toEqual(['docx', 'pdf', 'md', 'html']);
    expect(keys(['docx', 'md', 'html'])).toEqual(['docx', 'md', 'html']);
    expect(keys(['md', 'html'])).toEqual(['md', 'html']);
  });

  it('leaves PDF out where the server has no render service for it', async () => {
    const user = userEvent.setup();
    api.fetchDoc.mockResolvedValue({ doc: doc(), capabilities: { canEdit: true, exportFormats: ['docx', 'md', 'html'] } });
    render(<DocPane projectRef="p1" artifactId="a1" />);
    await screen.findByRole('textbox', { name: 'Title' });
    await user.click(screen.getByRole('button', { name: 'Export' }));
    expect(await screen.findByRole('menuitem', { name: 'Word (.docx)' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'PDF' })).toBeNull();
  });
});


describe('DocPane undo, notices and shortcuts', () => {
  const answered = (extra = {}) => async (_p, _a, { ops }) => ({ doc: doc(3), rev: 3, results: [], ...extra, sent: ops });

  it('undoes the last edit with Cmd+Z: the doc\'s undo, sent as the server answered it', async () => {
    const user = userEvent.setup();
    const undo = [{ op: 'update', tab: 't_1', id: 'b_task', set: { done: false } }];
    api.postDocOps.mockImplementation(answered({ undo }));
    render(<DocPane projectRef="p1" artifactId="a1" />);
    await user.click(await screen.findByRole('checkbox', { name: 'Mark done' }));
    await waitFor(() => expect(api.postDocOps).toHaveBeenCalledTimes(1));
    const lead = screen.getByText('pick').closest('[contenteditable="true"]');
    lead.focus();
    await user.keyboard('{Meta>}z{/Meta}');
    await waitFor(() => expect(api.postDocOps).toHaveBeenCalledTimes(2));
    expect(api.postDocOps.mock.calls[1][2].ops).toEqual(undo);
  });

  it('leaves Cmd+Z to a text box of its own in the pane (the ask bar, a comment)', async () => {
    const user = userEvent.setup();
    api.postDocOps.mockImplementation(answered({ undo: [{ op: 'update', tab: 't_1', id: 'b_task', set: { done: false } }] }));
    render(<DocPane projectRef="p1" artifactId="a1" />);
    await user.click(await screen.findByRole('checkbox', { name: 'Mark done' }));
    await waitFor(() => expect(api.postDocOps).toHaveBeenCalledTimes(1));
    const box = document.createElement('textarea');
    screen.getByRole('region').appendChild(box);
    box.focus();
    await user.keyboard('{Meta>}z{/Meta}');
    expect(api.postDocOps).toHaveBeenCalledTimes(1);
    expect(box).toHaveFocus();
  });

  it('takes the Edit menu\'s Undo (a historyUndo input) the same way, not the browser\'s', async () => {
    const user = userEvent.setup();
    const undo = [{ op: 'update', tab: 't_1', id: 'b_task', set: { done: false } }];
    api.postDocOps.mockImplementation(answered({ undo }));
    render(<DocPane projectRef="p1" artifactId="a1" />);
    await user.click(await screen.findByRole('checkbox', { name: 'Mark done' }));
    await waitFor(() => expect(api.postDocOps).toHaveBeenCalledTimes(1));
    const lead = screen.getByText('pick').closest('[contenteditable="true"]');
    const ev = new InputEvent('beforeinput', { inputType: 'historyUndo', bubbles: true, cancelable: true });
    act(() => { document.activeElement.blur(); lead.dispatchEvent(ev); });
    expect(ev.defaultPrevented).toBe(true);
    await waitFor(() => expect(api.postDocOps).toHaveBeenCalledTimes(2));
    // From the page's body (as the menu leaves it), the caret goes to the block undone.
    await waitFor(() => expect(lead).toHaveFocus());
  });

  // Found in the packaged app: an undo that took the caret's block away (a
  // split put back) left the focus on the page's body, where Shift+Cmd+Z
  // never reached the doc.
  describe('when an undo takes the caret\'s block away', () => {
    const half = { id: 'b_half', type: 'paragraph', text: 'second half', v: 3, by: 'user' };
    const without = (d, id) => ({ ...d, tabs: [{ ...d.tabs[0], blocks: d.tabs[0].blocks.filter((b) => b.id !== id) }] });
    const steps = (after, gone) => {
      const redo = [{ op: 'insert', tab: 't_1', position: 'start', blocks: [{ id: gone, type: 'paragraph', text: 'x' }] }];
      api.postDocOps.mockImplementation(async (_p, _a, { ops }) => (ops[0].op === 'delete'
        ? { doc: { ...without(after, gone), rev: 4 }, rev: 4, results: [], undo: redo }
        : { doc: after, rev: 3, results: [], undo: [{ op: 'delete', tab: 't_1', target: [gone] }] }));
      return redo;
    };
    const undoThenRedo = async (user, gone) => {
      await user.click(await screen.findByRole('checkbox', { name: 'Mark done' }));
      await waitFor(() => expect(api.postDocOps).toHaveBeenCalledTimes(1));
      screen.getByRole('region').querySelector(`[data-block-id="${gone}"] [contenteditable="true"]`).focus();
      await user.keyboard('{Meta>}z{/Meta}');
      await waitFor(() => expect(api.postDocOps).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(screen.getByRole('region').querySelector(`[data-block-id="${gone}"]`)).toBeNull());
    };

    it('puts the caret in the block before it, where a split\'s text went back', async () => {
      const user = userEvent.setup();
      const redo = steps(doc(3, [half]), 'b_half');
      render(<DocPane projectRef="p1" artifactId="a1" />);
      await undoThenRedo(user, 'b_half');
      await waitFor(() => expect(document.activeElement.closest('[data-block-id]')?.dataset.blockId).toBe('b_task'));
      await user.keyboard('{Meta>}{Shift>}z{/Shift}{/Meta}');
      await waitFor(() => expect(api.postDocOps).toHaveBeenCalledTimes(3));
      expect(api.postDocOps.mock.calls[2][2].ops).toEqual(redo);
    });

    it('keeps the focus on the pane when no block is left before it', async () => {
      const user = userEvent.setup();
      const redo = steps(doc(3), 'b_lead');
      render(<DocPane projectRef="p1" artifactId="a1" />);
      await undoThenRedo(user, 'b_lead');
      const pane = screen.getByRole('region');
      await waitFor(() => expect(pane).toHaveFocus());
      await user.keyboard('{Meta>}{Shift>}z{/Shift}{/Meta}');
      await waitFor(() => expect(api.postDocOps).toHaveBeenCalledTimes(3));
      expect(api.postDocOps.mock.calls[2][2].ops).toEqual(redo);
      // Focusable only while it holds the focus: a click elsewhere in it lands as before.
      act(() => { pane.blur(); });
      expect(pane).not.toHaveAttribute('tabindex');
    });
  });

  it('claims Cmd+B in the doc\'s text, so the app\'s sidebar shortcut leaves it alone', async () => {
    render(<DocPane projectRef="p1" artifactId="a1" />);
    const lead = (await settled(screen.findByText('pick'))).closest('[contenteditable="true"]');
    let seen;
    const spy = (e) => { seen = e.defaultPrevented; };
    window.addEventListener('keydown', spy);
    act(() => { lead.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', metaKey: true, bubbles: true, cancelable: true })); });
    window.removeEventListener('keydown', spy);
    expect(seen).toBe(true);
  });

  it('offers to undo a deletion that took something', async () => {
    expect(deletionNotice(doc(), [{ op: 'delete', target: ['b_lead'] }], 't_1')).toBe('Deleted a block');
    expect(deletionNotice(doc(2, [{ id: 'b_empty', type: 'paragraph', text: '' }]), [{ op: 'delete', target: ['b_empty'] }], 't_1')).toBeNull();
    expect(deletionNotice(doc(), [{ op: 'update', id: 'b_lead', set: { text: 'x' } }, { op: 'delete', target: ['b_task'] }], 't_1')).toBeNull();
    const two = { ...doc(), tabs: [...doc().tabs, { id: 't_2', title: 'Launch week', blocks: [] }] };
    expect(deletionNotice(two, [{ op: 'delete_tab', tab: 't_2' }])).toBe('Deleted the tab “Launch week”');
    const table = { id: 'b_t', type: 'table', columns: [{ id: 'c_1', name: 'Value', kind: 'number' }, { id: 'c_2', name: 'Note', kind: 'text' }], rows: [] };
    expect(deletionNotice(doc(2, [table]), [{ op: 'delete_column', table: 'b_t', col: 'c_1' }], 't_1')).toBe('Deleted the column “Value”');
    expect(deletionNotice(doc(2, [table]), [{ op: 'delete_rows', table: 'b_t', rows: ['r_1', 'r_2'] }], 't_1')).toBe('Deleted 2 rows');
  });

  it('says a refused edit plainly, not in the words meant for the agent', () => {
    expect(writeErrorText(Object.assign(new Error('op 1 (update, counting from 0): nothing to change'), { status: 422 })))
      .toBe('That edit couldn’t be saved. The doc shows what is saved.');
    expect(writeErrorText({ code: 'too_big' })).toMatch(/too large/);
    expect(writeErrorText({ code: 'gone' })).toMatch(/Someone else changed that part first/);
    expect(writeErrorText({ code: 'changed' })).toMatch(/Someone else changed that part first/);
    expect(writeErrorText({ code: 'forbidden' })).toMatch(/no longer edit/);
  });

  it('gives back the words of an edit refused in a doc edited together', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(async () => {});
    vi.spyOn(navigator.clipboard, 'writeText').mockImplementation(writeText);
    const edited = createBackend({ ...doc(0), tabs: [{ id: 't', title: 'T', blocks: [{ id: 'b_1', type: 'paragraph', text: 'One' }] }] });
    const editor = edited.newEditor();
    editor.refuse = () => 'changed';
    Object.assign(realtime, { connection: editor.connection });
    for (const name of ['joinDoc', 'fetchDocState', 'fetchDocChanges']) api[name].mockImplementation(editor.api[name]);
    api.fetchDoc.mockImplementation(async () => ({ doc: { ...edited.server.now(), rev: 0 }, capabilities: { canEdit: true } }));
    const { unmount } = render(<DocPane projectRef="p" artifactId="a" onClose={() => {}} />);
    await waitFor(() => expect(editor.connection.sent.map((m) => m.type)).toContain('doc.open'));
    const field = screen.getByRole('textbox', { name: 'Paragraph' });
    await user.click(field);
    await user.type(field, ' more words');
    expect(await screen.findByText('more words', { exact: false, selector: 'q' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Copy your text' }));
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('more words'));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Copy your text' })).toBe(null));
    unmount();
  });

  it('gives an editor the page to edit, and keeps the owner\'s actions from them', async () => {
    const user = userEvent.setup();
    const edited = createBackend({ ...doc(0), tabs: [{ id: 't', title: 'T', blocks: [{ id: 'b_1', type: 'paragraph', text: 'One' }] }] });
    const editor = edited.newEditor();
    Object.assign(realtime, { connection: editor.connection });
    for (const name of ['joinDoc', 'fetchDocState', 'fetchDocChanges']) api[name].mockImplementation(editor.api[name]);
    api.fetchDoc.mockImplementation(async () => ({ doc: { ...edited.server.now(), rev: 0 }, capabilities: { canEdit: false } }));
    const { unmount } = render(<DocPane projectRef="p" artifactId="a" onClose={() => {}} />);
    expect(await screen.findByRole('textbox', { name: 'Paragraph' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Version history' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    expect(await screen.findByRole('menuitem', { name: 'Delete' })).toHaveTextContent('Owner only');
    unmount();
  });

  it('copies the doc as Markdown through the app\'s clipboard helper', async () => {
    const user = userEvent.setup();
    api.fetchDocMarkdown.mockResolvedValue('# Vendor shortlist');
    const writeText = vi.fn(async () => { throw new Error('Write permission denied.'); });
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    document.execCommand = vi.fn(() => true);
    render(<DocPane projectRef="p1" artifactId="a1" />);
    await user.click(await screen.findByRole('button', { name: 'Export' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Copy as Markdown' }));
    expect(await screen.findByText('Copied as Markdown')).toBeInTheDocument();
    expect(document.execCommand).toHaveBeenCalledWith('copy');
  });
});

describe('DocPane blocks the agent was asked to edit', () => {
  const lead = () => document.querySelector('[data-block-id="b_lead"]');
  /** Asks the agent about the lead paragraph from its block menu, in a doc of its own (the locks outlive a test). */
  async function ask(onAskAgent, artifactId) {
    const user = userEvent.setup();
    render(<DocPane projectRef="p1" artifactId={artifactId} onAskAgent={onAskAgent} />);
    await user.click(await screen.findByRole('button', { name: 'Options for Paragraph “Acme is the pick.”' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Edit with agent…' }));
    await user.type(screen.getByPlaceholderText('What should change?'), 'Shorter{Enter}');
  }

  it('locks them, with a spinner, until the agent\'s write lands on them', async () => {
    const onAskAgent = vi.fn(async () => true);
    await ask(onAskAgent, 'a_lock_write');
    expect(onAskAgent).toHaveBeenCalledWith(expect.objectContaining({ blockIds: ['b_lead'], onTurnEnd: expect.any(Function) }));
    await waitFor(() => expect(lead()).toHaveClass('doc-block--locked'));
    expect(screen.getByRole('status', { name: 'The agent is editing this block' })).toBeInTheDocument();
    expect(screen.getByText('Sign by Friday').getAttribute('contenteditable')).toBe('true');

    const written = doc(4);
    written.tabs[0].blocks[0] = { ...written.tabs[0].blocks[0], text: 'Acme.', v: 4 };
    act(() => api.stream.handlers.onEvent({ type: 'doc.updated', by: 'agent', rev: 4, doc: written, touched: { t_1: ['b_lead'] } }));
    await waitFor(() => expect(lead()).not.toHaveClass('doc-block--locked'));
    expect(screen.getByText('Acme.').getAttribute('contenteditable')).toBe('true');
  });

  it('unlocks them when the agent replaces the block', async () => {
    await ask(vi.fn(async () => true), 'a_lock_replace');
    await waitFor(() => expect(lead()).toHaveClass('doc-block--locked'));
    const replaced = doc(4);
    replaced.tabs[0].blocks[0] = { id: 'b_new', type: 'paragraph', text: 'Acme.', v: 4, by: 'agent' };
    act(() => api.stream.handlers.onEvent({ type: 'doc.updated', by: 'agent', rev: 4, doc: replaced, removed: { t_1: ['b_lead'] } }));
    await waitFor(() => expect(document.querySelector('.doc-block--locked')).toBeNull());
    expect(screen.queryByRole('status', { name: 'The agent is editing this block' })).toBeNull();
  });

  it('unlocks them when the request\'s turn ends without touching them', async () => {
    const onAskAgent = vi.fn(async () => true);
    await ask(onAskAgent, 'a_lock_turn');
    await waitFor(() => expect(lead()).toHaveClass('doc-block--locked'));
    act(() => onAskAgent.mock.calls[0][0].onTurnEnd());
    expect(lead()).not.toHaveClass('doc-block--locked');
  });

  it('unlocks them when the send fails', async () => {
    await ask(vi.fn(async () => { throw new Error('no chat'); }), 'a_lock_threw');
    await waitFor(() => expect(lead()).not.toHaveClass('doc-block--locked'));
  });

  it('unlocks them when the request was not sent', async () => {
    await ask(vi.fn(async () => false), 'a_lock_unsent');
    await waitFor(() => expect(lead()).not.toHaveClass('doc-block--locked'));
    expect(screen.queryByRole('status', { name: 'The agent is editing this block' })).toBeNull();
  });
});

describe('DocPane "Edit with agent"', () => {
  /** Picks the first `n` letters of `el`'s first words, as the person dragging over them. */
  function pick(el, n) {
    const range = document.createRange();
    range.setStart(el.firstChild, 0);
    range.setEnd(el.firstChild, n);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
    act(() => { document.dispatchEvent(new Event('selectionchange')); });
  }
  /** Waits until the pane has seen the pick: it reports it for the chat in the same frame as the bar. */
  const pickSeen = (onViewChange) => waitFor(() => expect(onViewChange.mock.calls.at(-1)[0].selection)
    .toEqual({ blockIds: ['b_lead'], quote: 'Acme' }));
  const openLeadMenu = async (user) => user.click(
    await screen.findByRole('button', { name: 'Options for Paragraph “Acme is the pick.”' }),
  );

  afterEach(() => {
    window.getSelection().removeAllRanges();
    act(() => setDocsEnabled(true));
  });

  // A server that does not send the capability keeps the entry, as it keeps
  // editing for a missing canEdit.
  it.each([
    ['says the agent may address it', { canEdit: true, canAddressWithAgent: true }],
    ['does not say', { canEdit: true }],
  ])('is offered when the server %s', async (_label, capabilities) => {
    api.fetchDoc.mockResolvedValue({ doc: doc(), capabilities });
    const user = userEvent.setup();
    const onViewChange = vi.fn();
    render(<DocPane projectRef="p1" artifactId="a1" onAskAgent={() => {}} onViewChange={onViewChange} />);
    await openLeadMenu(user);
    expect(await screen.findByRole('menuitem', { name: 'Edit with agent…' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    pick((await settled(screen.findByText('pick'))).parentElement, 4);
    await pickSeen(onViewChange);
    expect(await screen.findByRole('button', { name: /Edit with agent/ })).toBeInTheDocument();
  });

  it('is not offered on a doc the person cannot edit', async () => {
    // Another member's doc: the server lowers both capabilities.
    api.fetchDoc.mockResolvedValue({ doc: doc(), capabilities: { canEdit: false, canAddressWithAgent: false } });
    const onViewChange = vi.fn();
    render(<DocPane projectRef="p1" artifactId="a1" onAskAgent={() => {}} onViewChange={onViewChange} />);
    pick((await settled(screen.findByText('pick'))).parentElement, 4);
    await pickSeen(onViewChange);
    expect(screen.queryByRole('button', { name: /Edit with agent/ })).toBeNull();
  });

  it('is not offered on a doc the person can edit but not run the agent on', async () => {
    // Org mode without product.execute: editing by hand stays, the agent entry goes.
    api.fetchDoc.mockResolvedValue({ doc: doc(), capabilities: { canEdit: true, canAddressWithAgent: false } });
    const user = userEvent.setup();
    const onViewChange = vi.fn();
    render(<DocPane projectRef="p1" artifactId="a1" onAskAgent={() => {}} onViewChange={onViewChange} />);
    await openLeadMenu(user);
    expect(await screen.findByRole('menuitem', { name: 'Duplicate' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Edit with agent…' })).toBeNull();
    await user.keyboard('{Escape}');
    pick((await settled(screen.findByText('pick'))).parentElement, 4);
    await pickSeen(onViewChange);
    expect(await screen.findByRole('toolbar', { name: 'Format' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Edit with agent/ })).toBeNull();
  });

  it('is not in the block menu when the deployment gives the agent no doc tools', async () => {
    setDocsEnabled(false);
    const user = userEvent.setup();
    render(<DocPane projectRef="p1" artifactId="a1" onAskAgent={() => {}} />);
    await openLeadMenu(user);
    expect(await screen.findByRole('menuitem', { name: 'Duplicate' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Edit with agent…' })).toBeNull();
  });

  it('is not on the selection bar when the deployment gives the agent no doc tools', async () => {
    setDocsEnabled(false);
    const onViewChange = vi.fn();
    render(<DocPane projectRef="p1" artifactId="a1" onAskAgent={() => {}} onViewChange={onViewChange} />);
    pick((await settled(screen.findByText('pick'))).parentElement, 4);
    await pickSeen(onViewChange);
    // Formatting stays: only the agent's entry goes.
    expect(await screen.findByRole('toolbar', { name: 'Format' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Edit with agent/ })).toBeNull();
  });
});
