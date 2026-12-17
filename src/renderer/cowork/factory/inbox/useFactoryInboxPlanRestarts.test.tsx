import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { authFetch } from '../../api';
import { agent, snapshot } from './inboxFixtures';
import { useFactoryInbox } from './useFactoryInbox';

const restartForPlan = vi.hoisted(() => vi.fn());
vi.mock('../../api', () => ({ authFetch: vi.fn(), BASE: 'http://localhost/api/v1' }));
vi.mock('../../../platform/host', async importActual => {
  const actual = await importActual<typeof import('../../../platform/host')>();
  return { ...actual, factoryLaunch: { ...actual.factoryLaunch, restartForPlan } };
});

class Stream extends EventTarget {
  static instances: Stream[] = [];
  onopen?: () => void;
  onerror?: () => void;
  close = vi.fn();
  constructor(readonly url: string) { super(); Stream.instances.push(this); }
}

const BUILD = '9e4a6b1c-2d3e-4f50-8a61-7b8c9d0e1f23';
const DEBUG = '1b2c3d4e-5f60-4a71-8b82-9c0d1e2f3a45';
const store = snapshot({
  sessions: [agent(BUILD, null, { plan_restart: { effort: 'high', ultracode: false }, launch_seq: 41 }),
    agent(DEBUG, null, { plan_restart: null, launch_seq: 44 })],
});

beforeEach(() => {
  vi.useFakeTimers();
  Stream.instances = [];
  vi.stubGlobal('EventSource', Stream);
  vi.mocked(authFetch).mockImplementation(async () => new Response(JSON.stringify(store), { status: 200 }));
  restartForPlan.mockResolvedValue({ kind: 'restarted' });
});
afterEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

function Probe() {
  useFactoryInbox({ enabled: true, storeKey: 'account-1', onOpen: () => {} });
  return null;
}

const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

it("asks desktop main to start again the agent whose row holds a plan's go, once the store's view is live", async () => {
  render(<Probe />);
  await wait(0);
  expect(Stream.instances).toHaveLength(1);
  /* The snapshot is read, and the stream isn't open yet: nothing is asked. */
  expect(restartForPlan).not.toHaveBeenCalled();
  await act(async () => { Stream.instances[0].onopen?.(); });
  await wait(0);
  expect(restartForPlan).toHaveBeenCalledExactlyOnceWith({ sessionId: BUILD, launchSeq: 41, effort: 'high', ultracode: false });
});
