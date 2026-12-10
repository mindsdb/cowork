import { describe, it, expect, beforeEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';

import { useUsageBarDismiss, resetUsageBarDismissForTests } from './usageBarDismiss';

beforeEach(() => resetUsageBarDismissForTests());

const mount = (props) => renderHook((p) => useUsageBarDismiss(p), { initialProps: props });

describe('useUsageBarDismiss', () => {
  it('switches to the new organization\'s dismissals without remounting', () => {
    const view = mount({ scope: 'org-a' });
    act(() => view.result.current[1]('free_low'));
    expect(view.result.current[0]).toEqual(['free_low']);

    view.rerender({ scope: 'org-b' });
    expect(view.result.current[0]).toEqual([]);

    view.rerender({ scope: 'org-a' });
    expect(view.result.current[0]).toEqual(['free_low']);
  });

  it('forgets an organization\'s dismissals for good once usage is healthy', () => {
    const view = mount({ scope: 'org-a' });
    act(() => view.result.current[1]('free_low'));

    view.rerender({ scope: 'org-a', resetWhenClear: true });
    expect(view.result.current[0]).toEqual([]);
    view.unmount();

    // The next launch reads storage: the closed warning must not come back closed.
    expect(mount({ scope: 'org-a' }).result.current[0]).toEqual([]);
  });

  it('leaves another organization\'s dismissals alone when this one is healthy', () => {
    const a = mount({ scope: 'org-a' });
    act(() => a.result.current[1]('balance_low:0'));
    a.unmount();

    mount({ scope: 'org-b', resetWhenClear: true });
    expect(mount({ scope: 'org-a' }).result.current[0]).toEqual(['balance_low:0']);
  });
});
