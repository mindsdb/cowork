// A cloud run on the desktop, read-only (ENG-4938): its transcript from the
// cloud, its live stream over fetch, and Stop through the cloud's cancel.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => ({
  cloudApi: {
    fetchSession: vi.fn(),
    fetchInFlightStatus: vi.fn(),
    tailInFlight: vi.fn(),
    cancelResponse: vi.fn(),
  },
}));
vi.mock('../api', async (importOriginal) => ({ ...(await importOriginal()), ...api }));

import CloudRunView from './CloudRunView';

const session = {
  id: 'c1',
  title: 'Morning report',
  messages: [
    { id: 'm1', role: 'user', content: 'Send the report' },
    { id: 'm2', role: 'assistant', content: 'Here is the report.' },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  api.cloudApi.fetchSession.mockResolvedValue(session);
  api.cloudApi.fetchInFlightStatus.mockResolvedValue({ in_flight: false });
});

describe('CloudRunView', () => {
  it('shows the cloud transcript, labelled Cloud, read-only', async () => {
    render(<CloudRunView conversationId="c1" onBack={vi.fn()} />);
    expect(await screen.findByText('Send the report')).toBeInTheDocument();
    expect(screen.getByText('Here is the report.')).toBeInTheDocument();
    expect(screen.getByText('Cloud')).toBeInTheDocument();
    expect(screen.getByText(/Read-only/)).toBeInTheDocument();
    expect(api.cloudApi.fetchSession).toHaveBeenCalledWith('c1');
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
  });

  it('follows a running turn live and stops it through the cloud', async () => {
    api.cloudApi.fetchInFlightStatus.mockResolvedValue({ in_flight: true });
    let handlers;
    api.cloudApi.tailInFlight.mockImplementation((_id, opts) => { handlers = opts; return { abort: vi.fn() }; });
    api.cloudApi.cancelResponse.mockResolvedValue({ status: 'ok' });
    render(<CloudRunView conversationId="c1" onBack={vi.fn()} />);
    await waitFor(() => expect(api.cloudApi.tailInFlight).toHaveBeenCalledWith('c1', expect.any(Object)));
    act(() => handlers.onChunk('Working on it'));
    await waitFor(() => expect(screen.getByTestId('cloud-run-live')).toHaveTextContent('Working on it'));
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(api.cloudApi.cancelResponse).toHaveBeenCalledWith('c1'));
    act(() => handlers.onDone('c1'));
    await waitFor(() => expect(screen.queryByTestId('cloud-run-live')).toBeNull());
    expect(api.cloudApi.fetchSession).toHaveBeenCalledTimes(2);
  });

  it('says when the cloud run could not be stopped', async () => {
    api.cloudApi.fetchInFlightStatus.mockResolvedValue({ in_flight: true });
    api.cloudApi.tailInFlight.mockReturnValue({ abort: vi.fn() });
    api.cloudApi.cancelResponse.mockResolvedValue({ status: 'error' });
    render(<CloudRunView conversationId="c1" onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }));
    expect(await screen.findByText(/Couldn't stop this run/)).toBeInTheDocument();
  });

  it('says when the conversation could not be read', async () => {
    api.cloudApi.fetchSession.mockResolvedValue(null);
    render(<CloudRunView conversationId="c1" onBack={vi.fn()} />);
    expect(await screen.findByText("Couldn't load this conversation from your cloud.")).toBeInTheDocument();
  });
});
