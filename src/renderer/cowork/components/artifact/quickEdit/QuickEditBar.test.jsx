// The bar's motion (ENG-4227): a message gets its entrance once, never again
// as its reply streams or changes stage.
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QuickEditBar } from './QuickEditBar';

const controller = (messages) => ({
  messages, running: true, direct: true, send: vi.fn(), askAgent: vi.fn(), undo: vi.fn(), undoableId: null,
});
const reply = (stage) => ({ id: 'r1', role: 'assistant', state: 'running', stage, route: 'edit' });
const user = { id: 'u1', role: 'user', text: 'Make the title blue' };

describe('QuickEditBar motion', () => {
  it('gives a message the entry class once, not on later updates', () => {
    const view = render(<QuickEditBar controller={controller([user, reply('reading')])} />);
    const replyNode = screen.getByText('Reading the artifact…').closest('.artifact-quick-edit-row');
    expect(replyNode).toHaveClass('is-entering');
    expect(screen.getByText('Make the title blue')).toHaveClass('is-entering');

    fireEvent.animationEnd(replyNode);
    view.rerender(<QuickEditBar controller={controller([user, reply('writing')])} />);

    const updated = screen.getByText('Writing the change…').closest('.artifact-quick-edit-row');
    expect(updated).toBe(replyNode);
    expect(updated).not.toHaveClass('is-entering');
    // The user message has not finished its own entrance yet, and keeps it.
    expect(screen.getByText('Make the title blue')).toHaveClass('is-entering');
  });

  it("ignores a child's animation ending inside a reply", () => {
    render(<QuickEditBar controller={controller([user, reply('reading')])} />);
    const replyNode = screen.getByText('Reading the artifact…').closest('.artifact-quick-edit-row');
    fireEvent.animationEnd(replyNode.querySelector('[role="status"]'));
    expect(replyNode).toHaveClass('is-entering');
  });

  it('sizes the thread to its content through an inline height', () => {
    render(<QuickEditBar controller={controller([user])} />);
    const thread = document.querySelector('.artifact-quick-edit-thread');
    expect(thread.style.height).toMatch(/px$/);
  });
});

describe('QuickEditBar focus', () => {
  it('puts the caret in the input after the open animation, under StrictMode too', async () => {
    const { StrictMode } = await import('react');
    const { waitFor } = await import('@testing-library/react');
    const used = { current: 0 };
    render(
      <StrictMode>
        <QuickEditBar controller={{ ...controller([]), running: false }} focusRequest={1} focusUsed={used} />
      </StrictMode>,
    );
    const input = screen.getByRole('textbox', { name: 'Ask for a change' });
    expect(document.activeElement).not.toBe(input);
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(used.current).toBe(1);
  });
});

describe('QuickEditBar reply actions', () => {
  const done = (state, extra = {}) => ({ id: 'r1', role: 'assistant', state, summary: 'Made the title blue and the subtitle a little larger.', ...extra });
  const ctl = (messages, extra = {}) => ({ ...controller(messages), running: false, ...extra });

  it('puts Undo beside the bubble, on its row, not inside it', () => {
    render(<QuickEditBar controller={ctl([user, done('applied', { undoable: true })], { undoableId: 'r1' })} />);
    const undo = screen.getByRole('button', { name: 'Undo' });
    const bubble = screen.getByText(/Made the title blue/).closest('.artifact-quick-edit-msg');
    expect(bubble).not.toContainElement(undo);
    const row = bubble.parentElement;
    expect(row).toHaveClass('artifact-quick-edit-row');
    expect(row.lastElementChild).toHaveClass('artifact-quick-edit-side');
    expect(row.lastElementChild).toContainElement(undo);
  });

  it('keeps the Undoing and Undone states beside the bubble', () => {
    const view = render(<QuickEditBar controller={ctl([user, done('applied', { undoing: true })], { undoableId: 'r1' })} />);
    expect(screen.getByRole('button', { name: 'Undoing…' }).closest('.artifact-quick-edit-side')).not.toBeNull();
    view.rerender(<QuickEditBar controller={ctl([user, done('applied', { undone: true })], { undoableId: null })} />);
    expect(screen.getByRole('status').closest('.artifact-quick-edit-side')).toHaveTextContent('Undone.');
  });

  it('places "Ask the agent instead" the same way, and nothing beside other replies', () => {
    const view = render(<QuickEditBar controller={ctl([user, done('failed')])} />);
    expect(screen.getByRole('button', { name: 'Ask the agent instead' }).closest('.artifact-quick-edit-side')).not.toBeNull();
    view.rerender(<QuickEditBar controller={ctl([user, done('noop')])} />);
    expect(document.querySelector('.artifact-quick-edit-side')).toBeNull();
  });

  // A question answered in the bar (ENG-4455): the answer, set as markdown,
  // with no Undo and the agent one click away.
  it('shows an answer as markdown, with "Ask the agent instead" and no Undo', () => {
    render(<QuickEditBar controller={ctl([user, done('replied', { summary: 'It has **three** slides.' })])} />);
    const strong = screen.getByText('three');
    expect(strong.tagName).toBe('STRONG');
    expect(strong.closest('.artifact-quick-edit-msg')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Ask the agent instead' }).closest('.artifact-quick-edit-side')).not.toBeNull();
  });

  it('says it is answering while a reply runs', () => {
    render(<QuickEditBar controller={controller([user, { ...reply(null), route: 'reply' }])} />);
    expect(screen.getByRole('status')).toHaveTextContent('Answering…');
  });
});


// The thread floats over the artifact (ENG-4455): open when the pointer comes
// back over the bar, on a click into it or the focus arriving there, or when
// a reply settles; folded away, leaving the input, once the pointer goes back
// to the artifact.
describe('QuickEditBar thread over the artifact', () => {
  const thread = () => document.querySelector('.artifact-quick-edit-thread');
  const bar = () => screen.getByRole('region');

  const settled = { ...reply(null), state: 'applied', summary: 'Done' };
  const idle = (messages) => ({ ...controller(messages), running: false });

  it('folds away when the pointer leaves for the artifact, and opens when it comes back over the bar', () => {
    render(<QuickEditBar controller={idle([user, settled])} />);
    expect(thread()).toHaveAttribute('data-open');

    fireEvent.pointerLeave(bar(), { pointerType: 'mouse' });
    expect(thread()).not.toHaveAttribute('data-open');

    fireEvent.pointerEnter(bar(), { pointerType: 'mouse' });
    expect(thread()).toHaveAttribute('data-open');
  });

  it('opens on a click into the input that kept the focus', () => {
    render(<QuickEditBar controller={controller([user, reply('reading')])} />);
    fireEvent.pointerLeave(bar(), { pointerType: 'mouse' });

    fireEvent.pointerDown(screen.getByRole('textbox'));
    expect(thread()).toHaveAttribute('data-open');
  });

  it('opens when the input takes the focus', () => {
    render(<QuickEditBar controller={controller([user, reply('reading')])} />);
    fireEvent.pointerLeave(bar(), { pointerType: 'mouse' });

    fireEvent.focus(screen.getByRole('textbox'));
    expect(thread()).toHaveAttribute('data-open');
  });

  it('opens again when a new message starts and when its reply settles', () => {
    const view = render(<QuickEditBar controller={idle([user, settled])} />);
    fireEvent.pointerLeave(bar(), { pointerType: 'mouse' });
    expect(thread()).not.toHaveAttribute('data-open');

    const next = { id: 'u2', role: 'user', text: 'Bigger' };
    view.rerender(<QuickEditBar controller={idle([user, settled, next, { ...reply('reading'), id: 'r2' }])} />);
    expect(thread()).toHaveAttribute('data-open');
  });

  it('opens again when an answer arrives', () => {
    const view = render(<QuickEditBar controller={controller([user, { ...reply(null), route: 'reply' }])} />);
    fireEvent.pointerLeave(bar(), { pointerType: 'mouse' });

    view.rerender(<QuickEditBar controller={controller([user, { ...reply(null), state: 'replied', summary: 'Hi there.' }])} />);
    expect(thread()).toHaveAttribute('data-open');
  });

  // For anyone who doesn't think to move the pointer away (ENG-4594).
  it('folds at once from its Hide button, with the pointer still over the bar', () => {
    render(<QuickEditBar controller={idle([user, settled])} />);
    const hide = screen.getByRole('button', { name: 'Hide messages' });
    // The press reaches the bar first, as a real click does.
    fireEvent.pointerDown(hide);
    fireEvent.focus(hide);
    fireEvent.click(hide);
    expect(thread()).not.toHaveAttribute('data-open');
    expect(document.activeElement).not.toBe(hide);

    // Clicking into the input brings it back.
    fireEvent.pointerDown(screen.getByRole('textbox'));
    expect(thread()).toHaveAttribute('data-open');
  });

  it('folds from Hide even while a change is on its way, and opens again when it settles', () => {
    const view = render(<QuickEditBar controller={{ ...controller([user, reply('writing')]), running: true }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Hide messages' }));
    expect(thread()).not.toHaveAttribute('data-open');

    view.rerender(<QuickEditBar controller={idle([user, settled])} />);
    expect(thread()).toHaveAttribute('data-open');
  });

  // Once done, a click anywhere else folds it, the artifact included (ENG-4594).
  it('folds on a click elsewhere once nothing is on its way', () => {
    render(<QuickEditBar controller={idle([user, settled])} />);
    fireEvent.pointerDown(document.body);
    expect(thread()).not.toHaveAttribute('data-open');
  });

  it('stays open on a click elsewhere while a change is on its way', () => {
    render(<QuickEditBar controller={{ ...controller([user, reply('writing')]), running: true }} />);
    fireEvent.pointerDown(document.body);
    expect(thread()).toHaveAttribute('data-open');
  });

  it('stays open on a click inside the bar, or in a menu it opened', () => {
    render(<QuickEditBar controller={idle([user, settled])} />);
    fireEvent.pointerDown(screen.getByRole('textbox'));
    expect(thread()).toHaveAttribute('data-open');

    const menu = document.createElement('div');
    menu.setAttribute('role', 'listbox');
    const option = document.createElement('div');
    option.setAttribute('role', 'option');
    menu.appendChild(option);
    document.body.appendChild(menu);
    fireEvent.pointerDown(option);
    expect(thread()).toHaveAttribute('data-open');
    menu.remove();
  });

  it('folds when the focus moves into the artifact frame', async () => {
    render(<QuickEditBar controller={idle([user, settled])} />);
    const frame = document.createElement('iframe');
    document.body.appendChild(frame);
    frame.focus();
    expect(document.activeElement).toBe(frame);

    fireEvent.blur(window);
    await waitFor(() => expect(thread()).not.toHaveAttribute('data-open'));
    frame.remove();
  });

  it('stays open while the focus is on a button in it', () => {
    const settled = { id: 'r1', role: 'assistant', state: 'applied', summary: 'Done.', undoable: true };
    render(<QuickEditBar controller={{ ...controller([user, settled]), running: false, undoableId: 'r1' }} />);
    screen.getByRole('button', { name: 'Undo' }).focus();

    fireEvent.pointerLeave(bar(), { pointerType: 'mouse' });
    expect(thread()).toHaveAttribute('data-open');
  });

  it('stays open while a change is on its way, and folds once it is done', () => {
    const view = render(<QuickEditBar controller={{ ...controller([user, reply('writing')]), running: true }} />);
    fireEvent.pointerLeave(bar(), { pointerType: 'mouse' });
    expect(thread()).toHaveAttribute('data-open');

    view.rerender(<QuickEditBar controller={{ ...controller([user, { ...reply(null), state: 'applied', summary: 'Done' }]), running: false }} />);
    fireEvent.pointerLeave(bar(), { pointerType: 'mouse' });
    expect(thread()).not.toHaveAttribute('data-open');
  });

  it('stays open while the agent answers in the chat', () => {
    const handedOff = { ...reply(null), state: 'chat' };
    const live = [{ role: 'user', content: 'Make the title blue' }, { role: '_streaming', content: '' }];
    render(<QuickEditBar controller={{ ...controller([user, handedOff]), running: false }} chatMessages={live} />);
    fireEvent.pointerLeave(bar(), { pointerType: 'mouse' });
    expect(thread()).toHaveAttribute('data-open');
  });
});


describe('QuickEditBar: a note from the viewer', () => {
  it('shows it in the thread as a status line, never as a reply to undo', () => {
    const controller = {
      messages: [{ id: 'n1', role: 'note', text: 'Published. The live page now shows revision 3.' }],
      running: false, direct: true, send: vi.fn(), askAgent: vi.fn(), undo: vi.fn(), undoableId: null,
      cancel: vi.fn(), note: vi.fn(), queue: [], removeQueued: vi.fn(), runningThreadId: null, queuedThreadIds: [],
    };
    render(<QuickEditBar controller={controller} />);
    expect(screen.getByRole('status')).toHaveTextContent('Published. The live page now shows revision 3.');
    expect(screen.queryByRole('button', { name: /Undo/ })).toBeNull();
  });
});

// A message the agent took over shows its steps as they happen, the chat's own
// step block, not "Working in the chat…" (ENG-5490).
describe('QuickEditBar: the agent at work in the chat', () => {
  const asked = { role: 'user', content: 'Match our website' };
  const handedOff = { id: 'r1', role: 'assistant', state: 'chat', chatPrompt: 'Match our website', chatBefore: 0 };
  const render2 = (chat) => render(
    <QuickEditBar controller={{ ...controller([{ id: 'u1', role: 'user', text: 'Match our website' }, handedOff]), running: false }} chatMessages={chat} />,
  );
  const step = (id, label, status) => ({ id, label, status, _isToolCall: true, startedAt: 1000, completedAt: status === 'completed' ? 61000 : null });

  it('says it is working on it before the turn is in the chat', () => {
    render2([]);
    expect(screen.getByText('Working on it…')).toBeInTheDocument();
  });

  it('shows the steps as they come, and the current one while it runs', () => {
    render2([asked, {
      role: '_streaming', content: '', streamStatus: 'streaming', startedAt: 1000,
      steps: [step('s1', 'Read webdev.mindshub.ai', 'completed'), step('s2', 'Writing index.html', 'in_progress')],
    }]);
    const box = document.querySelector('.artifact-quick-edit-steps');
    expect(box).not.toBeNull();
    expect(box).toHaveTextContent('Read webdev.mindshub.ai');
    expect(box).toHaveTextContent('Writing index.html');
  });

  it('folds the steps once the turn is done, with the answer under them', () => {
    render2([asked, {
      role: 'assistant', content: 'Matched the site.', startedAt: 1000, endedAt: 61000,
      steps: [step('s1', 'Read webdev.mindshub.ai', 'completed')],
    }]);
    expect(screen.getByRole('button', { name: /Worked for/ })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText('Matched the site.')).toBeInTheDocument();
    expect(screen.queryByText('Working on it…')).toBeNull();
  });
});

describe('QuickEditBar scope (ENG-6072)', () => {
  const options = [
    { value: 'whole', label: 'Whole video' },
    { value: 'at', label: 'At 0:12' },
    { value: 'range', label: 'Only 0:12–0:15' },
  ];
  const idle = () => ({ messages: [], running: false, direct: true, send: vi.fn(), askAgent: vi.fn(), undo: vi.fn(), undoableId: null });

  it('offers the scopes and changes on a pick', () => {
    const onChange = vi.fn();
    render(<QuickEditBar controller={idle()} scope={{ value: 'whole', options, onChange, resolve: () => null }} />);
    const group = screen.getByRole('group', { name: 'What to change' });
    expect(group).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Whole video' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Only 0:12–0:15' }));
    expect(onChange).toHaveBeenCalledWith('range');
  });

  it('sends the resolved anchor with the message', () => {
    const controller = idle();
    const resolve = () => ({ anchor: { kind: 'time', start: 12, end: 15 }, line: 'At 0:12–0:15', label: '0:12–0:15' });
    render(<QuickEditBar controller={controller} scope={{ value: 'range', options, onChange: vi.fn(), resolve }} />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Slower' } });
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    expect(controller.send).toHaveBeenCalledWith('Slower', expect.objectContaining({
      anchor: { kind: 'time', start: 12, end: 15 }, scopeLine: 'At 0:12–0:15', scopeLabel: '0:12–0:15',
    }));
  });

  it('has no scope control elsewhere, and tags a scoped message', () => {
    render(<QuickEditBar controller={{ ...idle(), messages: [{ id: 'u1', role: 'user', text: 'Slower', scopeLabel: '0:12–0:15' }] }} />);
    expect(screen.queryByRole('group', { name: 'What to change' })).toBeNull();
    expect(screen.getByText('About 0:12–0:15:')).toBeInTheDocument();
  });
});
