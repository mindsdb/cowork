// A regular artifact in the chat: its card opens it in the chat's right-hand
// column, which it shares with docs. What the pane itself does is covered in
// components/artifact.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const conv = vi.hoisted(() => ({ handlers: null }));
const panes = vi.hoisted(() => ({ guard: null, dirty: false }));
const listed = vi.hoisted(() => ({ bySlug: {} }));

vi.mock('../lib/artifactsStore', () => ({
  artifactDeletedNow: () => false,
  useArtifactLiveness: () => false,
  useArtifactCardById: () => null,
  useArtifactCardBySlug: (slug) => listed.bySlug[slug] || null,
  setArtifactsScope: vi.fn(),
  revalidate: vi.fn(() => Promise.resolve()),
  noteArtifactRenamed: vi.fn(),
  noteArtifactChanged: vi.fn(),
  onArtifactRenamed: () => () => {},
  onArtifactChanged: () => () => {},
  onArtifactDeleted: () => () => {},
}));

vi.mock('../../platform/host', () => ({
  host: {
    isElectron: false,
    isWeb: false,
    isMac: () => false,
    getPlatform: () => 'linux',
    getApiOrigin: () => 'http://localhost:1',
    openPath: vi.fn(),
    openExternal: vi.fn(),
    showItemInFolder: vi.fn(),
  },
  getAccessToken: vi.fn(async () => null),
  isElectron: false,
}));

vi.mock('../components/artifact', () => ({
  ArtifactViewer: (p) => (p.open ? <div role="dialog" data-testid="modal-viewer" /> : null),
}));

// Registers its unsaved-text guard as the real pane does: with `panes.dirty`
// the guard waits, as the "unsaved changes" prompt would, for `panes.guard()`.
vi.mock('../components/artifact/ArtifactPane', async () => {
  const { useEffect } = await import('react');
  return {
    ArtifactPane: (props) => {
      useEffect(() => {
        props.registerLeave?.((then) => {
          if (panes.dirty) { panes.guard = () => { props.onClose(); then?.(); }; return; }
          props.onClose();
          then?.();
        });
        return () => props.registerLeave?.(null);
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);
      const { copyState, noticeState, setCopy } = props.deckCopies;
      return (
        <section
          data-testid="artifact-pane"
          data-title={props.artifact.title}
          data-share={props.shareRequest ? 'yes' : 'no'}
          data-share-entry={props.shareEntry}
          data-published={props.artifact.publishedUrl || ''}
          data-view={JSON.stringify(props.viewRequest?.view ?? null)}
          data-copying={copyState?.deckId === props.artifact.id ? 'yes' : 'no'}
          data-copy-notice={noticeState?.deckId === props.artifact.id ? noticeState.text : ''}
        >
          <button type="button" onClick={() => props.onChange({ ...props.artifact, publishedUrl: 'https://pub/x' })}>Publish</button>
          <button type="button" onClick={props.onClose}>Close artifact</button>
          {props.onToggleExpand && <button type="button" onClick={props.onToggleExpand}>Expand artifact</button>}
          <button type="button" onClick={() => setCopy({ deckId: props.artifact.id, format: 'pptx', prompt: 'Copy the deck', before: 0, chatId: 'conv-a' })}>
            Export deck
          </button>
        </section>
      );
    },
  };
});

vi.mock('../components/doc/DocPane', () => ({
  default: ({ artifactId, onClose }) => (
    <div data-testid="doc-pane" data-artifact={artifactId}>
      <button type="button" onClick={onClose}>Close doc</button>
    </div>
  ),
}));

const RAIL_DOC_ID = 'f'.repeat(32);
const HTML_ID = '5b0c7f1e2d3a4b5c8d9e0f1a2b3c4d5e';
const HTML_CARD = {
  id: HTML_ID,
  slug: 'report',
  title: 'Report',
  type: 'html-app',
  ext: '.html',
  path: '/proj/.anton/artifacts/report/index.html',
  projectId: 'proj-1',
};

// The rail lists the project's artifacts; here it only has to open one of each kind.
vi.mock('../components/rail/WorkingFolderLive', () => ({
  WorkingFolderLive: ({ onOpenDoc, onShowArtifact }) => (
    <>
      <button type="button" onClick={() => onOpenDoc?.({ id: RAIL_DOC_ID, title: 'Rail doc', format: 'doc', projectId: 'proj-1' })}>
        Rail doc
      </button>
      <button type="button" onClick={() => onShowArtifact?.(HTML_CARD)}>Rail artifact</button>
    </>
  ),
}));

vi.mock('../components/doc/useConversationDocs', () => ({
  useConversationDocs: (_id, handlers) => { conv.handlers = handlers; },
}));

import ChatView from './ChatView';
import { host } from '../../platform/host';

const DOC_ID = '33e65fe7f08743aba742e888db31ae1a';

const step = (slug, data) => ({
  id: `artifact-${slug}`,
  label: data.title,
  badge: 'Artifact',
  icon: 'sparkle',
  status: 'completed',
  data: {
    file_path: `/proj/.anton/artifacts/${slug}/${data.primary}`,
    path: `/proj/.anton/artifacts/${slug}/${data.primary}`,
    slug,
    projectId: 'proj-1',
    projectName: 'general',
    ...data,
  },
});
const htmlStep = step('report', { title: 'Report', primary: 'index.html', ext: '.html', action: 'html-app', id: HTML_ID });
const otherStep = step('budget', { title: 'Budget', primary: 'index.html', ext: '.html', action: 'html-app', id: '6c1d8a2f3e4b5c6d9e0f1a2b3c4d5e6f' });
const docStep = step('vendor', { title: 'Vendor shortlist', primary: 'doc.cdoc.json', ext: '.json', action: 'document', kind: 'Doc', format: 'doc', id: DOC_ID });

const task = (steps = [htmlStep, otherStep, docStep], extra = {}) => ({
  id: 'conv-a',
  title: 'Reports',
  status: 'active',
  messages: [
    { role: 'user', content: 'Build the report' },
    { role: 'assistant', content: 'Done.', steps },
  ],
  ...extra,
});

const artifactPane = () => screen.queryByTestId('artifact-pane');
const docPane = () => screen.queryByTestId('doc-pane');
/** The chat card titled `title`: its title button's card. */
const card = (title) => screen.getByRole('button', { name: title }).closest('.chat-artifact-card');
const clickIn = (title, action) => fireEvent.click(within(card(title)).getByRole('button', { name: action }));
const click = (name) => fireEvent.click(screen.getByRole('button', { name }));
const EXPANDED = '0px minmax(0,1fr)';

function setWidth(px) {
  window.happyDOM.setViewport({ width: px });
  act(() => { window.dispatchEvent(new Event('resize')); });
}

beforeEach(() => {
  setWidth(1440); // wide enough for the panel to start open
  conv.handlers = null;
  panes.guard = null;
  panes.dirty = false;
  listed.bySlug = {};
});

describe('an artifact in the chat', () => {
  it('opens beside the chat from its card, not in the modal, and the card says so', () => {
    render(<ChatView task={task()} />);
    expect(artifactPane()).toBeNull();
    clickIn('Report', 'Preview');

    expect(artifactPane().dataset.title).toBe('Report');
    expect(screen.queryByTestId('modal-viewer')).toBeNull();
    expect(within(card('Report')).getByRole('button', { name: 'Showing' })).toBeDisabled();
    expect(within(card('Report')).getByText('html-app · open beside the chat')).toBeInTheDocument();
    // The other card is unchanged.
    expect(within(card('Budget')).getByRole('button', { name: 'Preview' })).toBeEnabled();
    expect(within(card('Budget')).queryByText(/open beside the chat/)).toBeNull();
  });

  it('opens beside the chat from a user message\'s artifact pill', () => {
    listed.bySlug = { report: HTML_CARD };
    render(<ChatView task={task([], { messages: [
      { id: 'u1', role: 'user', content: 'Make it blue\n\n(About the artifact `report`.)' },
      { id: 'a1', role: 'assistant', content: 'Done.' },
    ] })} />);
    click('Open Report');
    expect(artifactPane().dataset.title).toBe('Report');
    expect(screen.queryByTestId('modal-viewer')).toBeNull();
  });

  it('opens beside the chat from a quick edit group card', () => {
    listed.bySlug = { report: HTML_CARD };
    render(<ChatView task={task([], { messages: [{
      id: 'g1',
      role: 'assistant',
      harness: 'cowork-quick-edit',
      content: 'Changes made directly in the viewer.',
      quickEditGroup: {
        type: 'response.quick_edit_group',
        kind: 'quick_edit_group',
        artifactSlug: 'report',
        artifactTitle: 'Report',
        edits: [{ editId: 'e1', request: 'blue title', summary: 'Made the title blue.' }],
      },
    }] })} />);
    const group = screen.getByRole('region', { name: 'Edited in the viewer' });
    fireEvent.click(within(group).getByRole('button', { name: 'Open Report' }));
    expect(artifactPane().dataset.title).toBe('Report');
    expect(screen.queryByTestId('modal-viewer')).toBeNull();
  });

  it('opens with the Share panel from the card\'s Share, as opened from the chat card', () => {
    render(<ChatView task={task()} />);
    clickIn('Report', 'More actions');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Share' }));
    expect(artifactPane().dataset).toMatchObject({ title: 'Report', share: 'yes', shareEntry: 'chat_card' });
  });

  it('keeps what the pane published when its card\'s Share is clicked', () => {
    render(<ChatView task={task()} />);
    clickIn('Report', 'Preview');
    expect(artifactPane().dataset.share).toBe('no');
    click('Publish');
    clickIn('Report', 'More actions');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Share' }));
    expect(artifactPane().dataset).toMatchObject({ published: 'https://pub/x', share: 'yes' });
  });

  it('shows a card with a legacy id as open while the column shows the listed card', () => {
    const legacy = { ...htmlStep, data: { ...htmlStep.data, id: '01234567', stableId: HTML_ID } };
    render(<ChatView task={task([legacy])} />);
    click('Rail artifact');
    expect(artifactPane().dataset.title).toBe('Report');
    expect(within(card('Report')).getByRole('button', { name: 'Showing' })).toBeDisabled();
  });

  it('opens in the modal in a model comparison\'s pane, which has no column', () => {
    const { container } = render(<ChatView pane task={task()} />);
    clickIn('Report', 'Preview');
    expect(screen.getByTestId('modal-viewer')).toBeInTheDocument();
    expect(artifactPane()).toBeNull();
    expect(container.firstChild.style.gridTemplateColumns).toBe('');
  });
});

describe('the column shared by docs and artifacts', () => {
  it('shows the doc in the artifact\'s place, and the artifact in the doc\'s', () => {
    render(<ChatView task={task()} />);
    clickIn('Report', 'Preview');
    clickIn('Vendor shortlist', 'Open');
    expect(docPane().dataset.artifact).toBe(DOC_ID);
    expect(artifactPane()).toBeNull();

    clickIn('Report', 'Preview');
    expect(artifactPane().dataset.title).toBe('Report');
    expect(docPane()).toBeNull();

    // The docked rail is hidden behind the column; its handler goes the same way.
    fireEvent.click(screen.getByRole('button', { name: 'Rail doc', hidden: true }));
    expect(docPane().dataset.artifact).toBe(RAIL_DOC_ID);
    expect(artifactPane()).toBeNull();
  });

  it('keeps an artifact with unsaved text until the person lets it go', () => {
    const { container } = render(<ChatView task={task()} />);
    clickIn('Report', 'Preview');
    const columns = container.firstChild.style.gridTemplateColumns;
    panes.dirty = true;

    clickIn('Vendor shortlist', 'Open');
    expect(artifactPane().dataset.title).toBe('Report');
    expect(docPane()).toBeNull();
    expect(container.firstChild.style.gridTemplateColumns).toBe(columns);
    act(() => panes.guard());
    expect(docPane().dataset.artifact).toBe(DOC_ID);
    expect(artifactPane()).toBeNull();

    // The doc has no guard, so the artifact takes its place at once.
    clickIn('Report', 'Preview');
    clickIn('Budget', 'Preview');
    expect(artifactPane().dataset.title).toBe('Report');
    expect(container.firstChild.style.gridTemplateColumns).toBe(columns);
    act(() => panes.guard());
    expect(artifactPane().dataset.title).toBe('Budget');
  });

  it('stays expanded when another item takes its place, and collapses when it closes', () => {
    const { container } = render(<ChatView task={task()} />);
    clickIn('Report', 'Preview');
    expect(container.firstChild.style.gridTemplateColumns).not.toBe(EXPANDED);
    click('Expand artifact');
    expect(container.firstChild.style.gridTemplateColumns).toBe(EXPANDED);

    clickIn('Vendor shortlist', 'Open');
    expect(docPane()).not.toBeNull();
    expect(container.firstChild.style.gridTemplateColumns).toBe(EXPANDED);

    click('Close doc');
    expect(container.firstChild.style.gridTemplateColumns).toBe('');
    clickIn('Report', 'Preview');
    expect(container.firstChild.style.gridTemplateColumns).not.toBe(EXPANDED);
  });

  it('leaves a doc the agent creates closed while an artifact is shown, and after it closes', () => {
    render(<ChatView task={task()} />);
    clickIn('Report', 'Preview');
    const created = { type: 'doc.created', artifactId: DOC_ID, title: 'Live doc', card: { projectId: 'proj-1' } };
    act(() => conv.handlers.onCreated(created));
    expect(docPane()).toBeNull();
    expect(artifactPane().dataset.title).toBe('Report');

    click('Close artifact');
    expect(artifactPane()).toBeNull();
    act(() => conv.handlers.onCreated({ ...created, replayed: true }));
    expect(docPane()).toBeNull();
  });
});

describe('a doc created and an artifact clicked at once', () => {
  it('leaves only the artifact, and no doc comes up after it closes', () => {
    render(<ChatView task={task()} />);
    act(() => {
      conv.handlers.onCreated({ type: 'doc.created', artifactId: DOC_ID, title: 'Live doc', card: { projectId: 'proj-1' } });
      clickIn('Report', 'Preview');
    });
    expect(artifactPane().dataset.title).toBe('Report');
    expect(docPane()).toBeNull();

    click('Close artifact');
    expect(artifactPane()).toBeNull();
    expect(docPane()).toBeNull();
  });
});

describe('an item the app brings the chat up for', () => {
  it('opens a doc in the doc column, once', () => {
    const onItemDocked = vi.fn();
    render(<ChatView task={task()} dockItem={{ artifact: { id: DOC_ID, title: 'Vendor shortlist', format: 'doc', projectId: 'proj-1' }, tabId: 't_2' }} onItemDocked={onItemDocked} />);
    expect(docPane().dataset.artifact).toBe(DOC_ID);
    expect(artifactPane()).toBeNull();
    expect(onItemDocked).toHaveBeenCalledTimes(1);
  });

  it('opens an artifact in the artifact column where its preview was, once', () => {
    const onItemDocked = vi.fn();
    const { rerender } = render(<ChatView task={task([otherStep], { id: 'conv-b' })} onItemDocked={onItemDocked} />);
    // Shown in the chat being left, whose guard has no say in this one.
    clickIn('Budget', 'Preview');
    panes.dirty = true;
    rerender(<ChatView task={task()} dockItem={{ artifact: HTML_CARD, view: { scroll: 4 } }} onItemDocked={onItemDocked} />);
    expect(artifactPane().dataset).toMatchObject({ title: 'Report', view: '{"scroll":4}' });
    expect(docPane()).toBeNull();
    expect(onItemDocked).toHaveBeenCalledTimes(1);
  });
});

// Only the web's rail floats on a narrow window; the desktop app docks it.
describe('the floating rail', () => {
  beforeEach(() => { host.isWeb = true; });
  afterEach(() => { host.isWeb = false; setWidth(1440); });

  it('closes once it has put an artifact or a doc in the column', () => {
    setWidth(375);
    const { container } = render(<ChatView task={task()} />);
    const backdrop = container.querySelector('.fixed.inset-0.z-50');
    const openRail = () => click('Expand panel');

    openRail();
    expect(backdrop.style.opacity).toBe('1');
    click('Rail artifact');
    expect(artifactPane().dataset.title).toBe('Report');
    expect(backdrop.style.opacity).toBe('0');

    openRail();
    expect(backdrop.style.opacity).toBe('1');
    click('Rail doc');
    expect(docPane().dataset.artifact).toBe(RAIL_DOC_ID);
    expect(backdrop.style.opacity).toBe('0');
  });
});

describe('a step row in the floating rail', () => {
  beforeEach(() => { host.isWeb = true; });
  afterEach(() => { host.isWeb = false; setWidth(1440); });

  it('opens its artifact in the column and closes the rail over it', () => {
    setWidth(375);
    const { container } = render(<ChatView task={task()} />);
    const backdrop = container.querySelector('.fixed.inset-0.z-50');
    click('Expand panel');
    expect(backdrop.style.opacity).toBe('1');
    fireEvent.click(within(container.querySelector('.chat-rail-aside')).getAllByTitle('Report')[0]);
    expect(artifactPane().dataset.title).toBe('Report');
    expect(backdrop.style.opacity).toBe('0');
  });
});

describe('a deck\'s copy beside the chat', () => {
  const withTurn = (reply) => {
    const t = task();
    t.messages.push({ role: 'user', content: 'Copy the deck' }, reply);
    return t;
  };

  it('is still running when the column closes and the deck opens again', () => {
    const { rerender } = render(<ChatView task={task()} />);
    clickIn('Report', 'Preview');
    click('Export deck');
    expect(artifactPane().dataset.copying).toBe('yes');
    const running = withTurn({ role: '_streaming', content: '', steps: [] });
    rerender(<ChatView task={running} />);

    click('Close artifact');
    expect(artifactPane()).toBeNull();
    clickIn('Report', 'Preview');
    expect(artifactPane().dataset.copying).toBe('yes');
  });

  it('is offered on the next open when its turn ended behind the closed column', () => {
    const { rerender } = render(<ChatView task={task()} />);
    clickIn('Report', 'Preview');
    click('Export deck');
    click('Close artifact');
    rerender(<ChatView task={withTurn({ role: '_streaming', content: '', steps: [] })} />);
    const pptx = step('report-pptx', { title: 'Report deck', primary: 'report.pptx', ext: '.pptx', action: 'document', id: 'a'.repeat(32) });
    rerender(<ChatView task={withTurn({ role: 'assistant', content: 'Here it is.', steps: [pptx] })} />);

    clickIn('Report', 'Preview');
    expect(artifactPane().dataset.copying).toBe('no');
    expect(artifactPane().dataset.copyNotice).toMatch(/PowerPoint ready/);
  });
});

describe('the divider beside the artifact', () => {
  it('resizes the artifact while dragged, and lets go when the pointer is lost', () => {
    const { container } = render(<ChatView task={task()} />);
    clickIn('Report', 'Preview');
    const area = container.querySelector('[style*="grid-template-columns"]');
    vi.spyOn(area, 'getBoundingClientRect').mockReturnValue({ left: 200, right: 1200, width: 1000, top: 0, bottom: 800, height: 800 });
    const divider = screen.getByRole('separator', { name: 'Resize the artifact' });
    divider.setPointerCapture ??= () => {};

    fireEvent.pointerDown(divider, { pointerId: 1, clientX: 600 });
    fireEvent.pointerMove(divider, { pointerId: 1, clientX: 700 });
    expect(area.style.gridTemplateColumns).toContain(' 50%)');
    expect(divider.dataset.active).toBe('true');

    fireEvent.lostPointerCapture(divider, { pointerId: 1 });
    expect(divider.dataset.active).toBeUndefined();
    fireEvent.pointerMove(divider, { pointerId: 1, clientX: 1000 });
    expect(area.style.gridTemplateColumns).toContain(' 50%)');
  });

  it('moves with the keyboard, and says where it is', async () => {
    const user = userEvent.setup();
    const { container } = render(<ChatView task={task()} />);
    clickIn('Report', 'Preview');
    const area = container.querySelector('[style*="grid-template-columns"]');
    const divider = screen.getByRole('separator', { name: 'Resize the artifact' });
    expect(divider).toHaveAttribute('aria-orientation', 'vertical');
    expect(divider).toHaveAttribute('aria-valuemin', '32');
    expect(divider).toHaveAttribute('aria-valuemax', '78');
    expect(divider).toHaveAttribute('aria-valuenow', '58');

    divider.focus();
    expect(divider).toHaveFocus();
    await user.keyboard('{ArrowLeft}{ArrowLeft}');
    expect(divider).toHaveAttribute('aria-valuenow', '62');
    expect(area.style.gridTemplateColumns).toContain(' 62%)');
    await user.keyboard('{ArrowRight}');
    expect(divider).toHaveAttribute('aria-valuenow', '60');
    await user.keyboard('{End}');
    expect(area.style.gridTemplateColumns).toContain(' 78%)');
    await user.keyboard('{Home}');
    expect(divider).toHaveAttribute('aria-valuenow', '32');
  });

  it('gives the chat its column transition back when the artifact closes mid-drag', () => {
    const { container } = render(<ChatView task={task()} />);
    clickIn('Report', 'Preview');
    const area = container.querySelector('[style*="grid-template-columns"]');
    const divider = screen.getByRole('separator', { name: 'Resize the artifact' });
    divider.setPointerCapture ??= () => {};
    fireEvent.pointerDown(divider, { pointerId: 1, clientX: 600 });
    expect(area.className).not.toContain('transition-[grid-template-columns]');
    click('Close artifact');
    expect(area.className).toContain('transition-[grid-template-columns]');
  });
});
