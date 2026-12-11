import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { LOCATION_FILTER, matchesLocation, useLocationFilter } from './locationFilter';
import { markCloud } from './cloudItems';

const local = { id: 'l' };
const cloud = markCloud({ id: 'c' });

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('matchesLocation', () => {
  it('shows both everywhere, one side otherwise', () => {
    expect([local, cloud].filter((i) => matchesLocation(i, LOCATION_FILTER.ALL))).toEqual([local, cloud]);
    expect([local, cloud].filter((i) => matchesLocation(i, LOCATION_FILTER.LOCAL))).toEqual([local]);
    expect([local, cloud].filter((i) => matchesLocation(i, LOCATION_FILTER.CLOUD))).toEqual([cloud]);
  });
});

describe('useLocationFilter', () => {
  it('offers no facet and shows everything without a cloud', () => {
    localStorage.setItem('anton:location-filter:projects', 'cloud');
    const { result } = renderHook(() => useLocationFilter('projects', false));
    expect(result.current.facet).toBe(false);
    expect(result.current.value).toBe(LOCATION_FILTER.ALL);
    expect(result.current.showsCloud).toBe(true);
  });

  it('offers the three choices and remembers one per page', () => {
    const { result } = renderHook(() => useLocationFilter('projects', true));
    expect(result.current.facet.options.map((o) => o.label)).toEqual(['Everywhere', 'This computer', 'Cloud']);
    act(() => result.current.facet.onChange(LOCATION_FILTER.LOCAL));
    expect(result.current.value).toBe(LOCATION_FILTER.LOCAL);
    expect(result.current.showsCloud).toBe(false);
    expect(localStorage.getItem('anton:location-filter:projects')).toBe('local');
    // Another page keeps its own.
    expect(renderHook(() => useLocationFilter('scheduled', true)).result.current.value).toBe(LOCATION_FILTER.ALL);
    // A later visit starts where it was left.
    expect(renderHook(() => useLocationFilter('projects', true)).result.current.value).toBe(LOCATION_FILTER.LOCAL);
    act(() => result.current.reset());
    expect(localStorage.getItem('anton:location-filter:projects')).toBeNull();
  });

  it('still filters when storage is blocked', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    const { result } = renderHook(() => useLocationFilter('artifacts', true));
    expect(result.current.value).toBe(LOCATION_FILTER.ALL);
    act(() => result.current.facet.onChange(LOCATION_FILTER.CLOUD));
    expect(result.current.value).toBe(LOCATION_FILTER.CLOUD);
  });

  it('ignores a stored value it does not know', () => {
    localStorage.setItem('anton:location-filter:projects', 'mars');
    expect(renderHook(() => useLocationFilter('projects', true)).result.current.value).toBe(LOCATION_FILTER.ALL);
  });
});
