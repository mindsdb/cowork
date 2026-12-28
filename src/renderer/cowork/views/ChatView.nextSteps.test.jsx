// Next steps under the latest finished answer.
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('../../platform/host', () => ({
  host: {
    isElectron: false,
    isMac: () => false,
    getPlatform: () => 'web',
    getApiOrigin: () => 'http://localhost:1',
    openPath: vi.fn(),
    openExternal: vi.fn(),
  },
  getAccessToken: vi.fn(async () => null),
  isElectron: false,
}));

import ChatView from './ChatView';
import { TASK_MODES } from '../components/taskmodes/taskModes';

const TABLE = 'Here are the grants.\n\n| Funder | Deadline |\n| --- | --- |\n| A | Dec 31 |';
const taskWith = (messages, extra = {}) => ({ id: 'conv-a', title: 'Alpha', status: 'active', projectId: 'p1', messages, ...extra });
const tableTurn = [
  { id: 'u1', role: 'user', content: 'Find open grants for my NGO' },
  { id: 'a1', role: 'assistant', content: TABLE, steps: [] },
];
const row = () => screen.queryByTestId('next-steps');

describe('next steps under an answer', () => {
  it('offers a page and a schedule after a table, and sends the page step without typing', () => {
    const onSend = vi.fn();
    render(<ChatView task={taskWith(tableTurn)} onSend={onSend} onScheduleFromChat={vi.fn()} />);
    expect(row()).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Turn it into a page' }));
    expect(onSend).toHaveBeenCalledWith('Turn this into a web page I can share.', []);
  });

  it('offers a page after a table written without outer pipes, which the chat renders as a table', () => {
    const { container } = render(<ChatView
      task={taskWith([
        { id: 'u1', role: 'user', content: 'Find open grants for my NGO' },
        { id: 'a1', role: 'assistant', content: 'Here they are.\n\nFunder | Deadline\n--- | ---\nA | Dec 31', steps: [] },
      ])}
      onSend={vi.fn()}
      onScheduleFromChat={vi.fn()}
    />);
    expect(container.querySelector('table')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Turn it into a page' })).toBeInTheDocument();
  });

  it('opens the schedule form with the message the answer replied to', () => {
    const onScheduleFromChat = vi.fn();
    render(<ChatView task={taskWith(tableTurn)} onSend={vi.fn()} onScheduleFromChat={onScheduleFromChat} />);
    fireEvent.click(screen.getByRole('button', { name: 'Run this on a schedule' }));
    expect(onScheduleFromChat).toHaveBeenCalledWith({ prompt: 'Find open grants for my NGO', projectId: 'p1', answerKey: 'conv-a:m:a1' });
  });

  it('leaves the schedule step out where no schedule form is wired', () => {
    render(<ChatView task={taskWith(tableTurn)} onSend={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Run this on a schedule' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Turn it into a page' })).toBeInTheDocument();
  });

  it('shows only under the latest answer', () => {
    render(<ChatView
      task={taskWith([...tableTurn, { id: 'u2', role: 'user', content: 'thanks' }, { id: 'a2', role: 'assistant', content: 'You are welcome.' }])}
      onSend={vi.fn()}
      onScheduleFromChat={vi.fn()}
    />);
    expect(row()).toBeNull();
  });

  it('offers only a page after a follow-up, never a schedule', () => {
    render(<ChatView
      task={taskWith([
        { id: 'u0', role: 'user', content: 'hi' },
        { id: 'a0', role: 'assistant', content: 'Hello! What can I do?' },
        ...tableTurn,
      ])}
      onSend={vi.fn()}
      onScheduleFromChat={vi.fn()}
    />);
    expect(screen.getByRole('button', { name: 'Turn it into a page' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Run this on a schedule' })).toBeNull();
  });

  it('offers no schedule when earlier history is not loaded, since the first message is unknown', () => {
    render(<ChatView task={taskWith(tableTurn, { hasMoreMessages: true })} onSend={vi.fn()} onScheduleFromChat={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Run this on a schedule' })).toBeNull();
  });

  it('shows nothing while the conversation is still running', () => {
    render(<ChatView task={taskWith(tableTurn)} onSend={vi.fn()} inFlightSet={new Set(['conv-a'])} />);
    expect(row()).toBeNull();
  });

  it('shows nothing after an answer that stopped early', () => {
    render(<ChatView
      task={taskWith([tableTurn[0], { ...tableTurn[1], incompleteReason: 'round_cap' }])}
      onSend={vi.fn()}
    />);
    expect(row()).toBeNull();
  });

  it('shows nothing where no message can be sent', () => {
    render(<ChatView task={taskWith(tableTurn)} />);
    expect(row()).toBeNull();
  });

  it('opens the schedule form on a refresh of the report, once for all the answers that change it', () => {
    const prompt = TASK_MODES.find((m) => m.id === 'reports').arrivals.automate.sample.prompt;
    const onScheduleFromChat = vi.fn();
    render(<ChatView
      task={taskWith([
        { id: 'u1', role: 'user', content: prompt },
        { id: 'a1', role: 'assistant', content: 'Done.', steps: [{ id: 's1', badge: 'Artifact', label: 'Euro', data: { id: 'x', title: 'Euro', slug: 'euro', type: 'html-app' } }] },
      ])}
      onSend={vi.fn()}
      onScheduleFromChat={onScheduleFromChat}
    />);
    fireEvent.click(screen.getByRole('button', { name: 'Keep it updated every Monday' }));
    expect(onScheduleFromChat).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Euro', cadence: 'weekly', time: '08:00', days: [1], projectId: 'p1', answerKey: 'conv-a:report:euro',
    }));
    for (let i = 0; i < 2; i += 1) fireEvent.click(screen.getByRole('button', { name: 'Make one about something else' }));
    expect(screen.getByRole('textbox')).toHaveValue('Make a report like this one, from public data, about ');
  });

  it('refreshes a second report in the chat from its own request, not the first one', () => {
    const prompt = TASK_MODES.find((m) => m.id === 'reports').arrivals.automate.sample.prompt;
    const report = (id, slug) => ({ id, role: 'assistant', content: 'Done.', steps: [{ id: `s-${id}`, badge: 'Artifact', label: slug, data: { id: slug, title: slug, slug, type: 'html-app' } }] });
    const onScheduleFromChat = vi.fn();
    render(<ChatView
      task={taskWith([
        { id: 'u1', role: 'user', content: prompt }, report('a1', 'euro'),
        { id: 'u2', role: 'user', content: 'Make a report like this one, from public data, about bitcoin' }, report('a2', 'bitcoin'),
      ])}
      onSend={vi.fn()}
      onScheduleFromChat={onScheduleFromChat}
    />);
    fireEvent.click(screen.getByRole('button', { name: 'Keep it updated every Monday' }));
    const form = onScheduleFromChat.mock.calls[0][0];
    expect(form.answerKey).toBe('conv-a:report:bitcoin');
    expect(form.prompt).toContain('Make a report like this one, from public data, about bitcoin');
    expect(form.prompt).not.toContain(prompt);
  });

  it('reads as scheduled on a later visit while an active schedule updates the report, and offers no second one while it is paused', () => {
    const prompt = TASK_MODES.find((m) => m.id === 'reports').arrivals.automate.sample.prompt;
    const task = taskWith([
      { id: 'u1', role: 'user', content: prompt },
      { id: 'a1', role: 'assistant', content: 'Done.', steps: [{ id: 's1', badge: 'Artifact', label: 'Euro', data: { id: 'x', title: 'Euro', slug: 'euro', type: 'html-app' } }] },
    ]);
    const onScheduleFromChat = vi.fn();
    const view = (schedules) => <ChatView task={task} onSend={vi.fn()} onScheduleFromChat={onScheduleFromChat} schedules={schedules} />;
    const offer = () => screen.queryByRole('button', { name: 'Keep it updated every Monday' });
    const { rerender } = render(view([]));
    fireEvent.click(offer());
    const saved = { id: 's', state: 'active', prompt: onScheduleFromChat.mock.calls[0][0].prompt };

    rerender(view([saved]));
    expect(offer()).toBeNull();
    expect(screen.getByRole('button', { name: 'Scheduled ✓' })).toBeDisabled();
    // Paused: resumed on its own page, so a second one is not offered.
    rerender(view([{ ...saved, state: 'paused' }]));
    expect(offer()).toBeNull();
    expect(screen.queryByRole('button', { name: 'Scheduled ✓' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Make one about something else' })).toBeEnabled();
    rerender(view([{ ...saved, prompt: saved.prompt.replace('(slug: euro)', '(slug: euro-2)') }]));
    expect(offer()).not.toBeNull();
  });

  it("asks to connect an email before saving drafts, until one is connected, and schedules new leads on weekdays", async () => {
    const leads = 'Do the same for what I sell, from public news. I sell a booking tool for dental clinics';
    const turn = [
      { id: 'u1', role: 'user', content: TASK_MODES.find((m) => m.id === 'email').samples[0].prompt },
      { id: 'a1', role: 'assistant', content: 'Here they are.', steps: [] },
      { id: 'u2', role: 'user', content: leads },
      { id: 'a2', role: 'assistant', content: 'Done.', steps: [{ badge: 'Artifact', label: 'Leads', data: { title: 'Dental leads', slug: 'dental-leads' } }] },
    ];
    const onSend = vi.fn();
    const onConnectEmail = vi.fn();
    const onScheduleFromChat = vi.fn();
    const props = { task: taskWith(turn), onSend, onConnectEmail, onScheduleFromChat };
    const { rerender } = render(<ChatView {...props} connectors={[{ engine: 'slack', name: 's' }]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add new ones every weekday' }));
    expect(onScheduleFromChat).toHaveBeenCalledWith(expect.objectContaining({
      cadence: 'weekdays', projectId: 'p1', answerKey: 'conv-a:report:dental-leads',
    }));
    expect(onScheduleFromChat.mock.calls[0][0].prompt).toContain(leads);
    fireEvent.click(screen.getByRole('button', { name: 'Save these as drafts in my email' }));
    expect(onConnectEmail).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save these as drafts in my email' })).toBeEnabled());
    expect(onSend).not.toHaveBeenCalled();

    rerender(<ChatView {...props} connectors={[{ engine: 'gmail', name: 'gmail' }]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Save these as drafts in my email' }));
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend.mock.calls[0][0]).toMatch(/draft/);

  });

  it('offers to check for follow-ups every weekday morning after doing it on their email, once', () => {
    const followUps = TASK_MODES.find((m) => m.id === 'email').samples[2].prompt;
    const own = "Now do the same with my own email instead of the sample: look at my email threads from the last three weeks, find the ones where I wrote last and have heard nothing for five days or more, and write a follow-up for each the same way. Save each follow-up as a draft reply in its own thread. Don't send, delete or change anything else.";
    const task = taskWith([
      { id: 'u1', role: 'user', content: followUps },
      { id: 'a1', role: 'assistant', content: 'Here they are.', steps: [] },
      { id: 'u2', role: 'user', content: own },
      { id: 'a2', role: 'assistant', content: 'Saved 3 drafts.', steps: [] },
    ]);
    const onScheduleFromChat = vi.fn();
    const view = (schedules) => (
      <ChatView task={task} onSend={vi.fn()} onScheduleFromChat={onScheduleFromChat} connectors={[{ engine: 'gmail', name: 'gmail' }]} schedules={schedules} />
    );
    const offer = () => screen.queryByRole('button', { name: 'Check for these every weekday morning' });
    const { rerender } = render(view([]));
    fireEvent.click(offer());
    const form = onScheduleFromChat.mock.calls[0][0];
    expect(form).toMatchObject({ cadence: 'weekdays', time: '08:00', projectId: 'p1', answerKey: 'conv-a:m:a2' });
    expect(form.prompt).toMatch(/draft reply in that thread/);

    // One already there, even made from another chat: not offered again.
    rerender(view([{ id: 's', state: 'active', prompt: form.prompt }]));
    expect(offer()).toBeNull();
    expect(screen.getByRole('button', { name: 'Scheduled ✓' })).toBeDisabled();
  });

  it('offers no email step where nothing can connect an email, as in a Compare pane', () => {
    const turn = [
      { id: 'u1', role: 'user', content: TASK_MODES.find((m) => m.id === 'email').samples[2].prompt },
      { id: 'a1', role: 'assistant', content: 'Here they are.', steps: [] },
    ];
    render(<ChatView task={taskWith(turn)} onSend={vi.fn()} connectors={[]} />);
    expect(screen.queryByRole('button', { name: 'Do this with my email' })).toBeNull();
  });
});
