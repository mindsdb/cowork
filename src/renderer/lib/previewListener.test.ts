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

describe('previewListenerPossible', () => {
  beforeEach(() => {
    host.supportsPreviewListener = true;
    host.previewListenerAvailable = vi.fn(async () => true);
  });

  it('is true in an allowing window on a shell with the listener, without asking the server', async () => {
    const m = await import('./previewListener');
    m.allowPreviewListenerInThisWindow();
    expect(m.previewListenerPossible()).toBe(true);
    expect(host.previewListenerAvailable).not.toHaveBeenCalled();
  });

  it('is false in a window that has not allowed it', async () => {
    const { previewListenerPossible } = await import('./previewListener');
    expect(previewListenerPossible()).toBe(false);
  });

  it('is false on a shell without the listener rules', async () => {
    host.supportsPreviewListener = false;
    const m = await import('./previewListener');
    m.allowPreviewListenerInThisWindow();
    expect(m.previewListenerPossible()).toBe(false);
  });

  it('is false on a host that cannot ask for the listener', async () => {
    (host as { previewListenerAvailable?: unknown }).previewListenerAvailable = undefined;
    const m = await import('./previewListener');
    m.allowPreviewListenerInThisWindow();
    expect(m.previewListenerPossible()).toBe(false);
  });
});
