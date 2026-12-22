import { beforeEach, describe, it, expect, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const { events, on } = vi.hoisted(() => {
  const events = {} as Record<string, (arg?: unknown) => void>;
  const on = (name: string) => (cb: (arg?: unknown) => void) => { events[name] = cb; return () => {}; };
  return { events, on };
});
vi.mock('../../platform/host', () => ({ host: {
  startInstall: vi.fn(async () => {}),
  cancelInstall: vi.fn(async () => {}),
  onInstallProgress: on('progress'),
  onInstallLog: on('log'),
  onInstallDone: on('done'),
  onInstallError: on('error'),
  onInstallCancelled: on('cancelled'),
} }));
vi.mock('../../cowork/components/ui/OrbitMorph', () => ({ default: () => null }));

import { host } from '../../platform/host';
import SetupScreen from './SetupScreen';

const steps = [
  { id: 'git', label: 'git', status: 'done' },
  { id: 'uv', label: 'uv', status: 'skipped' },
  { id: 'cowork-server', label: 'server', status: 'running' },
  { id: 'later', label: 'A step added later', status: 'pending' },
];

describe('SetupScreen', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('shows the named steps under a step count, with the log always open', () => {
    render(<SetupScreen onComplete={vi.fn()} />);
    expect(screen.getByRole('heading')).toHaveTextContent(/^Setting up /);
    expect(screen.getByRole('log')).toHaveTextContent('Waiting for output…');
    act(() => { events.progress(steps); events.log('uv 0.5 installed\n'); });
    const items = screen.getAllByRole('listitem');
    expect(items.map((li) => li.dataset.state)).toEqual(['done', 'done', 'current', 'todo']);
    expect(items[0]).toHaveTextContent('Git');
    expect(items[3]).toHaveTextContent('A step added later');
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.getByText('Step 3 of 4')).toBeInTheDocument();
    expect(screen.getByRole('log')).toHaveTextContent('uv 0.5 installed');
  });

  it('keeps the log at the bottom unless the reader scrolls up', () => {
    render(<SetupScreen onComplete={vi.fn()} />);
    const log = screen.getByRole('log');
    Object.defineProperty(log, 'scrollHeight', { configurable: true, get: () => 500 });
    Object.defineProperty(log, 'clientHeight', { configurable: true, get: () => 132 });
    act(() => { events.log('one\n'); });
    expect(log.scrollTop).toBe(500);
    log.scrollTop = 100;
    fireEvent.scroll(log);
    act(() => { events.log('two\n'); });
    expect(log.scrollTop).toBe(100);
    log.scrollTop = 368;
    fireEvent.scroll(log);
    act(() => { events.log('three\n'); });
    expect(log.scrollTop).toBe(500);
  });

  it('names the failed step and retries', async () => {
    render(<SetupScreen onComplete={vi.fn()} />);
    act(() => { events.progress([{ id: 'git', label: 'git', status: 'error' }]); events.error('exit 1'); });
    expect(screen.getByRole('alert')).toHaveTextContent(/: .+\. exit 1$/);
    expect(screen.getByText('Stopped at step 1 of 1')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(host.startInstall).toHaveBeenCalledTimes(2);
  });

  it('shows a cancelled install stopped at the step that was running', async () => {
    render(<SetupScreen onComplete={vi.fn()} />);
    act(() => { events.progress(steps); });
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    // The installer's abort: the running step and every pending one become skipped.
    const aborted = steps.map((s, i) => ({ ...s, status: i < 2 ? 'done' : 'skipped' }));
    act(() => { events.progress(aborted); events.cancelled(); });
    const items = screen.getAllByRole('listitem');
    expect(items.map((li) => li.dataset.state)).toEqual(['done', 'done', 'todo', 'todo']);
    expect(items[2]).not.toHaveTextContent('Done');
    expect(screen.getByText('Stopped at step 3 of 4')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Installation cancelled.');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    act(() => { events.progress(steps); });
    expect(screen.getByText('Step 3 of 4')).toBeInTheDocument();
  });

  it('hands on once the install is done', () => {
    const onComplete = vi.fn();
    render(<SetupScreen onComplete={onComplete} />);
    act(() => { events.done(); });
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status')).toHaveTextContent('Launching your workspace…');
  });
});
