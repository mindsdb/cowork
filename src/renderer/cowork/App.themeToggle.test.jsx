import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('./api');

vi.mock('../platform/host');

vi.mock('./code/codeModeAccess', async (importOriginal) => ({
  ...(await importOriginal()),
  useCodeModeAccess: () => ({ available: false, enabled: false, state: 'disabled', setEnabled: () => {} }),
}));
vi.mock('./code/CodeView', () => ({ default: () => null }));
vi.mock('./code/useCodeModeLifecycle', () => ({ useCodeModeLifecycle: () => {} }));

import App from './App';
import { fetchSettings } from './api';

const width = window.innerWidth;
afterEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  fetchSettings.mockResolvedValue({});
  localStorage.clear();
});

/* Renders App at phone width and waits until the saved Appearance settings are applied. */
async function renderPhoneApp(settings) {
  fetchSettings.mockResolvedValue(settings);
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
  render(<App />);
  await waitFor(() => expect(fetchSettings).toHaveBeenCalled());
  await act(async () => {});
}

describe('Phone appearance settings without a deployment brand', () => {
  it.each([true, false])('changes theme in Settings with show8bitToggle=%s', async (show8bitToggle) => {
    const user = userEvent.setup();
    await renderPhoneApp({ show8bitToggle });
    await user.click(await screen.findByRole('button', { name: 'Open menu' }));
    await user.click(await screen.findByRole('button', { name: 'Settings' }));
    await user.click(await screen.findByRole('button', { name: 'Appearance' }));
    const light = await screen.findByRole('button', { name: 'Light theme' });
    expect(document.body.dataset.theme).toBe('dark');
    await user.click(light);
    expect(document.body.dataset.theme).toBe('light');
  });
});
