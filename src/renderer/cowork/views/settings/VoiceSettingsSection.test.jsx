import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import VoiceSettingsSection from './VoiceSettingsSection';
import { trackSettingsChanged } from '../../lib/analytics';
import { VOICES, getVoicePrefs, resetVoicePrefsForTests, setElevenLabsVoices, setVoicePrefs } from '../../lib/voice/voicePrefs';

vi.mock('../../lib/analytics', () => ({ trackSettingsChanged: vi.fn() }));

beforeEach(() => {
  vi.mocked(trackSettingsChanged).mockClear();
  window.localStorage.clear();
  resetVoicePrefsForTests();
});

describe('Settings > Voice', () => {
  it('turns the voice agent off at once, and hides the voice picker while off', async () => {
    render(<VoiceSettingsSection agentLabel="Anton" />);
    expect(screen.getByRole('combobox', { name: 'Voice' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('switch', { name: 'Voice agent' }));
    expect(getVoicePrefs().enabled).toBe(false);
    expect(screen.queryByRole('combobox', { name: 'Voice' })).not.toBeInTheDocument();
  });

  it('shows voice off and locked under zero data retention, keeping the saved choice', () => {
    render(<VoiceSettingsSection agentLabel="Anton" zdr />);
    const toggle = screen.getByRole('switch', { name: 'Voice agent' });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(toggle).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText('Off while zero data retention is on.')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Voice' })).not.toBeInTheDocument();
    expect(getVoicePrefs().enabled).toBe(true);
  });

  it("keeps voice locked without naming zero data retention when it couldn't be read", () => {
    render(<VoiceSettingsSection agentLabel="Anton" zdr zdrUnknown />);
    expect(screen.getByRole('switch', { name: 'Voice agent' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText('Unavailable right now. Try again in a moment.')).toBeInTheDocument();
    expect(screen.queryByText('Off while zero data retention is on.')).not.toBeInTheDocument();
  });
});

it('counts a changed voice setting by name, and not the voice already chosen', async () => {
  const user = userEvent.setup();
  render(<VoiceSettingsSection agentLabel="Anton" />);
  const pick = async (name) => {
    await user.click(screen.getByRole('combobox', { name: 'Voice' }));
    await user.click(await screen.findByRole('option', { name }));
  };
  const current = VOICES.find((v) => v.value === getVoicePrefs().voice);
  const other = VOICES.find((v) => v.value !== current.value);
  await pick(new RegExp(current.label));
  expect(trackSettingsChanged).not.toHaveBeenCalled();
  await pick(new RegExp(other.label));
  expect(trackSettingsChanged).toHaveBeenCalledExactlyOnceWith('agent', ['voice']);
  await user.click(screen.getByRole('switch', { name: 'Voice agent' }));
  expect(trackSettingsChanged).toHaveBeenLastCalledWith('agent', ['voiceAgent']);
});

describe('Settings > Voice, floating widgets (ENG-5836)', () => {
  it('on by default on the desktop; off keeps widgets in the app', async () => {
    render(<VoiceSettingsSection agentLabel="Anton" floating />);
    const toggle = screen.getByRole('switch', { name: 'Show widgets as floating windows' });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(getVoicePrefs().floatingWidgets).toBe(true);
    await userEvent.click(toggle);
    expect(getVoicePrefs().floatingWidgets).toBe(false);
    expect(trackSettingsChanged).toHaveBeenCalledWith('agent', ['floatingWidgets']);
  });

  it('not offered on the web (no desktop windows)', () => {
    render(<VoiceSettingsSection agentLabel="Anton" />);
    expect(screen.queryByRole('switch', { name: 'Show widgets as floating windows' })).not.toBeInTheDocument();
  });
});

// ENG-6109: with ElevenLabs voices listed, the voice is picked in two groups.
describe('Settings > Voice with ElevenLabs voices', () => {
  const listed = [
    { id: 'v-rachel', name: 'Rachel', previewUrl: 'http://127.0.0.1:26866/api/v1/audio/voices/v-rachel/sample' },
    { id: 'v-adam', name: 'Adam', previewUrl: '' },
  ];

  it('keeps the plain GPT-Live picker while none are listed', () => {
    setElevenLabsVoices([]);
    render(<VoiceSettingsSection agentLabel="Anton" />);
    expect(screen.queryByTestId('call-voice-picker')).toBeNull();
    expect(screen.getByRole('combobox', { name: 'Voice' })).toBeInTheDocument();
  });

  it('moves to ElevenLabs on the remembered voice, with its sample, and back to GPT-Live', async () => {
    const user = userEvent.setup();
    setElevenLabsVoices(listed, { id: 'v-adam', name: 'Adam' });
    render(<VoiceSettingsSection agentLabel="Anton" />);
    await user.click(screen.getByRole('button', { name: 'ElevenLabs' }));
    expect(getVoicePrefs().elevenlabs).toEqual({ id: 'v-adam', name: 'Adam' });
    expect(screen.getByText('Adam')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Voice' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'GPT-Live' }));
    expect(getVoicePrefs().elevenlabs).toBeNull();
    expect(screen.getByRole('combobox', { name: 'Voice' })).toBeInTheDocument();
  });

  it('offers the sample of a voice that has one', async () => {
    setElevenLabsVoices(listed);
    setVoicePrefs({ elevenlabs: { id: 'v-rachel', name: 'Rachel' } });
    render(<VoiceSettingsSection agentLabel="Anton" />);
    expect(screen.getByRole('button', { name: 'Play a sample of Rachel' })).toBeInTheDocument();
  });
});
