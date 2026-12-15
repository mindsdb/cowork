// The person's saved doc themes: read once, shared by every open doc pane, and
// changed by a save or a delete without reading them again.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

vi.mock('./docApi');

import * as api from './docApi';
import {
  getDocThemes, loadDocThemes, overwriteDocTheme, removeDocTheme, resetDocThemes, resetDocThemesForTests, saveDocTheme, useDocThemes,
} from './docThemesStore';

const THEME = { name: 'Night', font: 'inter', text: '#e6e6e6', background: '#101010', pageWidth: 760, tabs: 'left' };
const NIGHT = { id: 'th_1', ...THEME };
// A row as the server sends it (DocThemeResponse, camelCase).
const ROW = { ...NIGHT, createdAt: '2026-12-14T10:00:00Z' };

beforeEach(() => {
  resetDocThemesForTests();
  api.resetDocApi();
});

describe('saved doc themes', () => {
  it('are read once and shared by every pane', async () => {
    api.fetchDocThemes.mockResolvedValue([ROW]);
    const first = renderHook(() => useDocThemes(true));
    const second = renderHook(() => useDocThemes(true));
    await waitFor(() => expect(first.result.current.status).toBe('ready'));
    expect(second.result.current).toEqual({ status: 'ready', themes: [NIGHT] });
    await act(() => loadDocThemes());
    expect(api.fetchDocThemes).toHaveBeenCalledTimes(1);
  });

  it('are read again by the next panel opened, which shows the list it had meanwhile', async () => {
    api.fetchDocThemes.mockResolvedValueOnce([ROW]);
    const first = renderHook(() => useDocThemes(true));
    await waitFor(() => expect(first.result.current.status).toBe('ready'));
    first.unmount();
    let answer;
    api.fetchDocThemes.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    const next = renderHook(() => useDocThemes(true));
    expect(next.result.current).toEqual({ status: 'ready', themes: [NIGHT] });
    await act(async () => answer([{ ...ROW, font: 'mono' }]));
    expect(next.result.current.themes).toEqual([{ ...NIGHT, font: 'mono' }]);
  });

  it('are not read while no panel is open', () => {
    renderHook(() => useDocThemes(false));
    expect(api.fetchDocThemes).not.toHaveBeenCalled();
  });

  it('leave out a row that is not a valid theme', async () => {
    api.fetchDocThemes.mockResolvedValue([ROW, { ...ROW, id: 'th_2', pageWidth: 5 }, { ...ROW, id: undefined }]);
    await loadDocThemes();
    expect(getDocThemes().themes).toEqual([NIGHT]);
  });

  it('take a save and a delete from their answers, without reading the list again', async () => {
    api.createDocTheme.mockResolvedValue(ROW);
    api.deleteDocTheme.mockResolvedValue(null);
    await loadDocThemes();
    await expect(saveDocTheme(THEME)).resolves.toEqual(NIGHT);
    expect(api.createDocTheme).toHaveBeenCalledWith(THEME);
    expect(getDocThemes()).toEqual({ status: 'ready', themes: [NIGHT] });
    await removeDocTheme('th_1');
    expect(api.deleteDocTheme).toHaveBeenCalledWith('th_1');
    expect(getDocThemes()).toEqual({ status: 'ready', themes: [] });
    expect(api.fetchDocThemes).toHaveBeenCalledTimes(1);
  });

  it('take an overwrite from its answer, in its place in the list', async () => {
    const paper = { ...NIGHT, id: 'th_2', name: 'Paper' };
    api.fetchDocThemes.mockResolvedValue([ROW, paper]);
    api.updateDocTheme.mockResolvedValue({ ...ROW, font: 'mono' });
    await loadDocThemes();
    await expect(overwriteDocTheme('th_1', { ...THEME, font: 'mono' })).resolves.toEqual({ ...NIGHT, font: 'mono' });
    expect(api.updateDocTheme).toHaveBeenCalledWith('th_1', { ...THEME, font: 'mono' });
    expect(getDocThemes().themes).toEqual([{ ...NIGHT, font: 'mono' }, paper]);
    expect(api.fetchDocThemes).toHaveBeenCalledTimes(1);
  });

  it('never let a read started before a save land over it', async () => {
    let answer;
    api.fetchDocThemes.mockResolvedValueOnce([]).mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    api.createDocTheme.mockResolvedValue(ROW);
    await loadDocThemes();
    const older = loadDocThemes({ force: true });
    await saveDocTheme(THEME);
    answer([]);
    await older;
    expect(getDocThemes().themes).toEqual([NIGHT]);
  });

  it('are empty when the list fails to load, and read again the next time', async () => {
    api.fetchDocThemes.mockRejectedValueOnce(new Error('down')).mockResolvedValueOnce([ROW]);
    await loadDocThemes();
    expect(getDocThemes()).toEqual({ status: 'error', themes: [] });
    await loadDocThemes();
    expect(getDocThemes()).toEqual({ status: 'ready', themes: [NIGHT] });
  });

  it('keep the list they had when a reread fails', async () => {
    api.fetchDocThemes.mockResolvedValueOnce([ROW]).mockRejectedValueOnce(new Error('down'));
    await loadDocThemes();
    await loadDocThemes({ force: true });
    expect(getDocThemes()).toEqual({ status: 'ready', themes: [NIGHT] });
  });

  it('are dropped by a reset (sign-out, another organization), and a read started before it never lands', async () => {
    api.fetchDocThemes.mockResolvedValueOnce([ROW]);
    await loadDocThemes();
    resetDocThemes();
    expect(getDocThemes()).toEqual({ status: 'idle', themes: [] });
    let answer;
    api.fetchDocThemes.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    const late = loadDocThemes();
    resetDocThemes();
    answer([ROW]);
    await late;
    expect(getDocThemes()).toEqual({ status: 'idle', themes: [] });
    api.fetchDocThemes.mockResolvedValueOnce([]);
    await loadDocThemes();
    expect(getDocThemes()).toEqual({ status: 'ready', themes: [] });
    expect(api.fetchDocThemes).toHaveBeenCalledTimes(3);
  });

  it('pass a failed save on without rereading', async () => {
    api.fetchDocThemes.mockResolvedValue([]);
    api.createDocTheme.mockRejectedValue(Object.assign(new Error('Name taken'), { status: 409 }));
    await loadDocThemes();
    await expect(saveDocTheme(THEME)).rejects.toThrow('Name taken');
    expect(api.fetchDocThemes).toHaveBeenCalledTimes(1);
  });
});
