import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import AskUserCard from './AskUserCard';
import { __resetVoiceLibraryForTests, setVoiceoverSaver } from '../lib/voiceLibrary';

const fetchVoices = vi.fn(async () => [
  { id: 'v-rachel', name: 'Rachel', previewUrl: 'http://127.0.0.1:26866/api/v1/audio/voices/v-rachel/sample' },
  { id: 'v-adam', name: 'Adam', previewUrl: '' },
]);
vi.mock('../lib/voiceLibrary', async (importOriginal) => ({
  ...(await importOriginal()),
  fetchVoices: (...args) => fetchVoices(...args),
}));

// The row form and the voice card (ENG-6108): layouts drawn from the option
// values alone, so a card the agent names by row reads as one-tap rows.

const submitAnswer = vi.fn(async () => ({ accepted: true }));
vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, submitAnswer: (...args) => submitAnswer(...args) };
});

const promo = (over = {}) => ({
  id: 'question-ask:2',
  badge: 'AskUser',
  status: 'in_progress',
  data: {
    question_id: 'ask:2',
    prompt: 'How should the Acme video be?',
    select: 'many',
    allow_custom: true,
    options: [
      { value: 'length:30', label: '30s' },
      { value: 'length:15', label: '15s' },
      { value: 'look:brand', label: "Acme's style" },
      { value: 'look:bold', label: 'Bold' },
      { value: 'shape:16:9', label: '16:9' },
      { value: 'shape:9:16', label: '9:16' },
      { value: 'sound:music', label: 'Music' },
      { value: 'sound:voice', label: 'Voice-over' },
      { value: 'more:music:generated', label: 'Generated' },
      { value: 'more:music:simple', label: 'Simple tune' },
    ],
    answer: null,
    ...over,
  },
});

const renderCard = (step, props = {}) => render(
  <AskUserCard step={step} conversationId="conv-1" onAnswered={vi.fn()} {...props} />,
);

beforeEach(() => submitAnswer.mockClear());
afterEach(() => __resetVoiceLibraryForTests());

describe('the row form', () => {
  it('draws a row per name, each starting on its first option, and sends every pick', async () => {
    const user = userEvent.setup();
    renderCard(promo());
    expect(screen.getByRole('group', { name: 'Length' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Look' })).toBeInTheDocument();
    // Shape and Sound take several.
    expect(screen.getByRole('group', { name: 'Shape (choose one or more)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '30s' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '15s' })).toHaveAttribute('aria-pressed', 'false');

    await user.click(screen.getByRole('button', { name: '15s' }));
    await user.click(screen.getByRole('button', { name: '9:16' }));
    await user.click(screen.getByRole('button', { name: 'Send' }));

    expect(submitAnswer).toHaveBeenCalledWith('conv-1', 'ask:2', {
      values: ['length:15', 'look:brand', 'shape:16:9', 'shape:9:16', 'sound:music', 'more:music:generated'],
    });
  });

  it('keeps one choice per row, and at least one in a row that takes several', async () => {
    const user = userEvent.setup();
    renderCard(promo());
    await user.click(screen.getByRole('button', { name: 'Bold' }));
    expect(screen.getByRole('button', { name: "Acme's style" })).toHaveAttribute('aria-pressed', 'false');
    // The only shape picked can't be taken away.
    await user.click(screen.getByRole('button', { name: '16:9' }));
    expect(screen.getByRole('button', { name: '16:9' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('keeps secondary rows behind More options', async () => {
    const user = userEvent.setup();
    renderCard(promo());
    expect(screen.queryByRole('button', { name: 'Generated' })).toBeNull();
    await user.click(screen.getByRole('button', { name: /More options/ }));
    expect(screen.getByRole('group', { name: 'Music' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /More options/ })).toBeNull();
  });

  it('draws a card whose values are not named by row as the list', () => {
    renderCard(promo({ options: [{ value: 'pg', label: 'postgres' }, { value: 'my', label: 'mysql' }] }));
    expect(screen.queryByRole('group', { name: 'Length' })).toBeNull();
    expect(screen.getByRole('button', { name: 'postgres' })).toBeInTheDocument();
  });

  it('shows what was picked once answered, every control settled', () => {
    renderCard(promo({ answer: { status: 'answered', values: ['length:15', 'look:bold', 'shape:16:9', 'sound:voice'] } }));
    expect(screen.getByRole('button', { name: '15s' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '15s' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
  });
});

const voiceStep = (over = {}) => ({
  id: 'question-ask:3',
  badge: 'AskUser',
  status: 'in_progress',
  data: {
    question_id: 'ask:3',
    prompt: 'Which voice?',
    select: 'one',
    allow_custom: true,
    options: [
      { value: 'voice:v-rachel', label: 'Rachel', detail: 'warm · confident' },
      { value: 'voice:v-adam', label: 'Adam', detail: 'calm · authoritative' },
    ],
    answer: null,
    ...over,
  },
});

describe('the voice card', () => {
  it('starts on the first voice, sends the pick and saves it as the default', async () => {
    const user = userEvent.setup();
    const saver = vi.fn(async () => {});
    setVoiceoverSaver(saver);
    renderCard(voiceStep());
    const radios = within(screen.getByRole('radiogroup', { name: 'Which voice?' })).getAllByRole('radio');
    expect(radios[0]).toHaveAttribute('aria-checked', 'true');

    await user.click(screen.getByRole('radio', { name: /Adam/ }));
    await user.click(screen.getByRole('button', { name: 'Use Adam' }));

    expect(submitAnswer).toHaveBeenCalledWith('conv-1', 'ask:3', { values: ['voice:v-adam'] });
    expect(saver).toHaveBeenCalledWith({ voiceoverVoiceId: 'v-adam', voiceoverVoiceName: 'Adam' });
  });

  it("plays the server's sample of a voice the list has one for, and offers none for the rest", async () => {
    renderCard(voiceStep());
    expect(await screen.findByRole('button', { name: 'Play a sample of Rachel' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Play a sample of Adam' })).toBeNull();
  });

  it('offers More voices only when a voice off the card can answer it', () => {
    const { unmount } = renderCard(voiceStep());
    expect(screen.getByRole('button', { name: /More voices/ })).toBeInTheDocument();
    unmount();
    renderCard(voiceStep({ allow_custom: false }));
    expect(screen.queryByRole('button', { name: /More voices/ })).toBeNull();
  });
});

// Anton's option cap is 20 (the full promo intake is 16–18): every option shows, in rows or in the list.
describe('a long card', () => {
  const values = [
    'length:15', 'length:30', 'length:60', 'look:brand', 'look:bold', 'look:minimal',
    'shape:16:9', 'shape:9:16', 'shape:1:1', 'sound:music', 'sound:voice', 'sound:none',
    'music:generated', 'music:simple', 'more:pace:calm', 'more:pace:fast', 'more:quality:draft', 'more:quality:final',
  ];

  it('draws an 18-option intake as rows, all of them once More options is open', async () => {
    const user = userEvent.setup();
    renderCard(promo({ options: values.map((value) => ({ value, label: value.split(':').slice(-1)[0] })) }));
    expect(screen.getAllByRole('group').filter((g) => g.getAttribute('aria-label'))).toHaveLength(5);
    await user.click(screen.getByRole('button', { name: /More options/ }));
    expect(screen.getAllByRole('group').filter((g) => g.getAttribute('aria-label'))).toHaveLength(7);
    expect(screen.getByRole('button', { name: 'final' })).toBeInTheDocument();
  });

  it('lists 20 plain options, every one of them', () => {
    renderCard(promo({ select: 'many', options: Array.from({ length: 20 }, (_, i) => ({ value: `opt ${i}`, label: `Option ${i}` })) }));
    expect(screen.getByRole('button', { name: 'Option 0' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Option 19' })).toBeInTheDocument();
  });
});
