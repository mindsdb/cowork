import { expect, it, vi } from 'vitest';
import { createQuitDrain } from './quit-drain';

it('blocks every quit during cleanup and lets the resumed quit through once', async () => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const drain = vi.fn(() => pending);
  const event = { preventDefault: vi.fn() };
  const quit = vi.fn();
  const handler = createQuitDrain(drain, quit, vi.fn());
  quit.mockImplementation(() => handler.beforeQuit(event));

  expect(handler.started()).toBe(false);
  handler.beforeQuit(event);
  expect(handler.started()).toBe(true);
  handler.beforeQuit(event);
  expect(event.preventDefault).toHaveBeenCalledTimes(2);
  expect(drain).toHaveBeenCalledOnce();
  expect(quit).not.toHaveBeenCalled();

  release();
  await pending;
  expect(quit).toHaveBeenCalledOnce();
  expect(event.preventDefault).toHaveBeenCalledTimes(2);
  expect(drain).toHaveBeenCalledOnce();
});

it('reports failed cleanup and still resumes quit', async () => {
  const error = new Error('cleanup failed');
  const report = vi.fn();
  const quit = vi.fn();
  const handler = createQuitDrain(async () => { throw error; }, quit, report);
  handler.beforeQuit({ preventDefault: vi.fn() });
  await Promise.resolve();
  expect(report).toHaveBeenCalledWith(error);
  expect(quit).toHaveBeenCalledOnce();
});
