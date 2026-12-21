import { afterEach, expect, it, vi } from 'vitest';
import { tapFeedback } from './mobileFeedback';

vi.mock('./mobileShell', () => ({ isMobileShell: true }));
afterEach(() => vi.unstubAllGlobals());

it('allows navigation without a bridge and when the motor is unavailable', async () => {
  vi.stubGlobal('Capacitor', undefined);
  await expect(tapFeedback()).resolves.toBeUndefined();
  const impact = vi.fn().mockRejectedValue(new Error('unavailable'));
  vi.stubGlobal('Capacitor', { Plugins: { Haptics: { impact } } });
  await expect(tapFeedback()).resolves.toBeUndefined();
  expect(impact).toHaveBeenCalledWith({ style: 'LIGHT' });
});
