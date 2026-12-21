import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

const hostState = vi.hoisted(() => ({ registers: true }));
const registerArtifactFrame = vi.hoisted(() => vi.fn());
vi.mock('../../../platform/host', () => ({
  host: {
    get registersArtifactFrames() { return hostState.registers; },
    registerArtifactFrame: (...a) => registerArtifactFrame(...a),
  },
}));

import { artifactFrameName, clearArtifactFrameNames, useArtifactFrameName } from './useArtifactFrameName';

const DRAFT = 'http://127.0.0.1:26866/api/v1/artifacts/drafts/p/a/index.html';

beforeEach(() => {
  hostState.registers = true;
  registerArtifactFrame.mockReset();
  registerArtifactFrame.mockImplementation(async (url) => `name-for:${url}`);
  clearArtifactFrameNames();
});

describe('artifactFrameName', () => {
  it('registers the address without its query or fragment, once', async () => {
    expect(await artifactFrameName(`${DRAFT}?v=1#top`)).toBe(`name-for:${DRAFT}`);
    expect(await artifactFrameName(`${DRAFT}?v=2`)).toBe(`name-for:${DRAFT}`);
    expect(registerArtifactFrame).toHaveBeenCalledTimes(1);
    expect(registerArtifactFrame).toHaveBeenCalledWith(DRAFT);
  });

  it('names nothing, and asks nothing, on a shell that does not register frames', async () => {
    hostState.registers = false;
    expect(await artifactFrameName(DRAFT)).toBeUndefined();
    expect(registerArtifactFrame).not.toHaveBeenCalled();
  });

  it.each(['', 'not a url', 'https://apps.example.com/_t/credential/'])('names nothing, and asks nothing, for %j', async (url) => {
    expect(await artifactFrameName(url)).toBeUndefined();
    expect(registerArtifactFrame).not.toHaveBeenCalled();
  });

  it('keeps a refusal, so it does not ask again', async () => {
    registerArtifactFrame.mockResolvedValue(null);
    expect(await artifactFrameName(DRAFT)).toBeUndefined();
    expect(await artifactFrameName(DRAFT)).toBeUndefined();
    expect(registerArtifactFrame).toHaveBeenCalledTimes(1);
  });
});

describe('useArtifactFrameName', () => {
  it('is not ready until the name for the address comes back', async () => {
    let answer;
    registerArtifactFrame.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    const { result } = renderHook(() => useArtifactFrameName(DRAFT));
    expect(result.current).toEqual({ ready: false, name: undefined });
    await act(async () => { answer('n1'); });
    await waitFor(() => expect(result.current).toEqual({ ready: true, name: 'n1' }));
  });

  it('is ready at once with a name it already has', async () => {
    await artifactFrameName(DRAFT);
    const { result } = renderHook(() => useArtifactFrameName(DRAFT));
    expect(result.current).toEqual({ ready: true, name: `name-for:${DRAFT}` });
  });

  it('is ready at once, with no name, where there is nothing to register', () => {
    hostState.registers = false;
    const { result } = renderHook(() => useArtifactFrameName(DRAFT));
    expect(result.current).toEqual({ ready: true, name: undefined });
  });
});
