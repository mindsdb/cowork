import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WORK_ITEM_BRANCH_RUN_MARKER, type BranchRun } from '../../../../shared/factory-branch';
import { authFetch } from '../../api';
import { FACTORY_API_BASELINE_MARKER, FACTORY_API_MARKERS } from '../factoryVersion';
import { resetFactoryVersionStoreForTests } from '../useFactoryVersion';
import { readBranchRun, useBranchRunServed } from './branchRun';

vi.mock('../../api', () => ({ authFetch: vi.fn(), BASE: 'http://localhost/api/v1', SHORT_REQUEST_TIMEOUT_MS: 1000 }));

const WORK_ITEM_ID = '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f';
const RUN: BranchRun = { id: 4, ask_id: 'ask-1', running: true, repositories: [
  { resource_id: 'res_1', repo: 'alpha-api', phase: 'fetching' }, { resource_id: 'res_2', repo: 'alpha-web', phase: 'waiting' }] };

/* The sidecar's version answer lists `markers`, and its run route answers `run`. */
function sidecar(markers: string[], run: Response) {
  vi.mocked(authFetch).mockImplementation(async url => String(url).endsWith('/factory/version')
    ? new Response(JSON.stringify({ factory_api_version: '0123456789ab', factory_api_markers: markers })) : run);
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const served = [FACTORY_API_BASELINE_MARKER, WORK_ITEM_BRANCH_RUN_MARKER];
const read = () => readBranchRun(WORK_ITEM_ID, new AbortController().signal);

beforeEach(() => resetFactoryVersionStoreForTests());
afterEach(() => vi.resetAllMocks());

it("reads the run from the work item's route", async () => {
  sidecar(served, json({ run: RUN }));
  expect(await read()).toEqual(RUN);
  expect(vi.mocked(authFetch).mock.calls.at(-1)?.[0]).toBe(`http://localhost/api/v1/factory/work-items/${WORK_ITEM_ID}/branch-run`);
});

it('answers null while the sidecar has no run for the work item', async () => {
  sidecar(served, json({ run: null }));
  expect(await read()).toBeNull();
});

it("doesn't ask a sidecar that doesn't serve the route", async () => {
  sidecar([FACTORY_API_BASELINE_MARKER], json({ run: RUN }));
  expect(await read()).toBeNull();
  expect(authFetch).toHaveBeenCalledTimes(1);
});

it('throws for a work item the route refuses, and for an answer out of shape', async () => {
  sidecar(served, json({ detail: 'work_item_not_found' }, 404));
  await expect(read()).rejects.toThrow('404');
  sidecar(served, json({ run: { ...RUN, repositories: [{ resource_id: 'res_1', repo: 'alpha-api', phase: 'cloning' }] } }));
  await expect(read()).rejects.toThrow();
});

it('names a contract marker this build lists', () => {
  expect(FACTORY_API_MARKERS).toContain(WORK_ITEM_BRANCH_RUN_MARKER);
});

it.each([[served, true], [[FACTORY_API_BASELINE_MARKER], false]])('says whether a sidecar that lists %j serves the run', async (markers, serves) => {
  sidecar(markers, json({ run: null }));
  const { result } = renderHook(useBranchRunServed);
  expect(result.current).toBe(false);
  await waitFor(() => expect(authFetch).toHaveBeenCalledOnce());
  await waitFor(() => expect(result.current).toBe(serves));
});
