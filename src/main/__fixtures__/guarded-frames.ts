import type { GuardedFrame } from '../document-preview-guard';

/* What Electron throws when a property of a frame whose render frame is gone is read. */
export const DISPOSED = 'Render frame was disposed before WebFrameMain could be accessed';

const fail = (): never => { throw new Error(DISPOSED); };

/* A frame whose render frame is gone: every read but the id throws. */
export function disposedFrame(frameTreeNodeId: number): GuardedFrame {
  return { frameTreeNodeId, get name() { return fail(); }, get url() { return fail(); }, get parent() { return fail(); } };
}

/* A frame whose every property throws, the id included. */
export function unreadableFrame(): GuardedFrame {
  return { get frameTreeNodeId() { return fail(); }, get name() { return fail(); }, get url() { return fail(); }, get parent() { return fail(); } };
}
