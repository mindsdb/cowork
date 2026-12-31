import { describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
const hostMock = vi.hoisted(() => ({ openExternal: vi.fn(), isMobileShell: false }));
vi.mock('../../platform/host', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, host: { ...actual.host, openExternal: hostMock.openExternal, get isMobileShell() { return hostMock.isMobileShell; } } };
});
import VoiceCallWindow, { callVoiceItems } from './VoiceCallWindow';
import { getVoicePrefs, resetVoicePrefsForTests, setElevenLabsVoices, setVoicePrefs } from '../lib/voice/voicePrefs';
import { HubUsageContext } from '../lib/hubUsageContext';

function call(over = {}) {
  return {
    phase: 'live', notice: '', captions: { user: '', agent: '', last: null }, agentSpeaking: false,
    working: false, micOn: true, start: vi.fn(), end: vi.fn(), hangUp: vi.fn(), toggleMic: vi.fn(), signOff: vi.fn(), dismiss: vi.fn(),
    ...over,
  };
}

describe('the voice call card', () => {
  it('is not there without a call', () => {
    render(<VoiceCallWindow call={call({ phase: 'idle' })} />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows what Anton is doing without the transcript, and mutes and ends like the composer', async () => {
    const c = call({ working: true, captions: { user: 'Book a hotel', agent: 'On it.', last: 'agent' } });
    render(<VoiceCallWindow call={c} agentLabel="Anton" />);
    expect(screen.getByText('Working on it…')).toBeInTheDocument();
    expect(screen.queryByText('On it.')).not.toBeInTheDocument();
    expect(screen.queryByText('Book a hotel')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Mute and end the call' }));
    expect(c.signOff).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'End call' })).toHaveClass('voice-call__x');
    expect(screen.queryByRole('button', { name: 'Hang up' })).not.toBeInTheDocument();
  });

  it("shows a long answer's whole for its reading time, a read's items for about 8 s, and a newer one at once", () => {
    vi.useFakeTimers();
    try {
      const { rerender } = render(<VoiceCallWindow call={call()} detail="The rest of a long answer." />);
      expect(screen.getByText('The rest of a long answer.')).toBeInTheDocument();
      act(() => { vi.advanceTimersByTime(6_100); });
      expect(screen.queryByText('The rest of a long answer.')).not.toBeInTheDocument();
      rerender(<VoiceCallWindow call={call()} detail={'Sam: Lunch at noon?\nAna: Invoice overdue'} detailRead />);
      expect(screen.getByText(/Lunch at noon/)).toBeInTheDocument();
      act(() => { vi.advanceTimersByTime(7_900); });
      expect(screen.getByText(/Lunch at noon/)).toBeInTheDocument();
      rerender(<VoiceCallWindow call={call()} detail="A newer answer." />);
      expect(screen.queryByText(/Lunch at noon/)).not.toBeInTheDocument();
      expect(screen.getByText('A newer answer.')).toBeInTheDocument();
      rerender(<VoiceCallWindow call={call()} detail={'Sam: Lunch at noon?\nAna: Invoice overdue'} detailRead />);
      act(() => { vi.advanceTimersByTime(8_100); });
      expect(screen.queryByText(/Lunch at noon/)).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('says why a call ended and closes', async () => {
    const c = call({ phase: 'ended', notice: "Voice calls aren't available on this deployment." });
    render(<VoiceCallWindow call={c} />);
    expect(screen.getByText("Voice calls aren't available on this deployment.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(c.dismiss).toHaveBeenCalled();
  });

  it('ends the call from its close button, and docks in the sidebar', async () => {
    const c = call();
    const { rerender } = render(<VoiceCallWindow call={c} />);
    await userEvent.click(screen.getByRole('button', { name: 'End call' }));
    expect(c.hangUp).toHaveBeenCalled();

    rerender(<VoiceCallWindow call={c} docked />);
    expect(screen.getByRole('dialog')).toHaveClass('voice-call--docked');
  });
});

describe('the voice call card, signing off and voices', () => {
  it('fading out, it is out of reach of focus as well as hidden', () => {
    render(<VoiceCallWindow call={call({ lingering: true })} />);
    const card = document.querySelector('.voice-call');
    expect(card).toHaveClass('is-lingering');
    expect(card).toHaveAttribute('aria-hidden', 'true');
    expect(card).toHaveAttribute('inert');
  });

  it('folds away while it signs off', () => {
    render(<VoiceCallWindow call={call({ micOn: false, closing: true })} />);
    expect(screen.getByRole('dialog')).toHaveClass('is-closing');
    expect(screen.getByText('Talk soon')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mute and end the call' })).toBeDisabled();
  });

  it('names the voice by the chevron, and says which one a preview tries', () => {
    render(<VoiceCallWindow call={call({ previewing: true, micOn: false })} />);
    expect(screen.getByRole('button', { name: /^Voice: / })).toBeInTheDocument();
    expect(screen.getByText(/^Trying /)).toBeInTheDocument();
  });
});

describe('the voice call card while it connects', () => {
  it('is one line with no waves until the session is live', async () => {
    const c = call({ phase: 'starting', meters: { current: {} } });
    const { container } = render(<VoiceCallWindow call={c} />);
    expect(screen.getByText('Connecting voice…')).toBeInTheDocument();
    expect(container.querySelector('canvas')).toBeNull();
    expect(screen.queryByRole('button', { name: /Mute/ })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'End call' }));
    expect(c.hangUp).toHaveBeenCalled();
  });
});

describe('a call refused for want of credits (ENG-4923)', () => {
  it('offers to add credits, opening the console', async () => {
    render(<VoiceCallWindow call={call({ phase: 'ended', notice: 'You need to add credits to your account to use voice mode.', needsCredits: true })} />);
    expect(screen.getByText('You need to add credits to your account to use voice mode.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Add credits' }));
    expect(hostMock.openExternal).toHaveBeenCalledWith(expect.stringContaining('billing'));
  });

  it('asks a member who cannot add funds to get an admin to, with no Add credits', () => {
    render(
      <HubUsageContext.Provider value={{ usage: { reachable: true, isBillingOwner: false, walletCanConsume: false } }}>
        <VoiceCallWindow call={call({ phase: 'ended', notice: 'You need to add credits to your account to use voice mode.', needsCredits: true })} />
      </HubUsageContext.Provider>,
    );
    expect(screen.getByText('Voice mode needs credits on your account.')).toBeInTheDocument();
    expect(screen.queryByText(/You need to add credits/)).toBeNull();
    expect(screen.getByText('Ask an admin of your organization to add funds.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add credits' })).toBeNull();
  });

  it('says so without a link inside the mobile app', () => {
    hostMock.isMobileShell = true;
    render(<VoiceCallWindow call={call({ phase: 'ended', notice: 'Voice mode needs credits on your account.', needsCredits: true })} />);
    expect(screen.queryByRole('button', { name: 'Add credits' })).toBeNull();
    hostMock.isMobileShell = false;
  });
});


describe('the voice call card: stop, activity and updates (ENG-5766)', () => {
  it('shows a Stop that hangs up at once while the call listens', async () => {
    const c = call();
    render(<VoiceCallWindow call={c} />);
    expect(screen.getByText('Listening')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Stop listening and end the call' }));
    expect(c.hangUp).toHaveBeenCalled();
  });

  it('has no Stop once the microphone is off', () => {
    render(<VoiceCallWindow call={call({ micOn: false })} />);
    expect(screen.queryByRole('button', { name: 'Stop listening and end the call' })).not.toBeInTheDocument();
  });

  it('faded out but still listening, keeps Listening and Stop in sight and in reach', async () => {
    const c = call({ lingering: true });
    render(<VoiceCallWindow call={c} />);
    const pill = screen.getByRole('status');
    expect(pill).toHaveTextContent('Listening');
    expect(pill.closest('[inert]')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Stop listening and end the call' }));
    expect(c.hangUp).toHaveBeenCalled();
  });

  it("shows the call's current step, and a tap asks for a spoken update", async () => {
    const c = call({ giveUpdate: vi.fn(() => true) });
    const { rerender } = render(<VoiceCallWindow call={c} activity={{ step: 'Opening booking.com', request: 'Book a hotel', count: 1 }} />);
    expect(screen.getByText('Now: Opening booking.com')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Now: Opening booking.com/ }));
    expect(c.giveUpdate).toHaveBeenCalled();
    rerender(<VoiceCallWindow call={c} activity={{ step: '', request: 'Book a hotel', count: 1 }} />);
    expect(screen.getByText('On it: Book a hotel')).toBeInTheDocument();
  });
});

// ENG-6109: ElevenLabs voices beside GPT-Live's, and the quiet line after a fallback.
describe('the call card with ElevenLabs voices', () => {
  const t = (key) => key;
  it('lists GPT-Live voices alone while none are listed', () => {
    resetVoicePrefsForTests();
    const items = callVoiceItems({ prefs: getVoicePrefs(), eleven: { voices: [], remembered: null }, t, onMore: vi.fn() });
    expect(items[0]).toEqual({ heading: 'voiceCall.voice' });
    expect(items.some((i) => String(i.key || '').startsWith('el:'))).toBe(false);
  });

  it('adds the ElevenLabs group, the picked and remembered voices first, and More voices', () => {
    window.localStorage.clear();
    resetVoicePrefsForTests();
    const voices = Array.from({ length: 10 }, (_, i) => ({ id: `v${i}`, name: `Voice ${i}` }));
    setElevenLabsVoices(voices, { id: 'v7', name: 'Voice 7' });
    setVoicePrefs({ elevenlabs: { id: 'v9', name: 'Voice 9' } });
    const onMore = vi.fn();
    const items = callVoiceItems({ prefs: getVoicePrefs(), eleven: { voices, remembered: { id: 'v7' } }, t, onMore });
    const eleven = items.filter((i) => String(i.key || '').startsWith('el:v'));
    expect(eleven.map((i) => i.key).slice(0, 2)).toEqual(['el:v9', 'el:v7']);
    expect(eleven).toHaveLength(6);
    expect(eleven[0].aria['aria-checked']).toBe(true);
    // A GPT-Live voice shows unchecked while an ElevenLabs voice speaks, and picking one clears it.
    const marin = items.find((i) => i.key === 'marin');
    expect(marin.aria['aria-checked']).toBe(false);
    marin.onClick();
    expect(getVoicePrefs().elevenlabs).toBeNull();
    items.find((i) => i.key === 'el:more').onClick();
    expect(onMore).toHaveBeenCalled();
  });

  it('shows the quiet line when the call fell back to a GPT-Live voice', () => {
    render(<VoiceCallWindow call={call({ relayNote: 'This call continues in a GPT-Live voice.' })} />);
    expect(screen.getByRole('status')).toHaveTextContent('continues in a GPT-Live voice');
  });
});
