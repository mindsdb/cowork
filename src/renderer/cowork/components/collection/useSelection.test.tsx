// Select mode for collections (ENG-4937): the pure set helpers, and the hook's
// rule that a selection is always read through the items shown.
import { describe, it, expect } from 'vitest';
import { act, fireEvent, renderHook } from '@testing-library/react';

import { selectedAmong, selectionState, toggleId, useSelection } from './useSelection';

describe('selection helpers', () => {
  it('toggleId adds a missing id and removes a present one, without mutating', () => {
    const start = new Set(['a']);
    expect([...toggleId(start, 'b')]).toEqual(['a', 'b']);
    expect([...toggleId(start, 'a')]).toEqual([]);
    expect([...start]).toEqual(['a']);
  });

  it('selectedAmong keeps only ids still shown, in the order shown', () => {
    expect(selectedAmong(new Set(['c', 'a', 'gone']), ['a', 'b', 'c'])).toEqual(['a', 'c']);
  });

  it('selectionState reads none, some or all', () => {
    expect(selectionState(0, 3)).toBe('none');
    expect(selectionState(2, 3)).toBe('some');
    expect(selectionState(3, 3)).toBe('all');
    expect(selectionState(0, 0)).toBe('none');
  });
});

describe('useSelection', () => {
  it('toggles items, selects all shown, and clears when all are selected', () => {
    const { result } = renderHook(() => useSelection(['a', 'b', 'c']));
    act(() => result.current.toggleActive());
    act(() => result.current.toggle('b'));
    expect(result.current.ids).toEqual(['b']);
    act(() => result.current.toggleAll());
    expect(result.current.ids).toEqual(['a', 'b', 'c']);
    act(() => result.current.toggleAll());
    expect(result.current.count).toBe(0);
  });

  it('drops an item that leaves the list from the count and from the ids', () => {
    const { result, rerender } = renderHook(({ ids }) => useSelection(ids), {
      initialProps: { ids: ['a', 'b', 'c'] },
    });
    act(() => result.current.toggleActive());
    act(() => result.current.toggleAll());
    rerender({ ids: ['a', 'c'] });
    expect(result.current.ids).toEqual(['a', 'c']);
    expect(result.current.total).toBe(2);
  });

  it('leaving select mode forgets the selection; Esc leaves it too', () => {
    const { result } = renderHook(() => useSelection(['a', 'b']));
    act(() => result.current.toggleActive());
    act(() => result.current.toggle('a'));
    act(() => result.current.toggleActive());
    expect(result.current.active).toBe(false);
    act(() => result.current.toggleActive());
    expect(result.current.count).toBe(0);

    act(() => result.current.toggle('b'));
    act(() => { fireEvent.keyDown(window, { key: 'Escape' }); });
    expect(result.current.active).toBe(false);
    expect(result.current.count).toBe(0);
  });

  it('leaves Esc to an open dialog', () => {
    const { result } = renderHook(() => useSelection(['a']));
    act(() => result.current.toggleActive());
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    document.body.appendChild(dialog);
    act(() => { fireEvent.keyDown(window, { key: 'Escape' }); });
    expect(result.current.active).toBe(true);
    dialog.remove();
  });
});
