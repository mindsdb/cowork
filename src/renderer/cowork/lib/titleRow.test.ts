import { afterEach, describe, expect, it, vi } from 'vitest';

import { host } from '../../platform/host';
import { reportTitleRow } from './titleRow';

afterEach(() => { vi.restoreAllMocks(); document.body.innerHTML = ''; delete document.body.dataset.theme; });

describe('reportTitleRow', () => {
  it('reports the theme and the height of the row on screen', () => {
    vi.spyOn(host, 'hasWindowButtonOverlay').mockReturnValue(true);
    const report = vi.spyOn(host, 'reportTitleRow').mockImplementation(() => {});
    reportTitleRow();
    expect(report).toHaveBeenLastCalledWith({ theme: 'dark', height: 48 });
    document.body.dataset.theme = 'light';
    document.body.innerHTML = '<div class="app-titlebar"></div>';
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(64);
    reportTitleRow();
    expect(report).toHaveBeenLastCalledWith({ theme: 'light', height: 64 });
    /* The phone layout, which a zoomed window gets, has a bar of its own. */
    document.body.innerHTML = '<header class="mshell__top"></header>';
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(56);
    reportTitleRow();
    expect(report).toHaveBeenLastCalledWith({ theme: 'light', height: 56 });
  });

  it('reports nothing where the window buttons are not drawn over the page', () => {
    const report = vi.spyOn(host, 'reportTitleRow').mockImplementation(() => {});
    reportTitleRow();
    expect(report).not.toHaveBeenCalled();
  });
});
