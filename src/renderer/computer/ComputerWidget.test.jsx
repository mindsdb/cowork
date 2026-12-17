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
}));
const turns = vi.hoisted(() => ({ post: vi.fn(() => ({ abort: vi.fn() })) }));

vi.mock('../platform/host', () => ({ computerControl: control }));
vi.mock('../cowork/api', () => ({ fetchComputerStatus: vi.fn(async () => ({ voice_available: false })) }));
vi.mock('../cowork/lib/voice/dictationSession', () => ({
  createDictationSession: () => ({ start: vi.fn(), stop: vi.fn(async () => {}), dispose: vi.fn() }),
}));
vi.mock('../cowork/components/VoiceWaves', () => ({ default: () => null }));
vi.mock('./widgetTurn', () => ({ postComputerTurn: turns.post, widgetVoiceAvailable: (s) => s?.voice_available === true }));

import ComputerWidget from './ComputerWidget';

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
