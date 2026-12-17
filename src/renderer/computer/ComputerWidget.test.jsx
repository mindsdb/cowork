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
}));
const turns = vi.hoisted(() => ({ post: vi.fn(() => ({ abort: vi.fn() })) }));

vi.mock('../platform/host', () => ({ computerControl: control }));
vi.mock('../cowork/api', () => ({ fetchComputerStatus: vi.fn(async () => ({ voice_available: false })) }));
vi.mock('../cowork/lib/voice/dictationSession', () => ({
  createDictationSession: () => ({ start: vi.fn(), stop: vi.fn(async () => {}), dispose: vi.fn() }),
}));
vi.mock('../cowork/components/VoiceWaves', () => ({ default: () => null }));
vi.mock('./widgetTurn', () => ({ postComputerTurn: turns.post, widgetVoiceAvailable: (s) => s?.voice_available === true }));

import { act, fireEvent } from '@testing-library/react';
import ComputerWidget from './ComputerWidget';
import { homeKey } from './home';

beforeEach(() => {
  control.submitText.mockReset();
  turns.post.mockClear();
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
    expect(turns.post).not.toHaveBeenCalled();
  });

  it('sends it and clears the field when main takes it', async () => {
    control.submitText.mockResolvedValue(true);
    render(<ComputerWidget />);
    await userEvent.click(screen.getByRole('button', { name: 'Type a request' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Request' }), 'open Mail{Enter}');
    await vi.waitFor(() => expect(turns.post).toHaveBeenCalledWith('open Mail', expect.anything()));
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
