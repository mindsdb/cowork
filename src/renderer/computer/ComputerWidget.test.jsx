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
  dock: vi.fn(async () => ({ ok: true })),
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
    expect(document.querySelector('.cw-orb').getAttribute('data-call')).toBe('off');
    act(() => talk('down'));
    act(() => talk('up'));
    // Main handed the call its start on the key's down edge: the widget sends nothing.
    expect(control.callControl).not.toHaveBeenCalled();
    expect(screen.getByText('Connecting')).toBeInTheDocument();
    expect(screen.queryByText('Thinking')).not.toBeInTheDocument();
    const call = { phase: 'starting', micOn: true, handsFree: true, agentSpeaking: false, working: false, user: '', agent: '', userLevel: 0, agentLevel: 0, notice: '', task: null, agentName: 'Anton', detail: '', pending: false };
    act(() => send({ kind: 'call', call }));
    expect(screen.getByText('Connecting')).toBeInTheDocument();
    // The ring boots as the call starts; with no call the orb had no border, ring or shadow (data-call off).
    const orb = document.querySelector('.cw-orb');
    expect(orb.getAttribute('data-call')).toBe('on');
    expect(orb.querySelector('.cw-boot')).not.toBeNull();
    act(() => send({ kind: 'call', call: { ...call, phase: 'live' } }));
    expect(screen.getByText('Listening')).toBeInTheDocument();
    // Live before the dashes gathered: they fuse at once.
    expect(orb.getAttribute('data-boot')).toBe('quick');
    fireEvent.click(screen.getByRole('button', { name: 'End call' }));
    expect(control.callControl).toHaveBeenLastCalledWith('end');
    control.onTalk.mockImplementation(() => () => {});
    control.onWidgetEvent.mockImplementation(() => () => {});
  });

  it("has the voice card's controls inside its bubble: Mute, End, and Stop while a task runs; a question waits for the person", () => {
    let send = () => {};
    control.onWidgetEvent.mockImplementation((cb) => { send = cb; return () => {}; });
    render(<ComputerWidget />);
    const call = { phase: 'live', micOn: true, handsFree: true, agentSpeaking: false, working: false, user: '', agent: '', userLevel: 0.2, agentLevel: 0, notice: '', task: null, agentName: 'Anton', detail: '', pending: false };
    act(() => send({ kind: 'call', call }));
    expect(screen.queryByRole('button', { name: 'Stop task' })).not.toBeInTheDocument();
    // One bubble, the wave and the controls; the status is its caption, outside it, so it never resizes it.
    const pill = screen.getByRole('group', { name: 'Call controls' }).closest('.cw-pill');
    expect(pill.querySelector('.cw-waves')).not.toBeNull();
    expect(pill).not.toContainElement(screen.getByText('Listening'));
    expect(screen.getByText('Listening').closest('.cw-caption-slot')).not.toBeNull();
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
    // One line: what it does, not a status word on top of it.
    expect(screen.getByText('Clicking New Meeting')).toBeInTheDocument();
    expect(screen.queryByText('Acting')).not.toBeInTheDocument();
    act(() => send({ kind: 'call', call: { ...call, micOn: false, working: true, task: { status: 'running', action: 'plan', target: '', note: '' } } }));
    expect(screen.getByText('Planning with Anton')).toBeInTheDocument();
    control.onWidgetEvent.mockImplementation(() => () => {});
  });
});

describe('messages go away on their own (ENG-5770 owner feedback)', () => {
  const call = { phase: 'live', micOn: false, handsFree: true, agentSpeaking: false, working: true, user: '', agent: '', userLevel: 0, agentLevel: 0, notice: '', task: null, agentName: 'Anton', detail: '', pending: false };
  const task = (status, extra = {}) => ({ status, action: '', target: '', note: '', ...extra });
  let send = () => {};
  beforeEach(() => {
    vi.useFakeTimers();
    control.onWidgetEvent.mockImplementation((cb) => { send = cb; return () => {}; });
  });
  const after = (ms) => act(() => { vi.advanceTimersByTime(ms); });
  const done = () => { vi.useRealTimers(); control.onWidgetEvent.mockImplementation(() => () => {}); };

  it('says it reads one app, then fills the form in another (look, then act)', () => {
    render(<ComputerWidget />);
    act(() => send({ kind: 'call', call: { ...call, task: task('running', { action: 'read_from', target: 'Terminal' }) } }));
    expect(screen.getByText('Reading Terminal…')).toBeInTheDocument();
    act(() => send({ kind: 'call', call: { ...call, task: task('running', { action: 'fill', target: 'Google Chrome' }) } }));
    expect(screen.getByText('Filling the form in Google Chrome…')).toBeInTheDocument();
    expect(screen.queryByText('Reading Terminal…')).not.toBeInTheDocument();
    done();
  });

  it('what it is doing fades after about 4 s, and nothing piles up in its place', () => {
    render(<ComputerWidget />);
    act(() => send({ kind: 'call', call: { ...call, task: task('running', { action: 'click', target: 'New Meeting' }) } }));
    expect(screen.getByText('Clicking New Meeting')).toBeInTheDocument();
    after(3_900);
    expect(screen.getByText('Clicking New Meeting')).toBeInTheDocument();
    after(200);
    expect(screen.queryByText('Clicking New Meeting')).not.toBeInTheDocument();
    expect(document.querySelector('.cw-caption')).toBeNull();
    // A newer one replaces it at once, with its own time.
    act(() => send({ kind: 'call', call: { ...call, task: task('running', { action: 'click', target: 'Save' }) } }));
    expect(screen.getByText('Clicking Save')).toBeInTheDocument();
    done();
  });

  it("a failure's message goes when it recovers, and on its own after about 6 s", () => {
    render(<ComputerWidget />);
    act(() => send({ kind: 'call', call: { ...call, working: false, task: task('failed', { note: "I couldn't find Notes." }) } }));
    expect(screen.getByText("I couldn't find Notes.")).toBeInTheDocument();
    // It solved it: the old message is gone at once.
    act(() => send({ kind: 'call', call: { ...call, task: task('running', { action: 'click', target: 'Notes' }) } }));
    expect(screen.queryByText("I couldn't find Notes.")).not.toBeInTheDocument();
    // Failed again, then left alone: it goes, and the pill shows the call again.
    act(() => send({ kind: 'call', call: { ...call, working: false, micOn: true, task: task('failed', { note: "I couldn't find Notes." }) } }));
    // One line: the failure says what failed.
    expect(screen.getByText("I couldn't find Notes.")).toBeInTheDocument();
    expect(screen.queryByText("Didn't work")).not.toBeInTheDocument();
    after(6_100);
    expect(screen.queryByText("I couldn't find Notes.")).not.toBeInTheDocument();
    expect(screen.getByText('Listening')).toBeInTheDocument();
    done();
  });

  it("a finished task's Done goes too, and a new task's news starts over", () => {
    render(<ComputerWidget />);
    act(() => send({ kind: 'call', call: { ...call, working: false, micOn: true, task: task('done') } }));
    expect(screen.getByText('Done')).toBeInTheDocument();
    after(6_100);
    expect(screen.getByText('Listening')).toBeInTheDocument();
    act(() => send({ kind: 'call', call: { ...call, task: task('running') } }));
    act(() => send({ kind: 'call', call: { ...call, working: false, task: task('done') } }));
    expect(screen.getByText('Done')).toBeInTheDocument();
    done();
  });

  it('a question it waits on and the confirm pill never fade', () => {
    render(<ComputerWidget />);
    act(() => send({ kind: 'call', call: { ...call, working: false, task: task('waiting_help', { note: 'Which calendar?' }) } }));
    act(() => send({ kind: 'confirm', confirm: { id: 'c-1', summary: 'Delete the note?', detail: '', countdownS: 60, at: null } }));
    after(30_000);
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Delete the note?');
    // The confirm card is the one thing to read while it shows.
    expect(document.querySelector('.cw-caption')).toBeNull();
    act(() => send({ kind: 'confirm_closed', id: 'c-1' }));
    after(30_000);
    // The question was said out loud: the caption only says it waits for them, and stays.
    expect(screen.getByText('Need your help')).toBeInTheDocument();
    expect(screen.queryByText('Which calendar?')).not.toBeInTheDocument();
    done();
  });

  it('shows nothing while it speaks, and no live-mic mark while it works; the bubble keeps its wave and controls', () => {
    render(<ComputerWidget />);
    act(() => send({ kind: 'call', call: { ...call, micOn: true, working: true, task: task('running', { action: 'click', target: 'Save' }) } }));
    expect(screen.getByText('Clicking Save')).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: 'Listening' })).not.toBeInTheDocument();
    const pill = document.querySelector('.cw-pill');
    // It speaks: the wave says so, no text.
    act(() => send({ kind: 'call', call: { ...call, micOn: true, agentSpeaking: true, task: task('running', { action: 'click', target: 'Save' }) } }));
    expect(document.querySelector('.cw-caption')).toBeNull();
    expect(screen.queryByText('Clicking Save')).not.toBeInTheDocument();
    // The same bubble, with the same parts, whatever the state.
    expect(document.querySelector('.cw-pill')).toBe(pill);
    expect([...pill.children].map((c) => c.className)).toEqual(['cw-waves', 'cw-controls']);
    done();
  });

  it("never shows the call's words: not what Anton says, a long answer's whole, nor what a read found", () => {
    render(<ComputerWidget />);
    act(() => send({ kind: 'call', call: { ...call, agentSpeaking: true, agent: 'Your screen shows Notes.', detail: 'Sam: Lunch at noon?\nAna: Invoice overdue' } }));
    expect(screen.queryByText(/Your screen shows Notes/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Lunch at noon/)).not.toBeInTheDocument();
    expect(document.querySelector('.cw-answer')).toBeNull();
    done();
  });

  it("a typed request's answer shows for its reading time, then goes", () => {
    render(<ComputerWidget />);
    act(() => send({ kind: 'turn', event: { type: 'chunk', text: 'Mail is open.' } }));
    expect(screen.getByText('Mail is open.')).toBeInTheDocument();
    after(6_100);
    expect(screen.queryByText('Mail is open.')).not.toBeInTheDocument();
    done();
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

// The owner's dock: minimized widgets in the orb, a pip counting them, their list on hover.
describe('the dock of minimized widgets', () => {
  const items = [{ id: 7, title: 'ACME · 2-WEEK // COMPILING', status: 'compiling', steps: 3 }, { id: 9, title: 'Weekly numbers', status: 'ready', steps: 0 }];
  const mount = () => {
    let send = () => {};
    control.onWidgetEvent.mockImplementation((cb) => { send = cb; return () => {}; });
    render(<ComputerWidget />);
    control.onWidgetEvent.mockImplementation(() => () => {});
    return (e) => act(() => send(e));
  };
  it('the orb counts them; hovering it lists them, each a button, with a close button', () => {
    const send = mount();
    const orb = screen.getByRole('button', { name: /Type a request/ });
    expect(orb.getAttribute('aria-expanded')).toBeNull();
    send({ kind: 'dock', items });
    expect(orb.querySelector('.cw-pip')).toHaveTextContent('2');
    expect(orb).toHaveAccessibleName(/2 minimized widgets/);
    expect(orb.getAttribute('aria-expanded')).toBe('false');
    fireEvent.pointerEnter(orb);
    expect(orb.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('button', { name: 'Restore ACME · 2-WEEK (compiling)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Restore Weekly numbers (ready)' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^Close / })).toHaveLength(2);
    // A generating one has its mini bar.
    expect(document.querySelectorAll('.cw-dock-bar')).toHaveLength(1);
  });
  it('closes 300 ms after the pointer leaves, stays while it is over the panel, and on Escape', () => {
    vi.useFakeTimers();
    const send = mount();
    send({ kind: 'dock', items });
    const orb = screen.getByRole('button', { name: /Type a request/ });
    fireEvent.pointerEnter(orb);
    fireEvent.pointerLeave(orb);
    act(() => { vi.advanceTimersByTime(200); });
    fireEvent.pointerEnter(document.querySelector('.cw-dock'));
    act(() => { vi.advanceTimersByTime(400); });
    expect(document.querySelector('.cw-dock')).not.toBeNull();
    fireEvent.pointerLeave(document.querySelector('.cw-dock'));
    act(() => { vi.advanceTimersByTime(300); });
    expect(document.querySelector('.cw-dock')).toBeNull();
    fireEvent.focus(orb);
    expect(document.querySelector('.cw-dock')).not.toBeNull();
    fireEvent.keyDown(orb, { key: 'Escape' });
    expect(document.querySelector('.cw-dock')).toBeNull();
    // Escape from one of its buttons closes it too.
    fireEvent.focus(orb);
    fireEvent.keyDown(screen.getByRole('button', { name: 'Close Weekly numbers' }), { key: 'Escape' });
    expect(document.querySelector('.cw-dock')).toBeNull();
    vi.useRealTimers();
  });
  it('restores one (its spot, then shown), and closes one; with nothing minimized there is no pip and no list', async () => {
    const mm = vi.spyOn(window, 'matchMedia').mockImplementation((q) => ({ matches: q.includes('reduce'), media: q, addEventListener: () => {}, removeEventListener: () => {} }));
    control.dock.mockClear();
    control.dock.mockImplementation(async (_id, op) => (op === 'restore' ? { ok: true, at: { x: 300, y: 200 } } : { ok: true }));
    const send = mount();
    send({ kind: 'dock', items });
    const orb = screen.getByRole('button', { name: /Type a request/ });
    fireEvent.pointerEnter(orb);
    await userEvent.click(screen.getByRole('button', { name: 'Restore Weekly numbers (ready)' }));
    // Reduced motion: no flight, straight to shown.
    await vi.waitFor(() => expect(control.dock).toHaveBeenCalledWith(9, 'show'));
    expect(control.dock.mock.calls.map((c) => c[1])).toEqual(['restore', 'show']);
    fireEvent.pointerEnter(orb);
    await userEvent.click(screen.getByRole('button', { name: 'Close ACME · 2-WEEK' }));
    expect(control.dock).toHaveBeenCalledWith(7, 'close');
    send({ kind: 'dock', items: [] });
    expect(orb.querySelector('.cw-pip')).toBeNull();
    expect(document.querySelector('.cw-dock')).toBeNull();
    mm.mockRestore();
  });
  it('a widget minimized: its dot flies into the orb, which takes it in with a ripple', () => {
    const frames = [];
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { frames.push(cb); return frames.length; });
    const now = vi.spyOn(performance, 'now').mockReturnValue(0);
    const send = mount();
    send({ kind: 'dock_in', id: 7, x: 200, y: 150 });
    const run = (t) => { now.mockReturnValue(t); const due = frames.splice(0); due.forEach((f) => f(t)); };
    act(() => { run(100); });
    expect(document.querySelectorAll('.cw-dock-dot')).toHaveLength(1);
    act(() => { run(5000); });
    expect(document.querySelectorAll('.cw-dock-dot')).toHaveLength(0);
    expect(screen.getByRole('button', { name: /Type a request/ }).classList.contains('is-absorbing')).toBe(true);
    raf.mockRestore();
    now.mockRestore();
  });
  it('a widget restored by voice: its dot flies out of the orb to the window\'s spot', () => {
    const frames = [];
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { frames.push(cb); return frames.length; });
    const now = vi.spyOn(performance, 'now').mockReturnValue(0);
    const send = mount();
    send({ kind: 'dock_out', id: 7, x: 200, y: 150 });
    const run = (t) => { now.mockReturnValue(t); const due = frames.splice(0); due.forEach((f) => f(t)); };
    act(() => { run(100); });
    expect(document.querySelectorAll('.cw-dock-dot')).toHaveLength(1);
    act(() => { run(5000); });
    expect(document.querySelectorAll('.cw-dock-dot')).toHaveLength(0);
    raf.mockRestore();
    now.mockRestore();
  });
});

// The action orb (the owner's design): the bear orb stays home; a smaller orb flies to the step, and to Anton's preview.
describe('the action orb in the widget', () => {
  it("main's aim shows it at the target; a preview flies it, never the bear orb; a stop hides it", () => {
    const mm = vi.spyOn(window, 'matchMedia').mockImplementation((q) => ({ matches: q.includes('reduce'), media: q, addEventListener: () => {}, removeEventListener: () => {} }));
    let send = () => {};
    control.onWidgetEvent.mockImplementation((cb) => { send = cb; return () => {}; });
    render(<ComputerWidget />);
    control.onWidgetEvent.mockImplementation(() => () => {});
    act(() => send({ kind: 'aim', stage: 'click', label: 'Bold', ms: 550, x: 120, y: 80 }));
    return vi.waitFor(() => expect(document.querySelector('.cw-action')?.getAttribute('data-action')).toBe('click')).then(() => {
      act(() => send({ kind: 'aim_end', how: 'stopped' }));
      expect(document.querySelector('.cw-action')).toBeNull();
      act(() => send({ kind: 'preview', x: 200, y: 90, label: 'Weekly numbers' }));
      return vi.waitFor(() => expect(document.querySelector('.cw-action-label')?.textContent).toBe('Weekly numbers'));
    }).then(() => {
      // The bear orb stayed home.
      expect(document.querySelector('.cw-shell').classList.contains('is-away')).toBe(false);
      mm.mockRestore();
    });
  });
});
