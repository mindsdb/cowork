import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const control = vi.hoisted(() => ({
  submitText: vi.fn(),
  setPill: vi.fn(),
  setTrayLabels: vi.fn(),
  turnEnded: vi.fn(),
  turnActivity: vi.fn(),
  answerConfirm: vi.fn(),
  onTalk: vi.fn(() => () => {}),
  onWidgetEvent: vi.fn(() => () => {}),
  orbMenu: vi.fn(),
  cancelTurn: vi.fn(),
  callControl: vi.fn(),
  setVoiceAvailable: vi.fn(),
}));
const status = vi.hoisted(() => ({ value: { voice_available: false } }));

vi.mock('../platform/host', () => ({ computerControl: control, computerOs: () => 'darwin' }));
vi.mock('../cowork/api', () => ({ fetchComputerStatus: vi.fn(async () => status.value) }));
vi.mock('../cowork/components/VoiceWaves', () => ({ default: () => null }));

import { act, fireEvent } from '@testing-library/react';
import ComputerWidget from './ComputerWidget';
import { homeKey } from './home';

beforeEach(() => {
  control.submitText.mockReset();
  control.callControl.mockClear();
  control.onTalk.mockClear();
  status.value = { voice_available: false };
});

describe('the widget\'s typed request', () => {
  it('keeps the text and says it is busy when main refuses it', async () => {
    control.submitText.mockResolvedValue(false);
    render(<ComputerWidget />);
    await userEvent.click(screen.getByRole('button', { name: 'Type a request' }));
    const field = screen.getByRole('textbox', { name: 'Request' });
    await userEvent.type(field, 'open Mail{Enter}');
    expect(await screen.findByText('Busy, try again in a moment.')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Request' })).toHaveValue('open Mail');
  });

  it('hands it to main, which runs it, and shows the streamed answer', async () => {
    let send = () => {};
    control.onWidgetEvent.mockImplementation((cb) => { send = cb; return () => {}; });
    control.submitText.mockResolvedValue(true);
    render(<ComputerWidget />);
    await userEvent.click(screen.getByRole('button', { name: 'Type a request' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Request' }), 'open Mail{Enter}');
    expect(control.submitText).toHaveBeenCalledWith('open Mail');
    act(() => send({ kind: 'turn', event: { type: 'chunk', text: 'Mail is open.' } }));
    expect(await screen.findByText('Mail is open.')).toBeInTheDocument();
    control.onWidgetEvent.mockImplementation(() => () => {});
  });
});

describe('the widget\'s voice is the app\'s call', () => {
  it('the talk key shows "Connecting" at once (main starts the call), until the microphone is live; a click on the orb starts and ends it', async () => {
    status.value = { voice_available: true };
    let talk = () => {};
    let send = () => {};
    control.onTalk.mockImplementation((cb) => { talk = cb; return () => {}; });
    control.onWidgetEvent.mockImplementation((cb) => { send = cb; return () => {}; });
    render(<ComputerWidget />);
    await vi.waitFor(() => expect(control.onTalk).toHaveBeenCalledTimes(2));
    // Main hears that voice is available, so its talk key starts the call.
    expect(control.setVoiceAvailable).toHaveBeenLastCalledWith(true);
    act(() => talk('down'));
    act(() => talk('up'));
    // Main handed the call its start on the key's down edge: the widget sends nothing.
    expect(control.callControl).not.toHaveBeenCalled();
    expect(screen.getByText('Connecting')).toBeInTheDocument();
    expect(screen.queryByText('Thinking')).not.toBeInTheDocument();
    const call = { phase: 'starting', micOn: true, handsFree: true, agentSpeaking: false, working: false, user: '', agent: '', userLevel: 0, agentLevel: 0, notice: '', task: null, agentName: 'Anton', detail: '' };
    act(() => send({ kind: 'call', call }));
    expect(screen.getByText('Connecting')).toBeInTheDocument();
    act(() => send({ kind: 'call', call: { ...call, phase: 'live' } }));
    expect(screen.getByText('Listening')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'End call' }));
    expect(control.callControl).toHaveBeenLastCalledWith('end');
    control.onTalk.mockImplementation(() => () => {});
    control.onWidgetEvent.mockImplementation(() => () => {});
  });

  it("has the voice card's controls inside its bubble: Mute, End, and Stop while a task runs; a question waits for the person", () => {
    let send = () => {};
    control.onWidgetEvent.mockImplementation((cb) => { send = cb; return () => {}; });
    render(<ComputerWidget />);
    const call = { phase: 'live', micOn: true, handsFree: true, agentSpeaking: false, working: false, user: '', agent: '', userLevel: 0.2, agentLevel: 0, notice: '', task: null, agentName: 'Anton', detail: '' };
    act(() => send({ kind: 'call', call }));
    expect(screen.queryByRole('button', { name: 'Stop task' })).not.toBeInTheDocument();
    // One bubble: the controls sit in the pill beside the status, not apart from it.
    expect(screen.getByRole('group', { name: 'Call controls' }).closest('.cw-pill')).toContainElement(screen.getByText('Listening'));
    fireEvent.click(screen.getByRole('button', { name: 'Mute' }));
    expect(control.callControl).toHaveBeenLastCalledWith('mic_off');
    act(() => send({ kind: 'call', call: { ...call, micOn: false } }));
    fireEvent.click(screen.getByRole('button', { name: 'Unmute' }));
    expect(control.callControl).toHaveBeenLastCalledWith('mic_on');
    act(() => send({ kind: 'call', call: { ...call, working: true, task: { status: 'running', action: 'click', target: 'New Meeting', note: '' } } }));
    fireEvent.click(screen.getByRole('button', { name: 'Stop task' }));
    expect(control.callControl).toHaveBeenLastCalledWith('stop_task');
    act(() => send({ kind: 'call', call: { ...call, agent: 'Which calendar should I use?' } }));
    expect(screen.getByText('Waiting for you')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'End call' }));
    expect(control.callControl).toHaveBeenLastCalledWith('end');
    control.onWidgetEvent.mockImplementation(() => () => {});
  });

  it("shows the call's status and what it is doing, never what anyone said", () => {
    let send = () => {};
    control.onWidgetEvent.mockImplementation((cb) => { send = cb; return () => {}; });
    render(<ComputerWidget />);
    const call = { phase: 'live', micOn: true, handsFree: false, agentSpeaking: false, working: false, user: 'open Safari', agent: '', userLevel: 0.3, agentLevel: 0, notice: '', task: null, agentName: 'Anton' };
    act(() => send({ kind: 'call', call }));
    expect(screen.getByText('Listening')).toBeInTheDocument();
    expect(screen.queryByText('open Safari')).not.toBeInTheDocument();
    act(() => send({ kind: 'call', call: { ...call, micOn: false, agentSpeaking: true, agent: 'Opening Safari now.' } }));
    expect(screen.queryByText('Opening Safari now.')).not.toBeInTheDocument();
    act(() => send({ kind: 'call', call: { ...call, micOn: false, working: true, task: { status: 'running', action: 'click', target: 'New Meeting', note: '' } } }));
    expect(screen.getByText('Acting')).toBeInTheDocument();
    expect(screen.getByText('Clicking New Meeting')).toBeInTheDocument();
    act(() => send({ kind: 'call', call: { ...call, micOn: false, working: true, task: { status: 'running', action: 'plan', target: '', note: '' } } }));
    expect(screen.getByText('Planning with Anton')).toBeInTheDocument();
    control.onWidgetEvent.mockImplementation(() => () => {});
  });
});

describe('the orb', () => {
  beforeEach(() => {
    control.onWidgetEvent.mockImplementation(() => () => {});
    control.orbMenu.mockClear();
    window.localStorage.clear();
  });

  it('shows the stock bear in white, then the org\'s icon main sends', async () => {
    let send = () => {};
    control.onWidgetEvent.mockImplementation((cb) => { send = cb; return () => {}; });
    const { container } = render(<ComputerWidget />);
    // A white silhouette: the icon is the mask, the colour is white (computer-widget.css).
    const mark = () => container.querySelector('.cw-orb .cw-orb-mark');
    expect(mark().getAttribute('data-icon')).toBe('stock');
    expect(mark().getAttribute('style')).toContain('./minds-icon.svg');
    act(() => send({ kind: 'brand', icon: 'data:image/png;base64,AAAA' }));
    expect(mark().getAttribute('data-icon')).toBe('org');
    expect(mark().getAttribute('style')).toContain('data:image/png;base64,AAAA');
    act(() => send({ kind: 'brand', icon: null }));
    expect(mark().getAttribute('data-icon')).toBe('stock');
  });

  it('asks main for its menu on a right-click', () => {
    render(<ComputerWidget />);
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Type a request' }), { clientX: 30, clientY: 40 });
    expect(control.orbMenu).toHaveBeenCalledWith(30, 40);
  });

  it('moves on a drag without opening the typed field, and remembers where', () => {
    render(<ComputerWidget />);
    const orb = screen.getByRole('button', { name: 'Type a request' });
    fireEvent.pointerDown(orb, { pointerId: 1, button: 0, clientX: 900, clientY: 700 });
    fireEvent.pointerMove(orb, { pointerId: 1, clientX: 600, clientY: 300 });
    fireEvent.pointerUp(orb, { pointerId: 1, clientX: 600, clientY: 300 });
    fireEvent.click(orb);
    expect(screen.queryByRole('textbox', { name: 'Request' })).not.toBeInTheDocument();
    const saved = JSON.parse(window.localStorage.getItem(homeKey(window.innerWidth, window.innerHeight)));
    expect(saved.x).toBeLessThan(window.innerWidth - 31);
    // A press that barely moves is a click.
    fireEvent.pointerDown(orb, { pointerId: 2, button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(orb, { pointerId: 2, clientX: 102, clientY: 101 });
    fireEvent.pointerUp(orb, { pointerId: 2, clientX: 102, clientY: 101 });
    fireEvent.click(orb);
    expect(screen.getByRole('textbox', { name: 'Request' })).toBeInTheDocument();
  });
});
