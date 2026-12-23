import { beforeEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({
  supportsPreviewListener: true,
  previewListenerAvailable: vi.fn(async () => true),
}));
vi.mock('../platform/host', () => ({ host }));

beforeEach(() => { vi.resetModules(); host.previewListenerAvailable.mockClear(); });

describe('previewListenerUsable', () => {
  it('is false in a window that has not allowed it (the widgets)', async () => {
    const { previewListenerUsable } = await import('./previewListener');
    expect(await previewListenerUsable()).toBe(false);
    expect(host.previewListenerAvailable).not.toHaveBeenCalled();
  });

  it('asks the server once the main window allows it', async () => {
    const m = await import('./previewListener');
    m.allowPreviewListenerInThisWindow();
    expect(await m.previewListenerUsable()).toBe(true);
  });

  it('is false on a shell without the listener rules', async () => {
    host.supportsPreviewListener = false;
    const m = await import('./previewListener');
    m.allowPreviewListenerInThisWindow();
    expect(await m.previewListenerUsable()).toBe(false);
    host.supportsPreviewListener = true;
  });
});
