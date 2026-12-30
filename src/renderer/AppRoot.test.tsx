import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { diagnostic } from '../shared/diagnostics';
import { AppRoot } from './AppRoot';
import { ErrorBoundary } from './ErrorBoundary';

vi.mock('../shared/diagnostics', () => ({ diagnostic: vi.fn() }));

function Broken(): never {
  throw new Error('private detail');
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it('reports an uncaught render failure and waits for the user to reload', () => {
  const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {});
  render(<AppRoot><Broken /></AppRoot>);
  expect(screen.getByRole('alert').textContent).toBe('Something went wrong.');
  expect(document.body.textContent).not.toContain('private detail');
  expect(diagnostic).toHaveBeenCalledWith('renderer.app', 'ERROR', 'render_failed', expect.any(Error));
  expect(reload).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Reload the app' }));
  expect(reload).toHaveBeenCalledOnce();
});

it('leaves the rest of the app mounted when a feature handles its own failure', () => {
  render(
    <AppRoot>
      <h1>Chat</h1>
      <ErrorBoundary scope="feature" fallback={<p>Feature unavailable</p>}>
        <Broken />
      </ErrorBoundary>
    </AppRoot>,
  );
  expect(screen.getByText('Feature unavailable')).toBeTruthy();
  expect(screen.getByText('Chat')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(diagnostic).toHaveBeenCalledOnce();
});
