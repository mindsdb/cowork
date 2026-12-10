// The cloud task data (ENG-4938): its model catalog for the form's picker,
// and Stop through the cloud's responses/cancel.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => ({
  cloudApi: {
    fetchSchedules: vi.fn(),
    fetchProjects: vi.fn(),
    listDatasourceConnections: vi.fn(),
    fetchRecommendedModels: vi.fn(),
    fetchScheduleRuns: vi.fn(),
    cancelResponse: vi.fn(),
  },
}));
vi.mock('../api', async (importOriginal) => ({ ...(await importOriginal()), ...api }));

import { cloudModelPicker, useCloudSchedules } from './useCloudSchedules';

beforeEach(() => {
  vi.clearAllMocks();
  api.cloudApi.fetchSchedules.mockResolvedValue({ schedules: [{ id: 's1', title: 'Report' }] });
  api.cloudApi.fetchProjects.mockResolvedValue([]);
  api.cloudApi.listDatasourceConnections.mockResolvedValue([]);
  api.cloudApi.fetchRecommendedModels.mockResolvedValue({
    recommendedModels: { 'minds-cloud': ['claude-x'] },
    modelLabels: { 'claude-x': 'Claude X' },
    modelEnabled: { 'claude-x': true },
  });
});

describe('useCloudSchedules', () => {
  it("offers the cloud's own models to a cloud task", async () => {
    const { result } = renderHook(() => useCloudSchedules('ready'));
    await waitFor(() => expect(result.current.models).toEqual([{ id: 'claude-x', name: 'Claude X' }]));
    expect(result.current.modelMeta.modelEnabled).toEqual({ 'claude-x': true });
  });

  it('reads nothing while the cloud is not ready', () => {
    const { result } = renderHook(() => useCloudSchedules('signedOut'));
    expect(result.current.scheduled).toEqual([]);
    expect(api.cloudApi.fetchSchedules).not.toHaveBeenCalled();
  });

  it('stops a cloud run through the cloud', async () => {
    api.cloudApi.fetchScheduleRuns.mockResolvedValue({ runs: [{ id: 'r1', status: 'running', conversationId: 'c9' }] });
    api.cloudApi.cancelResponse.mockResolvedValue({ status: 'ok' });
    const { result } = renderHook(() => useCloudSchedules('ready'));
    await waitFor(() => expect(result.current.scheduled).toHaveLength(1));
    await act(async () => { await result.current.onStopRun('s1'); });
    expect(api.cloudApi.cancelResponse).toHaveBeenCalledWith('c9');
  });

  it('handles a missing catalog', () => {
    expect(cloudModelPicker(null)).toEqual({ models: [], modelMeta: {} });
  });
});
