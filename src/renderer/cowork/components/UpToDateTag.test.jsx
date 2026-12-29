import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { SAVED_FLASH_MS, useSaveStatus } from './UpToDateTag';

describe('useSaveStatus', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  const setup = () => renderHook(({ busy, failed }) => useSaveStatus(busy, failed), { initialProps: { busy: false, failed: false } });

  it('says saving, then saved for a moment', () => {
    const { result, rerender } = setup();
    expect(result.current).toBeNull();
    rerender({ busy: true, failed: false });
    expect(result.current).toBe('saving');
    rerender({ busy: false, failed: false });
    expect(result.current).toBe('saved');
    act(() => { vi.advanceTimersByTime(SAVED_FLASH_MS); });
    expect(result.current).toBeNull();
  });

  it('drops saved when the next save starts, and stays quiet after it fails', () => {
    const { result, rerender } = setup();
    rerender({ busy: true, failed: false });
    rerender({ busy: false, failed: false });
    expect(result.current).toBe('saved');
    rerender({ busy: true, failed: false });
    expect(result.current).toBe('saving');
    rerender({ busy: false, failed: true });
    expect(result.current).toBeNull();
    rerender({ busy: false, failed: false });
    expect(result.current).toBeNull();
  });
});
