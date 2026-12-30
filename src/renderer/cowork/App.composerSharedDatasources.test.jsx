// In cloud, the composer's and the task dialog's connection lists offer the
// databases other members share with the caller beside the caller's own.

import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

vi.mock('./api');
vi.mock('./views/HomeView', () => ({
  default: ({ connectors }) => (
    <div data-testid="toggles">
      {(connectors || []).map((c) => `${c.engine}:${c.name}${c.sharedWithYou ? ':shared' : ''}`).join('|')}
    </div>
  ),
}));
vi.mock('../platform/host');

import App from './App';
import {
  fetchDatasources, fetchProjects, listCustomConnections, listDatasourceConnections, listSharedDatasourceConnections,
} from './api';
import { setOrgMode } from '../lib/orgMode';

const OWN = { id: 80, connector_id: 'postgres', name: 'Sales', status: 'verified' };
const SHARED = { id: 69, connector_id: 'postgres', name: 'Sales', status: 'verified', editable: false };

beforeEach(() => {
  setOrgMode(true);
  fetchProjects.mockImplementation(async () => [{ id: 'general-id', name: 'general', path: '/projects/general' }]);
  fetchDatasources.mockImplementation(async () => ({ connections: [] }));
  listCustomConnections.mockImplementation(async () => []);
  listDatasourceConnections.mockImplementation(async () => [OWN]);
  listSharedDatasourceConnections.mockImplementation(async () => ({ sharedWithYou: [SHARED], sharing: null }));
  window.history.replaceState(null, '', '/');
});

afterEach(() => setOrgMode(false));

describe('shared databases in the composer', () => {
  it('are offered beside your own, even one with the same name', async () => {
    render(<App />);

    await waitFor(() => expect(screen.getByTestId('toggles').textContent).toBe('postgres:Sales|postgres:Sales:shared'));
  });

  it('are still offered when your own list fails', async () => {
    listDatasourceConnections.mockImplementation(async () => { throw new Error('down'); });
    render(<App />);

    await waitFor(() => expect(screen.getByTestId('toggles').textContent).toBe('postgres:Sales:shared'));
  });
});
