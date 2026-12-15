import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../lib/deploymentBrand', async (importOriginal) => {
  const brand = {
    productName: null, skin: null, theme: null, logoUrl: null, iconUrl: null, appleTouchIconUrl: null, skinLocked: true,
  };
  return { ...(await importOriginal()), BRAND_LOAD: { status: 'loaded', brand, dropped: [] }, DEPLOYMENT_BRAND: brand };
});

vi.mock('./api');

vi.mock('../platform/host');

vi.mock('./code/codeModeAccess', async (importOriginal) => ({
  ...(await importOriginal()),
  useCodeModeAccess: () => ({ available: false, enabled: false, state: 'disabled', setEnabled: () => {} }),
}));
vi.mock('./code/CodeView', () => ({ default: () => null }));
vi.mock('./code/useCodeModeLifecycle', () => ({ useCodeModeLifecycle: () => {} }));

import App from './App';

const width = window.innerWidth;
afterEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  localStorage.clear();
});

describe('App under a style lock', () => {
  it('keeps theme selection available in phone settings while locking the style', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'Open menu' }));
    await user.click(await screen.findByRole('button', { name: 'Settings' }));
    await user.click(await screen.findByRole('button', { name: 'Appearance' }));
    const light = await screen.findByRole('button', { name: 'Light theme' });
    expect(screen.queryByRole('group', { name: 'Style' })).toBeNull();
    expect(document.body.dataset.theme).toBe('dark');
    await user.click(light);
    expect(document.body.dataset.theme).toBe('light');
  });
});
