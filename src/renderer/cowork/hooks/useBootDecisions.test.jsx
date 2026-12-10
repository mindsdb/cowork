import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';

const hostMock = vi.hoisted(() => {
  const factoryStart = {
    listeners: [],
    getState: vi.fn(async () => null),
    onStateChange: (callback) => {
      factoryStart.listeners.push(callback);
      return () => { factoryStart.listeners = factoryStart.listeners.filter((listener) => listener !== callback); };
    },
  };
  return { host: { isWeb: false, factoryStart } };
});
vi.mock('../../platform/host', () => ({ host: hostMock.host }));

const apiMock = vi.hoisted(() => ({
  createProject: vi.fn(async () => ({})),
  fetchProjects: vi.fn(async () => [{ id: 'g', name: 'general' }]),
}));
vi.mock('../api', () => apiMock);

import { useBootDecisions } from './useBootDecisions';

const baseDeps = () => ({
  serverOnline: false,
  health: {},
  projects: [],
  selectedProject: null,
  setServerHelpOpen: vi.fn(),
  setSettingsSection: vi.fn(),
  setSettingsOpen: vi.fn(),
  setSelectedProject: vi.fn(),
  setProjects: vi.fn(),
});

const render = (extra = {}) => {
  const d = { ...baseDeps(), ...extra };
  const hook = renderHook((p) => useBootDecisions(p), { initialProps: d });
  return { hook, d };
};

function publishFactoryStartFailure(state) {
  act(() => { for (const listener of hostMock.host.factoryStart.listeners) listener(state); });
}

beforeEach(() => {
  hostMock.host.isWeb = false;
  hostMock.host.factoryStart.listeners = [];
  hostMock.host.factoryStart.getState.mockReset().mockResolvedValue(null);
  apiMock.createProject.mockReset().mockResolvedValue({});
  apiMock.fetchProjects.mockReset().mockResolvedValue([{ id: 'g', name: 'general' }]);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useBootDecisions', () => {
  it('reports bootIntroDone once the server has been online', () => {
    const { hook } = render({ serverOnline: false });
    expect(hook.result.current).toBe(false);
    hook.rerender({ ...baseDeps(), serverOnline: true });
    expect(hook.result.current).toBe(true);
  });

  it('fires the offline watchdog once after 12s', () => {
    vi.useFakeTimers();
    const { d } = render({ serverOnline: false });
    expect(d.setServerHelpOpen).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(12_000); });
    expect(d.setServerHelpOpen).toHaveBeenCalledWith(true);
  });

  /* The factory start screen already covers a failed start, and the help
     modal would take its focus. */
  it('holds the watchdog while a factory start failure is published', async () => {
    vi.useFakeTimers();
    hostMock.host.factoryStart.getState.mockResolvedValue({ kind: 'restored', exitMessage: 'The backend exited.' });
    const { d } = render({ serverOnline: false });
    await act(async () => {});

    act(() => { vi.advanceTimersByTime(12_000); });
    expect(d.setServerHelpOpen).not.toHaveBeenCalled();

    publishFactoryStartFailure(null);
    act(() => { vi.advanceTimersByTime(12_000); });
    expect(d.setServerHelpOpen).toHaveBeenCalledOnce();
    expect(d.setServerHelpOpen).toHaveBeenCalledWith(true);
  });

  it('stops a running watchdog when a factory start failure is published', () => {
    vi.useFakeTimers();
    const { d } = render({ serverOnline: false });

    act(() => { vi.advanceTimersByTime(6_000); });
    publishFactoryStartFailure({ kind: 'newer-commit' });
    act(() => { vi.advanceTimersByTime(12_000); });
    expect(d.setServerHelpOpen).not.toHaveBeenCalled();
  });

  it('does not fire the watchdog once the server is online', () => {
    vi.useFakeTimers();
    const { d } = render({ serverOnline: true });
    act(() => { vi.advanceTimersByTime(12_000); });
    expect(d.setServerHelpOpen).not.toHaveBeenCalled();
  });

  /* A backend that dies after boot is main's to restart; the status pill
     already says so, and a modal would cover the recovery. */
  it('never fires the watchdog after the server has been online once', () => {
    vi.useFakeTimers();
    const { hook, d } = render({ serverOnline: true });
    hook.rerender({ ...d, serverOnline: false });
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(d.setServerHelpOpen).not.toHaveBeenCalled();
  });

  it('holds the watchdog while main reports the backend busy, and counts again once it settles', () => {
    vi.useFakeTimers();
    const { hook, d } = render({ serverOnline: false, serverBusy: true });
    act(() => { vi.advanceTimersByTime(30_000); });
    expect(d.setServerHelpOpen).not.toHaveBeenCalled();

    hook.rerender({ ...d, serverBusy: false });
    act(() => { vi.advanceTimersByTime(11_000); });
    expect(d.setServerHelpOpen).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(1_000); });
    expect(d.setServerHelpOpen).toHaveBeenCalledOnce();
    expect(d.setServerHelpOpen).toHaveBeenCalledWith(true);
  });

  it('stops a running watchdog when main reports a start', () => {
    vi.useFakeTimers();
    const { hook, d } = render({ serverOnline: false });
    act(() => { vi.advanceTimersByTime(6_000); });
    hook.rerender({ ...d, serverBusy: true });
    act(() => { vi.advanceTimersByTime(12_000); });
    expect(d.setServerHelpOpen).not.toHaveBeenCalled();
  });

  it('redirects to Settings when config_ready is explicitly false (Electron)', () => {
    const { d } = render({ serverOnline: true, health: { config_ready: false } });
    expect(d.setSettingsSection).toHaveBeenCalledWith('agent');
    expect(d.setSettingsOpen).toHaveBeenCalledWith(true);
  });

  it('does not redirect on undefined config_ready or on web', () => {
    const a = render({ serverOnline: true, health: {} });
    expect(a.d.setSettingsOpen).not.toHaveBeenCalled();

    hostMock.host.isWeb = true;
    const b = render({ serverOnline: true, health: { config_ready: false } });
    expect(b.d.setSettingsOpen).not.toHaveBeenCalled();
  });

  it('selects the existing general project as the default', () => {
    const general = { id: 'g', name: 'general' };
    const { d } = render({ serverOnline: true, projects: [general] });
    expect(d.setSelectedProject).toHaveBeenCalledWith(general);
    expect(apiMock.createProject).not.toHaveBeenCalled();
  });

  /* ENG-4943: in MindsHub mode the person's own General is `_general-<id>`,
     flagged is_default. Looking for `general` by name created a second one. */
  it('selects the own General by is_default and creates nothing', () => {
    const own = { id: 'o', name: '_general-abc', display_name: 'General', is_default: true };
    const orgGeneral = { id: 'g', name: 'general', is_default: false };
    const { d } = render({ serverOnline: true, projects: [orgGeneral, own] });
    expect(d.setSelectedProject).toHaveBeenCalledWith(own);
    expect(apiMock.createProject).not.toHaveBeenCalled();
  });

  it('bootstraps general when missing, then selects it', async () => {
    let hook;
    await act(async () => {
      ({ hook } = render({ serverOnline: true, projects: [{ id: 'x', name: 'other' }] }));
    });
    expect(apiMock.createProject).toHaveBeenCalledWith('general');
    // fetchProjects → setProjects + setSelectedProject(created) happen in the async IIFE
    await act(async () => {});
    expect(apiMock.fetchProjects).toHaveBeenCalled();
  });

  it('does not override a project the user already picked', () => {
    const { d } = render({ serverOnline: true, projects: [{ id: 'g', name: 'general' }], selectedProject: { id: 'x' } });
    expect(d.setSelectedProject).not.toHaveBeenCalled();
  });

  /* A project link the caller can't open, and a bare /projects, both end on
     route 'projects' with no selection; defaulting to general there would push
     general's URL over that route. */
  it('does not default to general on the projects route', () => {
    const general = { id: 'g', name: 'general' };
    const { d } = render({ serverOnline: true, route: 'projects', projects: [general], selectedProject: null });
    expect(d.setSelectedProject).not.toHaveBeenCalled();
    expect(apiMock.createProject).not.toHaveBeenCalled();
  });

  it('still defaults to general on Home after the projects route left the one-shot unused', () => {
    const general = { id: 'g', name: 'general' };
    const setSelectedProject = vi.fn();
    const props = { ...baseDeps(), serverOnline: true, projects: [general], selectedProject: null, setSelectedProject };
    const hook = renderHook((p) => useBootDecisions(p), { initialProps: { ...props, route: 'projects' } });
    expect(setSelectedProject).not.toHaveBeenCalled();

    hook.rerender({ ...props, route: 'home' });
    expect(setSelectedProject).toHaveBeenCalledWith(general);
  });
});
