import { expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('../../lib/deployment', () => ({ PLATFORM_UI: false }));

import HomeView from './HomeView';
import { captureConsoleHandoff } from '../lib/consoleHandoff';
import { findArrival } from '../components/taskmodes/taskModes';

it('asks the operator to configure the provider without settings or signup offers', () => {
  const onOpenSettings = vi.fn();
  const { container } = render(
    <HomeView greeting="Good morning" activeTasks={[]} skipIntro serverOnline configReady={false} onOpenSettings={onOpenSettings} />,
  );
  expect(screen.getByText('Provider setup is required')).toBeInTheDocument();
  expect(screen.getByText('Ask your operator to configure the model provider before starting a task.')).toBeInTheDocument();
  expect(container).not.toHaveTextContent(/MindsHub|Start for free|allowance/i);
  expect(screen.queryByRole('button', { name: 'Open Settings' })).toBeNull();
  expect(onOpenSettings).not.toHaveBeenCalled();
});

it('places no example from a website link on a self-hosted build', async () => {
  window.history.replaceState(null, '', '/?from=site&usecase=reports&start=automate');
  captureConsoleHandoff();
  const onPrefill = vi.fn();
  render(<HomeView activeTasks={[]} skipIntro serverOnline configReady onSend={vi.fn()} onPrefill={onPrefill} />);
  expect(await screen.findByRole('button', { name: 'Remove Reports mode' })).toBeInTheDocument();
  expect(onPrefill).not.toHaveBeenCalled();
  expect(screen.queryByRole('heading', { name: findArrival('reports', 'automate').heading })).toBeNull();
});
