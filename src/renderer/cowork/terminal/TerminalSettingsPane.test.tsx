import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserTerminalSettings } from '../../../shared/user-terminal';

const bridge = vi.hoisted(() => ({
  settings: vi.fn(),
  changeSettings: vi.fn(),
}));
const isMac = vi.hoisted(() => vi.fn(() => true));
vi.mock('../../platform/host', () => ({ userTerminal: bridge, host: { isMac } }));

import { resetTerminalSettings } from './terminalSettings';
import { TerminalSettingsPane } from './TerminalSettingsPane';

const SETTINGS: UserTerminalSettings = { loginShell: '/bin/bash', shells: ['/bin/sh', '/bin/bash', '/bin/zsh'], defaultShell: null, screenReaderMode: false };

beforeEach(() => {
  resetTerminalSettings();
  isMac.mockReset().mockReturnValue(true);
  bridge.settings.mockReset().mockResolvedValue(SETTINGS);
  bridge.changeSettings.mockReset();
});

describe('Settings › Factory › Terminal', () => {
  it('reads the login shell by default and offers the other listed shells by path', async () => {
    const user = userEvent.setup();
    render(<TerminalSettingsPane />);
    const select = await screen.findByRole('combobox', { name: 'Default shell' });
    expect(select).toHaveTextContent('bash (your login shell)');
    expect(select).toHaveAccessibleDescription('A new tab opens your login shell. Pick another for new tabs.');
    await user.click(select);
    const options = await screen.findAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual(['bash (your login shell)', '/bin/sh', '/bin/zsh']);
  });

  it('saves a picked shell and a picked login shell as no pick', async () => {
    const user = userEvent.setup();
    bridge.changeSettings.mockResolvedValueOnce({ ...SETTINGS, defaultShell: '/bin/zsh' }).mockResolvedValueOnce(SETTINGS);
    render(<TerminalSettingsPane />);
    await user.click(await screen.findByRole('combobox', { name: 'Default shell' }));
    await user.click(await screen.findByRole('option', { name: '/bin/zsh' }));
    expect(bridge.changeSettings).toHaveBeenCalledWith({ defaultShell: '/bin/zsh' });
    expect(await screen.findByRole('combobox', { name: 'Default shell' })).toHaveTextContent('/bin/zsh');
    await user.click(screen.getByRole('combobox', { name: 'Default shell' }));
    await user.click(await screen.findByRole('option', { name: 'bash (your login shell)' }));
    expect(bridge.changeSettings).toHaveBeenLastCalledWith({ defaultShell: null });
  });

  it('reads a pick of the login shell itself, as after a chsh, as the login shell', async () => {
    bridge.settings.mockResolvedValue({ ...SETTINGS, defaultShell: '/bin/bash' });
    render(<TerminalSettingsPane />);
    expect(await screen.findByRole('combobox', { name: 'Default shell' })).toHaveTextContent('bash (your login shell)');
  });

  it('turns Screen reader mode on, off by default', async () => {
    const user = userEvent.setup();
    bridge.changeSettings.mockResolvedValueOnce({ ...SETTINGS, screenReaderMode: true });
    render(<TerminalSettingsPane />);
    const toggle = await screen.findByRole('switch', { name: 'Screen reader mode' });
    expect(toggle).not.toBeChecked();
    expect(toggle).toHaveAccessibleDescription('Every tab in the Terminal panel reads out line by line to VoiceOver, open tabs included. Off by default.');
    await user.click(toggle);
    expect(bridge.changeSettings).toHaveBeenCalledWith({ screenReaderMode: true });
    expect(await screen.findByRole('switch', { name: 'Screen reader mode' })).toBeChecked();
  });

  it('names no VoiceOver off a Mac', async () => {
    isMac.mockReturnValue(false);
    render(<TerminalSettingsPane />);
    expect(await screen.findByRole('switch', { name: 'Screen reader mode' })).toHaveAccessibleDescription(
      'Every tab in the Terminal panel reads out line by line to your screen reader, open tabs included. Off by default.');
  });

  it('says a refused save failed and keeps the shown value', async () => {
    const user = userEvent.setup();
    bridge.changeSettings.mockResolvedValueOnce(null);
    render(<TerminalSettingsPane />);
    await user.click(await screen.findByRole('switch', { name: 'Screen reader mode' }));
    expect(await screen.findByText('Couldn’t save the change.')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Screen reader mode' })).not.toBeChecked();
  });

  it('says a failed read failed, and Retry reads again', async () => {
    const user = userEvent.setup();
    bridge.settings.mockRejectedValueOnce(new Error('main refused'));
    render(<TerminalSettingsPane />);
    expect(await screen.findByText('Couldn’t load the Terminal settings.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('switch', { name: 'Screen reader mode' })).toBeInTheDocument();
  });
});
