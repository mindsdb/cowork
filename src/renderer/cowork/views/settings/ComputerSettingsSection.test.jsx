import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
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
    computerNav: vi.fn(async (op, args) => (op === 'ask_before' ? { ask: { delete: true, buy: false, send: false } } : { ask: args?.ask })),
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

import ComputerSettingsSection, { ComputerHelperNotBuilt } from './ComputerSettingsSection';
import { getAskBefore, resetAskBeforeForTests } from '../../lib/voice/computerAskPrefs';
import { host } from '../../../platform/host';
import { fetchComputerStatus } from '../../api';

beforeEach(() => {
  vi.mocked(fetchComputerStatus).mockResolvedValue({ available: true, enabled: true, reason: null, decisions_model: 'mindshub', voice_available: true });
  vi.mocked(host.computerControl.openPrivacy).mockClear();
  vi.mocked(host.computerControl.requestPermission).mockClear();
  window.localStorage.removeItem('cowork.computerAskBefore');
  resetAskBeforeForTests();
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

  it('asks before deleting by default only, and each switch saves at once, to main and on this device', async () => {
    render(<ComputerSettingsSection settings={onSettings} setSetting={vi.fn()} providerName="MindsHub" agentLabel="Anton" />);
    expect(screen.getByText('Ask before')).toBeInTheDocument();
    expect(screen.getByText(/Anton clicks and types without asking/)).toBeInTheDocument();
    const del = screen.getByRole('switch', { name: 'Deleting something' });
    const buy = screen.getByRole('switch', { name: 'Buying or paying' });
    const send = screen.getByRole('switch', { name: 'Sending, posting or calling' });
    expect([del, buy, send].map((s) => s.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false']);
    await userEvent.click(buy);
    await userEvent.click(send);
    await userEvent.click(del);
    expect(getAskBefore()).toEqual({ delete: false, buy: true, send: true });
    expect(JSON.parse(window.localStorage.getItem('cowork.computerAskBefore'))).toEqual({ delete: false, buy: true, send: true });
    expect(host.computerNav).toHaveBeenLastCalledWith('set_ask_before', { ask: { delete: false, buy: true, send: true } });
    expect(del).toHaveAttribute('aria-checked', 'false');
    expect(buy).toHaveAttribute('aria-checked', 'true');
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
    // Three permissions, and the stop controls while they aren't ready.
    expect(links).toHaveLength(4);
    expect(screen.getByText('Stop controls (Esc twice)')).toBeInTheDocument();
    expect(screen.getByText('Not ready')).toBeInTheDocument();
    await userEvent.click(links[1]);
    expect(host.computerControl.requestPermission).toHaveBeenCalledWith('accessibility');
    expect(host.computerControl.openPrivacy).toHaveBeenCalledWith('accessibility');
  });

  it('says what is sent and to whom, with the provider and the safety checks', async () => {
    render(<ComputerSettingsSection settings={onSettings} setSetting={vi.fn()} providerName="Anthropic" />);
    expect(screen.getByText('What is sent and to whom')).toBeInTheDocument();
    expect(screen.getByText('Screen and accessibility text go to your model provider (Anthropic).')).toBeInTheDocument();
    expect(await screen.findByText("Safety checks use MindsHub's Jev. By default only deleting something asks you first; choose more under Ask before.")).toBeInTheDocument();
    expect(screen.getByText(/password fields blacked out/)).toBeInTheDocument();
  });

  it('says no model checks, and that deleting alone asks by default, when there is no decision model', async () => {
    vi.mocked(fetchComputerStatus).mockResolvedValue({ decisions_model: null, voice_available: false, voice_reason: 'provider_unsupported' });
    render(<ComputerSettingsSection settings={{ ...onSettings, planningProvider: 'anthropic' }} setSetting={vi.fn()} providerName="Anthropic" />);
    expect(await screen.findByText('Safety checks use no model. By default only deleting something asks you first; choose more under Ask before.')).toBeInTheDocument();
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
  ])('says why the server keeps it off: %s', async (reason, line) => {
    vi.mocked(fetchComputerStatus).mockResolvedValue({ available: false, enabled: true, reason, voice_available: false });
    render(<ComputerSettingsSection settings={onSettings} setSetting={vi.fn()} />);
    expect(await screen.findByText(line)).toBeInTheDocument();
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
