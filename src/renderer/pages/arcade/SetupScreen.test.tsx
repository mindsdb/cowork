import { beforeEach, describe, it, expect, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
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

  it('shows the named steps under an overall bar, with the log behind a disclosure', () => {
    render(<SetupScreen onComplete={vi.fn()} />);
    expect(screen.getByRole('heading')).toHaveTextContent(/^Setting up /);
    act(() => { events.progress(steps); events.log('uv 0.5 installed\n'); });
    const items = screen.getAllByRole('listitem');
    expect(items.map((li) => li.dataset.state)).toEqual(['done', 'done', 'current', 'todo']);
    expect(items[0]).toHaveTextContent('Git');
    expect(items[3]).toHaveTextContent('A step added later');
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '50');
    const toggle = screen.getByText('Show details');
    act(() => { toggle.parentElement!.toggleAttribute('open'); toggle.parentElement!.dispatchEvent(new Event('toggle')); });
    expect(toggle).toHaveTextContent('Hide details');
    expect(screen.getByText('uv 0.5 installed')).toBeInTheDocument();
  });

  it('names the failed step and retries', async () => {
    render(<SetupScreen onComplete={vi.fn()} />);
    act(() => { events.progress([{ id: 'git', label: 'git', status: 'error' }]); events.error('exit 1'); });
    expect(screen.getByRole('alert')).toHaveTextContent(/: .+\. exit 1$/);
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(host.startInstall).toHaveBeenCalledTimes(2);
  });

  it('hands on once the install is done', () => {
    const onComplete = vi.fn();
    render(<SetupScreen onComplete={onComplete} />);
    act(() => { events.done(); });
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status')).toHaveTextContent('Launching your workspace…');
  });
});
