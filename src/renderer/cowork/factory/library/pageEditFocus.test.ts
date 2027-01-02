import { act, renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';

import { holdPageEditFocus, usePageEditFocus } from './pageEditFocus';

it('says in every pane that the page’s text has focus until each view let go, once each', () => {
  const page = renderHook(() => usePageEditFocus('one'));
  const other = renderHook(() => usePageEditFocus('two'));
  let first = () => {};
  let second = () => {};
  act(() => { first = holdPageEditFocus('one'); second = holdPageEditFocus('one'); });
  expect([page.result.current, other.result.current]).toEqual([true, false]);
  act(() => { first(); first(); });
  expect(page.result.current).toBe(true);
  act(() => { second(); });
  expect(page.result.current).toBe(false);
});
