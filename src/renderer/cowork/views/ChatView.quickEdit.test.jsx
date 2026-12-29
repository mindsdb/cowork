// Quick edits in the chat transcript (ENG-4227): a message sent from the
// artifact viewer's bar shows the user's words with the artifact as a pill,
// and the server's quick-edit group message shows as one card.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

// Reporting is offered only in the mobile app.
vi.mock('../../lib/mobileShell', async (importOriginal) => ({ ...(await importOriginal()), isMobileShell: true }));
vi.mock('../../platform/host', () => ({
  host: {
    isElectron: false,
    isWeb: true,
    isMac: () => false,
    getPlatform: () => 'linux',
    isLocalApiOrigin: () => false,
    getApiOrigin: () => 'http://localhost:1',
    openPath: vi.fn(),
    openExternal: vi.fn(),
  },
  getAccessToken: vi.fn(async () => null),
  isElectron: false,
}));
const CARD = vi.hoisted(() => ({
  id: 'a1', slug: 'mindshub-explainer-a8c2272e', title: 'MindsHub explainer', type: 'html-app', ext: '.html',
  path: '/artifacts/mindshub-explainer/index.html',
}));
vi.mock('../lib/artifactsStore', async (importOriginal) => ({
  ...(await importOriginal()),
  useArtifactCardBySlug: (slug) => (slug === CARD.slug ? CARD : null),
}));
// The viewer the pill opens is covered elsewhere; here it only shows which artifact.
vi.mock('../components/artifact/ArtifactViewer', () => ({
  ArtifactViewer: ({ open, artifact }) => (open ? <div role="dialog" aria-label={`Viewer for ${artifact?.title}`} /> : null),
}));
vi.mock('../components/artifact/ArtifactPane', () => ({
  ArtifactPane: ({ artifact }) => <div role="dialog" aria-label={`Viewer for ${artifact?.title}`} />,
}));

import { setOrgMode } from '../../lib/orgMode';
import * as api from '../api';
import ChatView from './ChatView';
import { deckCopyPrompt } from '../lib/deckExport';

const PROMPT = 'hi\n\n(About the artifact `mindshub-explainer-a8c2272e`.)';
const taskWith = (messages) => ({ id: 'conv-qe', title: 'Chat', status: 'idle', messages });

describe('ChatView quick edits', () => {
  afterEach(() => {
    setOrgMode(false);
    vi.restoreAllMocks();
  });

  it("shows the bar's message without its suffix, with the artifact as a pill that opens it", async () => {
    const user = userEvent.setup();
    render(<ChatView task={taskWith([
      { id: 'u1', role: 'user', content: PROMPT },
      { id: 'a1', role: 'assistant', content: 'Hello.' },
    ])} />);

    expect(screen.getByText('hi')).toBeInTheDocument();
    expect(screen.queryByText(/About the artifact/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Open MindsHub explainer' }));
    expect(screen.getByRole('dialog', { name: 'Viewer for MindsHub explainer' })).toBeInTheDocument();
  });

  // ENG-4684: an inline artifact's Submit sends the bar's prompt plus the
  // page's state as JSON; the turn keeps the pill and folds the JSON away.
  it("shows an inline Submit's words and pill, with its JSON folded", async () => {
    const user = userEvent.setup();
    const submit = `${PROMPT}\n\n\`\`\`json\n{\n  "budget": 1200\n}\n\`\`\``;
    render(<ChatView task={taskWith([{ id: 'u1', role: 'user', content: submit }])} />);

    expect(screen.getByText('hi')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open MindsHub explainer' })).toBeInTheDocument();
    expect(screen.queryByText(/About the artifact/)).toBeNull();
    expect(screen.queryByText(/"budget"/)).toBeNull();
    await user.click(screen.getByRole('button', { name: /Submitted data/ }));
    expect(await screen.findByText(/"budget": 1200/)).toBeInTheDocument();
  });

  // ENG-5738: a widget is a control in the conversation, so its Submit's turn
  // shows only the words. The agent's prompt is unchanged.
  it("shows a widget Submit's words alone: no pill and no submitted data", () => {
    const widgetStep = {
      id: 'artifact-style-options', badge: 'Artifact', status: 'completed',
      data: { slug: 'style-options-72b933c5', title: 'Style options', display: 'widget', file_path: '/p/style-options-72b933c5/notes.csv', ext: '.csv' },
    };
    const submit = 'Use Swiss\n\n(About the artifact `style-options-72b933c5`.)\n\n```json\n{\n  "chosen": "swiss"\n}\n```';
    render(<ChatView task={taskWith([
      { id: 'a0', role: 'assistant', content: 'Pick a style.', steps: [widgetStep] },
      { id: 'u1', role: 'user', content: submit },
    ])} />);

    const turn = screen.getByText('Use Swiss').closest('.user-turn');
    expect(turn).not.toBeNull();
    expect(within(turn).queryByText(/About the artifact/)).toBeNull();
    expect(within(turn).queryByText(/style-options-72b933c5/)).toBeNull();
    expect(turn.querySelector('.user-turn-artifact-ref')).toBeNull();
    expect(within(turn).queryByRole('button', { name: /Submitted data/ })).toBeNull();
    expect(screen.queryByTestId('user-turn-artifact-state')).toBeNull();
  });

  // Export's PowerPoint and Google Slides requests are written for the agent:
  // the turn shows a short line with the deck as the same pill.
  it.each([
    ['pptx', 'Make an editable PowerPoint copy of this deck.'],
    ['google-slides', 'Make a Google Slides copy of this deck.'],
  ])('shows an Export %s request as a short line with the deck as a pill', async (format, line) => {
    const user = userEvent.setup();
    render(<ChatView task={taskWith([{ id: 'u1', role: 'user', content: deckCopyPrompt(CARD, format) }])} />);

    expect(screen.getByText(line)).toBeInTheDocument();
    expect(screen.queryByText(/font size per character/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Open MindsHub explainer' }));
    expect(screen.getByRole('dialog', { name: 'Viewer for MindsHub explainer' })).toBeInTheDocument();
  });

  it("offers no Edit on Export's request, which Export asks again, but keeps it on the bar's messages", () => {
    const label = 'Edit and resend this message';
    const { unmount } = render(<ChatView task={taskWith([{ id: 'u1', role: 'user', content: deckCopyPrompt(CARD, 'pptx') }])} />);
    expect(screen.getByText('Make an editable PowerPoint copy of this deck.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: label })).toBeNull();
    unmount();
    render(<ChatView task={taskWith([{ id: 'u1', role: 'user', content: PROMPT }])} />);
    expect(screen.getByRole('button', { name: label })).toBeInTheDocument();
  });

  it('names an unknown artifact by its slug, without opening anything', () => {
    render(<ChatView task={taskWith([{ id: 'u1', role: 'user', content: 'hi\n\n(About the artifact `gone-1`.)' }])} />);
    expect(screen.getByText('gone-1')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Open gone-1/ })).toBeNull();
  });

  it('renders a quick-edit group as one card, without a turn toolbar or agent label', () => {
    render(<ChatView task={taskWith([
      { id: 'u0', role: 'user', content: 'make a deck' },
      { id: 'a0', role: 'assistant', content: 'Made it.' },
      {
        id: 'g1',
        role: 'assistant',
        harness: 'cowork-quick-edit',
        // Model-facing text, never shown.
        content: 'Changes made directly in the viewer of artifact.',
        quickEditGroup: {
          type: 'response.quick_edit_group',
          kind: 'quick_edit_group',
          artifactSlug: CARD.slug,
          artifactTitle: CARD.title,
          edits: [
            { editId: 'e1', request: 'blue title', summary: 'Made the title blue.', at: '2026-11-12T10:00:00Z' },
            { editId: 'e2', request: 'bigger', summary: 'Made it bigger.', at: '2026-11-12T10:02:00Z', undone: true },
          ],
        },
      },
    ])} />);

    const card = screen.getByRole('region', { name: 'Edited in the viewer' });
    expect(within(card).getByText('2 changes')).toBeInTheDocument();
    expect(within(card).getByText('Made the title blue.')).toBeInTheDocument();
    expect(within(card).getByText('Undone')).toBeInTheDocument();
    expect(screen.queryByText(/Changes made directly/)).toBeNull();
    expect(screen.queryByText(/cowork-quick-edit/i)).toBeNull();
  });

  it('updates the card when the group message gains an edit', () => {
    const group = (edits) => ({
      id: 'g1', role: 'assistant', harness: 'cowork-quick-edit', content: '',
      quickEditGroup: { type: 'response.quick_edit_group', kind: 'quick_edit_group', artifactSlug: CARD.slug, artifactTitle: CARD.title, edits },
    });
    const one = [{ editId: 'e1', request: 'blue', summary: 'Blue.' }];
    const view = render(<ChatView task={taskWith([group(one)])} />);
    expect(screen.getByText('1 change')).toBeInTheDocument();

    view.rerender(<ChatView task={taskWith([group([...one, { editId: 'e2', request: 'big', summary: 'Bigger.' }])])} />);
    expect(screen.getByText('2 changes')).toBeInTheDocument();
    expect(screen.getByText('Bigger.')).toBeInTheDocument();
  });

  it('folds an older request and note pair into a one-edit card', () => {
    render(<ChatView task={taskWith([
      { id: 'u1', role: 'user', content: 'make the title blue' },
      {
        id: 'n1',
        role: 'assistant',
        harness: 'cowork-quick-edit',
        content: 'I edited this artifact directly from its viewer (quick edit): Made the title blue.\nFiles changed: index.html.\nSaved as draft revision 2; not published.',
      },
    ])} />);

    const card = screen.getByRole('region', { name: 'Edited in the viewer' });
    expect(within(card).getByText('make the title blue')).toBeInTheDocument();
    expect(within(card).getByText('Made the title blue.')).toBeInTheDocument();
    expect(screen.getAllByText('make the title blue')).toHaveLength(1);
    expect(screen.queryByText(/I edited this artifact directly/)).toBeNull();
  });

  it('draws three adjacent older pairs as one card', () => {
    const pair = (n, ask, done, at) => [
      { id: `u${n}`, role: 'user', content: ask },
      { id: `n${n}`, role: 'assistant', harness: 'cowork-quick-edit', created_at: at, content: `I edited this artifact directly from its viewer (quick edit): ${done}\nSaved as draft revision ${n}; not published.` },
    ];
    render(<ChatView task={taskWith([
      ...pair(1, 'blue title', 'Made the title blue.', '2026-11-12T12:08:00'),
      ...pair(2, 'bigger', 'Made it bigger.', '2026-11-12T12:12:00'),
      ...pair(3, 'bold', 'Made it bold.', '2026-11-12T12:13:00'),
    ])} />);

    const cards = screen.getAllByRole('region', { name: 'Edited in the viewer' });
    expect(cards).toHaveLength(1);
    expect(within(cards[0]).getByText('3 changes')).toBeInTheDocument();
    expect(within(cards[0]).getAllByRole('listitem')).toHaveLength(3);
  });

  it('draws an older pair and the next server group as one card with the pill', () => {
    render(<ChatView task={taskWith([
      { id: 'u1', role: 'user', content: 'blue title' },
      { id: 'n1', role: 'assistant', harness: 'cowork-quick-edit', content: 'I edited this artifact directly from its viewer (quick edit): Made the title blue.' },
      {
        id: 'g1', role: 'assistant', harness: 'cowork-quick-edit', content: 'model-facing',
        quickEditGroup: {
          type: 'response.quick_edit_group', kind: 'quick_edit_group', artifactSlug: CARD.slug, artifactTitle: CARD.title,
          edits: [{ editId: 'e2', request: 'bigger', summary: 'Made it bigger.' }],
        },
      },
    ])} />);

    const cards = screen.getAllByRole('region', { name: 'Edited in the viewer' });
    expect(cards).toHaveLength(1);
    expect(within(cards[0]).getByText('2 changes')).toBeInTheDocument();
    expect(within(cards[0]).getByRole('button', { name: 'Open MindsHub explainer' })).toBeInTheDocument();
  });

  it('reports each saved assistant reply once from a merged quick-edit card', async () => {
    setOrgMode(true);
    const report = vi.spyOn(api, 'reportContent').mockResolvedValue({ id: 'receipt', status: 'received' });
    const user = userEvent.setup();
    render(<ChatView task={taskWith([
      { id: 'legacy-note', role: 'assistant', content: 'I edited this artifact directly from its viewer (quick edit): Legacy change.' },
      {
        id: 'group-reply', role: 'assistant', content: 'model-facing',
        quickEditGroup: {
          type: 'response.quick_edit_group', kind: 'quick_edit_group', artifactSlug: CARD.slug,
          edits: [{ editId: 'one', summary: 'First change.' }, { editId: 'two', summary: 'Second change.' }],
        },
      },
    ])} />);

    const card = screen.getByRole('region', { name: 'Edited in the viewer' });
    expect(within(card).getAllByRole('button', { name: 'Report content' })).toHaveLength(2);
    for (const [summary, messageId] of [['Legacy change.', 'legacy-note'], ['Second change.', 'group-reply']]) {
      const row = screen.getByText(summary).closest('li');
      await user.click(within(row).getByRole('button', { name: 'Report content' }));
      await user.click(await screen.findByRole('button', { name: 'Send report' }));
      expect(report).toHaveBeenLastCalledWith('conv-qe', messageId);
      expect(await within(row).findByText('Report received.')).toBeInTheDocument();
    }
  });

  it('puts the pill inside the request bubble, under the text', () => {
    render(<ChatView task={taskWith([{ id: 'u1', role: 'user', content: PROMPT }])} />);
    const bubble = screen.getByText('hi').closest('.user-turn-bubble');
    expect(within(bubble).getByRole('button', { name: 'Open MindsHub explainer' })).toBeInTheDocument();
  });
});

