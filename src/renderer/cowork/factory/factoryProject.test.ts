import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { factorySourceProject, onFactoryProjectPicked, pickFactoryProject, readFactoryProject, useFactoryProject } from './factoryProject';

const runs = (...ids: string[]) => (id: string) => ids.includes(id);

beforeEach(() => { localStorage.clear(); });
afterEach(() => { vi.restoreAllMocks(); });

describe("Factory's project", () => {
  it('keeps the last pick per account, across a reload of the window', () => {
    expect(readFactoryProject('account-a')).toBeNull();
    pickFactoryProject('account-a', 'p2');
    pickFactoryProject('account-b', 'p3');
    expect(readFactoryProject('account-a')).toBe('p2');
    expect(readFactoryProject('account-b')).toBe('p3');
    expect(localStorage.getItem('factory.project.account-a')).toBe('p2');
  });

  it("tells only the same account's readers, and only when the pick changes", () => {
    const heard = vi.fn();
    const other = vi.fn();
    const stop = onFactoryProjectPicked('account-a', heard);
    onFactoryProjectPicked('account-b', other);
    pickFactoryProject('account-a', 'p2');
    pickFactoryProject('account-a', 'p2');
    expect(heard).toHaveBeenCalledTimes(1);
    expect(heard).toHaveBeenCalledWith('p2', {});
    expect(other).not.toHaveBeenCalled();
    stop();
    pickFactoryProject('account-a', 'p1');
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it("tells its readers a follow from the user's own pick", () => {
    const heard = vi.fn();
    onFactoryProjectPicked('account-a', heard);
    pickFactoryProject('account-a', 'p2', { source: 'follow' });
    pickFactoryProject('account-a', 'p3');
    expect(heard.mock.calls).toEqual([['p2', { source: 'follow' }], ['p3', {}]]);
  });

  it('rerenders its hook on a pick', () => {
    const { result } = renderHook(() => useFactoryProject('account-a'));
    expect(result.current).toBeNull();
    act(() => { pickFactoryProject('account-a', 'p2'); });
    expect(result.current).toBe('p2');
  });

  it('tells no reader of a pick the storage refused, so none follows a project it cannot read back', () => {
    const heard = vi.fn();
    onFactoryProjectPicked('account-a', heard);
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    pickFactoryProject('account-a', 'p2');
    expect(heard).not.toHaveBeenCalled();
    expect(readFactoryProject('account-a')).toBeNull();
  });
});

describe('the project Factory opens on', () => {
  const cowork = () => 'cowork-project';

  it("is the work item's or agent's on screen, before the route's, the pick and Cowork's", () => {
    expect(factorySourceProject({ onScreen: 'item', route: 'route', picked: 'picked', cowork }, runs('picked'))).toBe('item');
  });

  it("is the route's own project before the pick", () => {
    expect(factorySourceProject({ route: 'route', picked: 'picked', cowork }, runs('picked'))).toBe('route');
  });

  it("is the user's last pick in Factory before the project last open in Cowork mode", () => {
    const coworkRead = vi.fn(cowork);
    expect(factorySourceProject({ picked: 'picked', cowork: coworkRead }, runs('picked'))).toBe('picked');
    expect(coworkRead).not.toHaveBeenCalled();
  });

  it("falls back to Cowork's project when Cowork can no longer run the pick", () => {
    expect(factorySourceProject({ picked: 'gone', cowork }, runs('cowork-project'))).toBe('cowork-project');
  });

  it("is Cowork's project with no pick, and undefined with none at all", () => {
    expect(factorySourceProject({ picked: null, cowork }, runs())).toBe('cowork-project');
    expect(factorySourceProject({ cowork: () => null }, runs())).toBeUndefined();
  });
});
