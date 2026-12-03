import { beforeEach, describe, expect, it, vi } from 'vitest';
import { StartRefused } from './private-files';

const diagnostics = vi.hoisted(() => ({ diagnostic: vi.fn() }));
vi.mock('../shared/diagnostics', () => diagnostics);
vi.mock('electron', () => ({ app: { exit: vi.fn() }, dialog: { showErrorBox: vi.fn() } }));

/* What the gate's folder check answers. */
const gate = vi.hoisted(() => ({ refused: null as import('./private-files').StartRefused | null }));
vi.mock('./cowork-home', () => ({ startGateRefusal: () => gate.refused }));

import { passStartGate } from './start-gate';

describe('passStartGate', () => {
  const showErrorBox = vi.fn();
  const exit = vi.fn();

  beforeEach(() => {
    gate.refused = null;
    showErrorBox.mockReset();
    exit.mockReset();
    diagnostics.diagnostic.mockClear();
  });

  it('lets boot go on, showing and logging nothing, while the gate refuses nothing', () => {
    expect(passStartGate({ showErrorBox, exit })).toBe(true);
    expect(showErrorBox).not.toHaveBeenCalled();
    expect(exit).not.toHaveBeenCalled();
    expect(diagnostics.diagnostic).not.toHaveBeenCalled();
  });

  it('shows the refusal, which names the mount’s top, logs it, and exits at once, so boot returns', () => {
    gate.refused = new StartRefused({ kind: 'others-fuse-mount', top: '/home/a/.cowork/accounts/x', folder: '/home/a/.cowork' });

    expect(passStartGate({ showErrorBox, exit })).toBe(false);
    expect(showErrorBox).toHaveBeenCalledWith('Cowork can’t start', expect.stringContaining('another account\'s FUSE mount at \'/home/a/.cowork/accounts/x\' sits at, above or inside \'/home/a/.cowork\''));
    expect(showErrorBox.mock.calls[0][1]).toContain('Unmount it (sudo umount \'/home/a/.cowork/accounts/x\'), or ask an administrator to, then start Cowork again');
    expect(exit).toHaveBeenCalledWith(1);
    expect(diagnostics.diagnostic).toHaveBeenCalledWith('main.start-gate', 'WARNING', 'start_gate_refused_the_start', '[start-gate] refused the start (others-fuse-mount)', gate.refused);
  });

  it('refuses the start where the mount table can’t be read', () => {
    gate.refused = new StartRefused({ kind: 'mount-table-unread' });

    expect(passStartGate({ showErrorBox, exit })).toBe(false);
    expect(showErrorBox.mock.calls[0][1]).toContain('could not read the mount table');
    expect(exit).toHaveBeenCalledWith(1);
  });
});
