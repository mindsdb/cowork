import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const desktop = {
  supported: true, enabled: true, helper: 'ready', shortcut: 'ctrl+space', talk: 'hotkey', registered: true, reason: null, stopControls: false,
  permissions: { screen: true, accessibility: false, microphone: true },
};

vi.mock('../../../platform/host', () => ({
  host: {
    supportsComputerControl: true,
    computerOs: vi.fn(() => 'darwin'),
    computerCapabilities: () => ['open_app', 'show_cowork'],
    // Main keeps the Ask before switches: it answers its own (the defaults here) and takes each change.
    computerSetting: vi.fn(async (op, args) => {
      if (op === 'ask_before') return { ask: { delete: true, buy: false, send: true } };
      if (op === 'set_ask_before') return { ask: args?.ask };
      return { on: op.startsWith('set_') ? args?.on === true : false };
    }),
    computerControl: {
      getStatus: vi.fn(async () => desktop),
      onStatus: vi.fn(() => () => {}),
      openPrivacy: vi.fn(async () => {}),
      requestPermission: vi.fn(async () => desktop),
      setShortcut: vi.fn(async (shortcut) => ({ ...desktop, shortcut })),
    },
  },
}));
vi.mock('../../api', () => ({ fetchComputerStatus: vi.fn() }));

import ComputerSettingsSection, { ComputerHelperNotBuilt, PermissionState, RECHECK_MS, RECHECK_TRIES, allReady } from './ComputerSettingsSection';
import { getAskBefore, resetAskBeforeForTests } from '../../lib/voice/computerAskPrefs';
import { resetComputerSwitchesForTests } from '../../lib/voice/computerSwitches';
import { host } from '../../../platform/host';
import { fetchComputerStatus } from '../../api';

beforeEach(() => {
  vi.mocked(fetchComputerStatus).mockResolvedValue({ available: true, enabled: true, reason: null, decisions_model: 'mindshub', voice_available: true });
  vi.mocked(host.computerControl.openPrivacy).mockClear();
  vi.mocked(host.computerControl.requestPermission).mockClear();
  window.localStorage.removeItem('cowork.computerAskBefore');
  resetAskBeforeForTests();
  window.localStorage.removeItem('cowork.computerShowOrb');
  window.localStorage.removeItem('cowork.computerAskAntonScreen');
  resetComputerSwitchesForTests();
});

const onSettings = { computerControlEnabled: true, planningProvider: 'minds_cloud' };

describe('Settings > Computer control', () => {
  it('is off by default, and turning it on sets computer_control_enabled', async () => {
    const setSetting = vi.fn();
    render(<ComputerSettingsSection settings={{}} setSetting={setSetting} providerName="MindsHub" />);
    const toggle = screen.getByRole('switch', { name: 'Talk to your Mac' });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(screen.queryByText('Screen Recording')).not.toBeInTheDocument();
    await userEvent.click(toggle);
    expect(setSetting).toHaveBeenCalledWith('computerControlEnabled', true);
  });

  it('asks before deleting and sending by default, and each switch saves at once, to main and on this device', async () => {
    render(<ComputerSettingsSection settings={onSettings} setSetting={vi.fn()} providerName="MindsHub" agentLabel="Anton" />);
    expect(screen.getByText('Ask before')).toBeInTheDocument();
    expect(screen.getByText(/Anton clicks and types without asking/)).toBeInTheDocument();
    const del = screen.getByRole('switch', { name: 'Deleting something' });
    const buy = screen.getByRole('switch', { name: 'Buying or paying' });
    const send = screen.getByRole('switch', { name: 'Sending, posting or calling' });
    expect([del, buy, send].map((s) => s.getAttribute('aria-checked'))).toEqual(['true', 'false', 'true']);
    await userEvent.click(buy);
    await userEvent.click(send);
    await userEvent.click(del);
    expect(getAskBefore()).toEqual({ delete: false, buy: true, send: false });
    expect(JSON.parse(window.localStorage.getItem('cowork.computerAskBefore'))).toEqual({ delete: false, buy: true, send: false });
    expect(host.computerSetting).toHaveBeenLastCalledWith('set_ask_before', { ask: { delete: false, buy: true, send: false } });
    expect(del).toHaveAttribute('aria-checked', 'false');
    expect(buy).toHaveAttribute('aria-checked', 'true');
  });

  // Main not answering yet (or Computer control's status not known): this device's copy shows, a change sends only the
  // switch changed (an old send:false here never overwrites main's), and main is asked again until it answers.
  it('before main answers, a change sends only that switch; main is read again once it answers', async () => {
    window.localStorage.setItem('cowork.computerAskBefore', JSON.stringify({ delete: true, buy: false, send: false }));
    let fail = () => {};
    vi.mocked(host.computerSetting).mockImplementationOnce(() => new Promise((_ok, no) => { fail = () => no(new Error('not yet')); }));
    render(<ComputerSettingsSection settings={onSettings} setSetting={vi.fn()} providerName="MindsHub" agentLabel="Anton" />);
    const buy = screen.getByRole('switch', { name: 'Buying or paying' });
    await userEvent.click(buy);
    expect(host.computerSetting).toHaveBeenLastCalledWith('set_ask_before', { ask: { buy: true } });
    // That read fails; the next one reaches main, whose switches win.
    await act(async () => { fail(); await Promise.resolve(); });
    await act(async () => { getAskBefore(); await Promise.resolve(); });
    await vi.waitFor(() => expect(getAskBefore()).toEqual({ delete: true, buy: false, send: true }));
  });

  // The action orb: off by default (the owner: "hide the cursor/orb"); the switch turns it on, saved to main at once.
  it('hides the orb while acting by default; turning it on saves at once, to main and on this device', async () => {
    render(<ComputerSettingsSection settings={onSettings} setSetting={vi.fn()} providerName="MindsHub" agentLabel="Anton" />);
    const orb = screen.getByRole('switch', { name: 'Show the orb while acting' });
    expect(orb).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByText(/While Anton uses your computer by voice, a small orb flies/)).toBeInTheDocument();
    await userEvent.click(orb);
    expect(orb).toHaveAttribute('aria-checked', 'true');
    expect(host.computerSetting).toHaveBeenLastCalledWith('set_show_orb', { on: true });
    expect(window.localStorage.getItem('cowork.computerShowOrb')).toBe('on');
    await userEvent.click(orb);
    expect(host.computerSetting).toHaveBeenLastCalledWith('set_show_orb', { on: false });
    expect(window.localStorage.getItem('cowork.computerShowOrb')).toBe('off');
  });

  // The owner's decision: Anton's desktop work takes the screen once the person is quiet, without asking, unless this is on.
  it('"Ask before Anton uses the screen" is off by default; turning it on saves at once, to main and on this device', async () => {
    render(<ComputerSettingsSection settings={onSettings} setSetting={vi.fn()} providerName="MindsHub" agentLabel="Anton" />);
    const ask = screen.getByRole('switch', { name: 'Ask before Anton uses the screen' });
    expect(ask).toHaveAttribute('aria-checked', 'false');
    await userEvent.click(ask);
    expect(ask).toHaveAttribute('aria-checked', 'true');
    expect(host.computerSetting).toHaveBeenLastCalledWith('set_ask_anton_screen', { on: true });
    expect(window.localStorage.getItem('cowork.computerAskAntonScreen')).toBe('on');
    await userEvent.click(ask);
    expect(host.computerSetting).toHaveBeenLastCalledWith('set_ask_anton_screen', { on: false });
  });

  it('hides "Ask before" while computer control is off', () => {
    render(<ComputerSettingsSection settings={{}} setSetting={vi.fn()} providerName="MindsHub" />);
    expect(screen.queryByText('Ask before')).not.toBeInTheDocument();
  });

  it('lists each permission with its state and a link to System Settings', async () => {
    render(<ComputerSettingsSection settings={onSettings} setSetting={vi.fn()} providerName="MindsHub" />);
    expect(await screen.findAllByText('Allowed')).toHaveLength(2);
    expect(screen.getByText('Not allowed')).toBeInTheDocument();
    expect(screen.getByText('Screen Recording')).toBeInTheDocument();
    expect(screen.getByText('Accessibility')).toBeInTheDocument();
    expect(screen.getByText('Microphone')).toBeInTheDocument();
    expect(screen.getByText(/macOS may ask you to quit and reopen/)).toBeInTheDocument();
    const links = screen.getAllByRole('button', { name: 'Open System Settings' });
    // Only what isn't allowed: Accessibility, and the stop controls while they aren't ready.
    expect(links).toHaveLength(2);
    expect(screen.getByText('Stop controls (Esc twice)')).toBeInTheDocument();
    expect(screen.getByText('Not ready')).toBeInTheDocument();
    await userEvent.click(links[0]);
    expect(host.computerControl.requestPermission).toHaveBeenCalledWith('accessibility');
    expect(host.computerControl.openPrivacy).toHaveBeenCalledWith('accessibility');
  });

  describe('reading the permissions (owner retest)', () => {
    const allowed = { ...desktop, stopControls: true, permissions: { screen: true, accessibility: true, microphone: true } };
    const getStatus = () => vi.mocked(host.computerControl.getStatus);
    beforeEach(() => getStatus().mockReset());

    it('reads them the moment the switch turns on, before Save', async () => {
      getStatus().mockResolvedValue(allowed);
      const setSetting = vi.fn();
      const { rerender } = render(<ComputerSettingsSection settings={{}} setSetting={setSetting} providerName="MindsHub" />);
      await vi.waitFor(() => expect(getStatus()).toHaveBeenCalledTimes(1));
      await userEvent.click(screen.getByRole('switch', { name: 'Talk to your Mac' }));
      expect(setSetting).toHaveBeenCalledWith('computerControlEnabled', true);
      expect(getStatus()).toHaveBeenCalledTimes(2);
      rerender(<ComputerSettingsSection settings={onSettings} setSetting={setSetting} providerName="MindsHub" />);
      expect(await screen.findAllByText('Allowed')).toHaveLength(3);
      expect(screen.getByText('Ready')).toBeInTheDocument();
      expect(screen.queryByText('Not allowed')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Open System Settings' })).not.toBeInTheDocument();
    });

    it('shows "Checking…" until the first read, never a yellow "Not allowed"', async () => {
      let answer = () => {};
      getStatus().mockResolvedValue(allowed).mockImplementationOnce(() => new Promise((resolve) => { answer = () => resolve(allowed); }));
      render(<ComputerSettingsSection settings={onSettings} setSetting={vi.fn()} providerName="MindsHub" />);
      expect(screen.getAllByText('Checking…')).toHaveLength(4);
      expect(screen.queryByText('Not allowed')).not.toBeInTheDocument();
      expect(screen.queryByText('Not ready')).not.toBeInTheDocument();
      await act(async () => { answer(); });
      expect(screen.getAllByText('Allowed')).toHaveLength(3);
      expect(screen.queryByText('Checking…')).not.toBeInTheDocument();
    });

    it('reads again when the window comes back from System Settings', async () => {
      getStatus().mockResolvedValue(desktop);
      render(<ComputerSettingsSection settings={onSettings} setSetting={vi.fn()} providerName="MindsHub" />);
      expect(await screen.findByText('Not allowed')).toBeInTheDocument();
      getStatus().mockResolvedValue(allowed);
      await act(async () => { window.dispatchEvent(new Event('focus')); });
      expect(await screen.findAllByText('Allowed')).toHaveLength(3);
    });

    it('stops polling after RECHECK_TRIES reads that never got there (each runs the probe)', async () => {
      vi.useFakeTimers();
      try {
        getStatus().mockResolvedValue(desktop);
        render(<ComputerSettingsSection settings={onSettings} setSetting={vi.fn()} providerName="MindsHub" />);
        await act(async () => { await vi.advanceTimersByTimeAsync(0); });
        const first = getStatus().mock.calls.length;
        await act(async () => { await vi.advanceTimersByTimeAsync(RECHECK_MS * (RECHECK_TRIES + 10)); });
        expect(getStatus().mock.calls.length).toBe(first + RECHECK_TRIES);
      } finally {
        vi.useRealTimers();
      }
    });

    it('reads every 2 s while a row is not ready, and stops once all are (or the section closes)', async () => {
      vi.useFakeTimers();
      try {
        getStatus().mockResolvedValue(desktop);
        const { unmount } = render(<ComputerSettingsSection settings={onSettings} setSetting={vi.fn()} providerName="MindsHub" />);
        await act(async () => { await vi.advanceTimersByTimeAsync(0); });
        const first = getStatus().mock.calls.length;
        await act(async () => { await vi.advanceTimersByTimeAsync(RECHECK_MS * 2); });
        expect(getStatus().mock.calls.length).toBe(first + 2);
        getStatus().mockResolvedValue(allowed);
        await act(async () => { await vi.advanceTimersByTimeAsync(RECHECK_MS); });
        const settled = getStatus().mock.calls.length;
        await act(async () => { await vi.advanceTimersByTimeAsync(RECHECK_MS * 5); });
        expect(getStatus().mock.calls.length).toBe(settled);
        // Not ready again, then closed: no more reads.
        getStatus().mockResolvedValue(desktop);
        await act(async () => { window.dispatchEvent(new Event('focus')); await vi.advanceTimersByTimeAsync(0); });
        unmount();
        const closed = getStatus().mock.calls.length;
        await act(async () => { await vi.advanceTimersByTimeAsync(RECHECK_MS * 5); });
        expect(getStatus().mock.calls.length).toBe(closed);
      } finally {
        vi.useRealTimers();
      }
    });

    it('"Check again" beside a not-ready pill reads every row at once, with a brief spinner', async () => {
      getStatus().mockResolvedValue(desktop);
      render(<ComputerSettingsSection settings={onSettings} setSetting={vi.fn()} providerName="MindsHub" />);
      expect(await screen.findByText('Not allowed')).toBeInTheDocument();
      const buttons = screen.getAllByRole('button', { name: 'Check again' });
      // One beside each row that isn't ready: Accessibility and the stop controls.
      expect(buttons).toHaveLength(2);
      getStatus().mockResolvedValue(allowed);
      const before = getStatus().mock.calls.length;
      await userEvent.click(buttons[0]);
      expect(getStatus().mock.calls.length).toBe(before + 1);
      expect(await screen.findAllByText('Allowed')).toHaveLength(3);
      expect(screen.getByText('Ready')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Check again' })).not.toBeInTheDocument();
    });

    it('the first read is a neutral pill, never the warning one: nothing flashes yellow before an answer', () => {
      render(<PermissionState pending okLabel="Allowed" notLabel="Not allowed" />);
      const pill = screen.getByText('Checking…');
      expect(pill.className).toContain('bg-surface-2');
      expect(pill.className).not.toMatch(/warning/);
      expect(screen.queryByRole('button', { name: 'Check again' })).not.toBeInTheDocument();
    });

    it('keeps one status column: the refresh slot is kept on an allowed row, and the spinner is drawn at full strength, not as a disabled button', () => {
      const { rerender } = render(<PermissionState ok okLabel="Allowed" notLabel="Not allowed" />);
      // The slot is there with nothing in it, so the next column lines up with the other rows.
      expect(screen.getByTestId('permission-state').children).toHaveLength(2);
      expect(screen.queryByRole('button')).not.toBeInTheDocument();
      rerender(<PermissionState ok={false} okLabel="Allowed" notLabel="Not allowed" rechecking onCheckAgain={vi.fn()} />);
      const spinning = screen.getByRole('status', { name: 'Checking…' });
      expect(spinning.closest('button')).toBeNull();
      expect(spinning.className).toContain('text-ink-3');
      expect(screen.queryByRole('button', { name: 'Check again' })).not.toBeInTheDocument();
      rerender(<PermissionState ok={false} okLabel="Allowed" notLabel="Not allowed" rechecking={false} onCheckAgain={vi.fn()} />);
      expect(screen.getByRole('button', { name: 'Check again' })).not.toBeDisabled();
    });

    it('is all ready only with every permission and the stop controls', () => {
      expect(allReady(null)).toBe(false);
      expect(allReady(allowed)).toBe(true);
      expect(allReady({ ...allowed, stopControls: false })).toBe(false);
      expect(allReady(desktop)).toBe(false);
      // The microphone is the call's: what acting needs is ready without it.
      expect(allReady({ ...allowed, permissions: { ...allowed.permissions, microphone: false } })).toBe(true);
    });
  });

  it('says what is sent and to whom, with the provider and the safety checks', async () => {
    render(<ComputerSettingsSection settings={onSettings} setSetting={vi.fn()} providerName="Anthropic" />);
    expect(screen.getByText('What is sent and to whom')).toBeInTheDocument();
    expect(screen.getByText('Screen and accessibility text go to your model provider (Anthropic).')).toBeInTheDocument();
    expect(await screen.findByText("Safety checks use MindsHub's Jev. By default deleting something and sending, posting or calling ask you first; change this under Ask before.")).toBeInTheDocument();
    expect(screen.getByText(/password fields blacked out/)).toBeInTheDocument();
  });

  it('says no model checks, and that deleting alone asks by default, when there is no decision model', async () => {
    vi.mocked(fetchComputerStatus).mockResolvedValue({ decisions_model: null, voice_available: false, voice_reason: 'provider_unsupported' });
    render(<ComputerSettingsSection settings={{ ...onSettings, planningProvider: 'anthropic' }} setSetting={vi.fn()} providerName="Anthropic" />);
    expect(await screen.findByText('Safety checks use no model. By default deleting something and sending, posting or calling ask you first; change this under Ask before.')).toBeInTheDocument();
    expect(screen.getByText('Voice needs MindsHub as your model provider; you can still type.')).toBeInTheDocument();
  });

  it('is off and locked under zero data retention', () => {
    render(<ComputerSettingsSection settings={onSettings} setSetting={vi.fn()} zdr />);
    const toggle = screen.getByRole('switch', { name: 'Talk to your Mac' });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(toggle).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText('Off while zero data retention is on.')).toBeInTheDocument();
    expect(screen.queryByText('Screen Recording')).not.toBeInTheDocument();
  });

  it.each([
    ['agent_unsupported', "The agent in this version of Cowork can't control your Mac yet. Update Cowork to use this."],
    ['org_disabled', 'Your organization turned computer control off.'],
    // The server's (ENG-5822): a platform it doesn't know; a Windows bridge with an agent too old for it.
    ['unsupported_platform', "This computer isn't supported yet."],
    ['agent_unsupported_platform', 'Update Cowork to use Talk to your PC.'],
  ])('says why the server keeps it off: %s', async (reason, line) => {
    vi.mocked(fetchComputerStatus).mockResolvedValue({ available: false, enabled: true, reason, voice_available: false });
    render(<ComputerSettingsSection settings={onSettings} setSetting={vi.fn()} />);
    expect(await screen.findByText(line)).toBeInTheDocument();
    if (reason !== 'agent_unsupported' && reason !== 'org_disabled') {
      const toggle = screen.getByRole('switch', { name: 'Talk to your Mac' });
      expect(toggle).toHaveAttribute('aria-checked', 'false');
      expect(toggle).toHaveAttribute('aria-disabled', 'true');
    }
  });

  it('keeps the switch off and locked for a reason it doesn\'t know', async () => {
    vi.mocked(fetchComputerStatus).mockResolvedValue({ available: false, enabled: true, reason: 'something_new', voice_available: false });
    render(<ComputerSettingsSection settings={onSettings} setSetting={vi.fn()} />);
    expect(await screen.findByText("Computer control isn't available right now.")).toBeInTheDocument();
    const toggle = screen.getByRole('switch', { name: 'Talk to your Mac' });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(toggle).toHaveAttribute('aria-disabled', 'true');
  });

  it('takes voice from the server alone, even on MindsHub', async () => {
    vi.mocked(fetchComputerStatus).mockResolvedValue({ voice_available: false, voice_reason: 'unavailable' });
    render(<ComputerSettingsSection settings={onSettings} setSetting={vi.fn()} />);
    expect(await screen.findByText('Voice needs MindsHub as your model provider; you can still type.')).toBeInTheDocument();
  });

  it('shows the talk shortcut', async () => {
    render(<ComputerSettingsSection settings={onSettings} setSetting={vi.fn()} />);
    expect(await screen.findByRole('combobox', { name: 'Talk shortcut' })).toHaveTextContent('⌃ Space');
  });
});

describe('Settings > Computer control, for a developer', () => {
  it('says how to build the helper when an unpackaged run has none', () => {
    render(<ComputerHelperNotBuilt />);
    expect(screen.getByText('Helper not built')).toBeInTheDocument();
    expect(screen.getByText(/swift build -c release --product CoworkComputerHelper --package-path native\/computer-helper/)).toBeInTheDocument();
  });

  it("warns that ⌃Space is also macOS's input-source shortcut, only while it is the one picked", async () => {
    render(<ComputerSettingsSection settings={onSettings} setSetting={vi.fn()} providerName="MindsHub" />);
    expect(await screen.findByText(/macOS also uses ⌃Space to switch input sources/)).toBeInTheDocument();
    expect(screen.getByText('Press it once to start a call, and again to end it.')).toBeInTheDocument();
  });
});

describe('Settings > Computer control on Windows ("Talk to your PC", ENG-5822)', () => {
  const pc = {
    ...desktop, os: 'win32', asks: ['microphone'], shortcut: 'ctrl+alt+space', stopControls: true,
    shortcutChoices: ['ctrl+alt+space', 'ctrl+shift+space', 'ctrl+space'],
    permissions: { screen: true, accessibility: true, microphone: false },
  };

  it('says "Talk to your PC", shows only the microphone, in Windows Settings, and Windows\' talk keys', async () => {
    vi.mocked(host.computerControl.getStatus).mockResolvedValueOnce(pc);
    render(<ComputerSettingsSection settings={onSettings} setSetting={vi.fn()} providerName="MindsHub" />);
    expect(await screen.findByRole('combobox', { name: 'Talk shortcut' })).toHaveTextContent('Ctrl+Alt+Space');
    expect(screen.getByRole('switch', { name: 'Talk to your PC' })).toBeInTheDocument();
    expect(screen.getByText('Microphone')).toBeInTheDocument();
    expect(screen.queryByText('Screen Recording')).not.toBeInTheDocument();
    expect(screen.queryByText('Accessibility')).not.toBeInTheDocument();
    expect(screen.queryByText(/macOS may ask you to quit and reopen/)).not.toBeInTheDocument();
    expect(screen.getByText("Apps running as administrator can't be controlled. Cowork tells you when it meets one.")).toBeInTheDocument();
    const links = screen.getAllByRole('button', { name: 'Open Windows Settings' });
    expect(links).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Open System Settings' })).not.toBeInTheDocument();
    await userEvent.click(links[0]);
    expect(host.computerControl.requestPermission).toHaveBeenCalledWith('microphone');
    expect(host.computerControl.openPrivacy).toHaveBeenCalledWith('microphone');
  });

  it('labels the shortcuts the way Windows spells them', async () => {
    const { shortcutLabel } = await import('./ComputerSettingsSection');
    expect(shortcutLabel('ctrl+shift+space', 'win32')).toBe('Ctrl+Shift+Space');
    expect(shortcutLabel('ctrl+shift+space')).toBe('⌃⇧ Space');
  });
});
