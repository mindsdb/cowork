// The two native boundaries the renderer test cannot see.
//
// `host.test.ts` stubs the bridge, so it proves the renderer picks the right
// method — and nothing more. Dropping the "a person chose this" flag in preload
// or in the IPC handler stays type-correct, keeps `canPickOrganization()` true
// and leaves the picker on screen, while the entitlement fallback silently
// overrides the answer again. That is this ticket's original defect, restored
// at a layer no existing test looks at (ENG-2199).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { IPC } from '../shared/ipc-channels';

const invoke = vi.hoisted(() => vi.fn(async () => ({ ok: true })));
const exposed = vi.hoisted(() => ({ current: null as Record<string, any> | null }));

vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: (_name: string, api: Record<string, any>) => { exposed.current = api; },
  },
  ipcRenderer: { invoke, on: vi.fn(), removeListener: vi.fn(), send: vi.fn() },
  webUtils: { getPathForFile: vi.fn() },
}));

describe('preload carries the explicit pick', () => {
  beforeEach(async () => {
    invoke.mockClear();
    vi.resetModules();
    await import('./preload');
  });

  it('exposes the capability method an older shell does not have', () => {
    expect(typeof exposed.current?.mindshubFinalizeChosen).toBe('function');
  });

  it('appends the flag itself, so the renderer cannot forget it', async () => {
    await exposed.current!.mindshubFinalizeChosen('org-beta');
    // The literal `true` is the point: this method exists precisely so the
    // flag is not something a caller has to remember to pass.
    expect(invoke).toHaveBeenCalledWith(IPC.MINDSHUB_FINALIZE, 'org-beta', true);
  });

  it('leaves the original method able to send no pick at all', async () => {
    await exposed.current!.mindshubFinalize();
    expect(invoke).toHaveBeenCalledWith(IPC.MINDSHUB_FINALIZE, undefined, undefined);
  });
});

describe('the finalize IPC handler forwards the flag', () => {
  /*
   * Read from source rather than executed: `app.ts` registers every handler
   * in the app at import and pulls in Electron, the server process and the
   * installer with them. The seam being guarded is one argument crossing one
   * boundary, and `organizationLabelSurfaces.test.js` already establishes
   * source reading as how this repo pins a wiring seam a unit test walks past.
   */
  const src = readFileSync(resolve(__dirname, 'app.ts'), 'utf-8');
  const start = src.indexOf('ipcMain.handle(IPC.MINDSHUB_FINALIZE');
  const handler = start < 0 ? '' : src.slice(start, src.indexOf('\n  });', start));

  /**
   * Just the arguments of the `selectEntitledOrg(...)` call, not everything
   * after it. Scoping matters: with the wider slice, deleting the forwarding
   * and leaving any later mention of the name — a comment is enough — left
   * this green while the flag was being dropped.
   */
  const selectCall = (() => {
    const at = handler.indexOf('selectEntitledOrg(');
    if (at < 0) return '';
    const end = handler.indexOf('});', at);
    return end < 0 ? handler.slice(at) : handler.slice(at, end + 3);
  })();

  it('locates the handler at all, so the assertions below are not vacuous', () => {
    expect(start).toBeGreaterThan(-1);
    expect(selectCall).toContain('selectEntitledOrg(');
  });

  it('accepts the flag off the wire', () => {
    expect(handler).toMatch(/chosenByUser\??:\s*boolean/);
  });

  it('passes it into selectEntitledOrg rather than dropping it', () => {
    expect(selectCall).toMatch(/chosenByUser\s*:/);
  });

  it('compares it strictly, so a truthy non-boolean cannot arm the flag', () => {
    // `Boolean(chosenByUser)` would treat the string "false" as a choice.
    expect(selectCall).toMatch(/chosenByUser:\s*chosenByUser === true/);
  });
});

describe('the finalize IPC handler moves the sidecar with the placement that waits for a start', () => {
  /*
   * Read from source for the same reason as above. A sign-in that lands while
   * the sidecar starts must wait for that start and move the sidecar onto this
   * account; a guard that answers "not placed" for any start in flight failed
   * every such sign-in, and a handler that ignores the move's data-root change
   * left the previous account's drafts on screen. finalizeSignIn
   * (finalize-sign-in.ts) runs the steps in order; app.ts wires the move and
   * the commit in, so this pins that wiring.
   */
  const src = readFileSync(resolve(__dirname, 'app.ts'), 'utf-8');
  const start = src.indexOf('ipcMain.handle(IPC.MINDSHUB_FINALIZE');
  const handler = start < 0 ? '' : src.slice(start, src.indexOf('\n  });', start));
  const between = (from: string, to: string) => {
    const at = handler.indexOf(from);
    const end = handler.indexOf(to, at);
    return at < 0 || end < 0 ? '' : handler.slice(at, end);
  };
  const move = between('moveSidecar:', 'awaitSignOutFlush:');
  const commit = between('commit:', 'hasTermsConsent:');

  it('locates the move and the commit at all, so the assertions below are not vacuous', () => {
    expect(handler).toContain('finalizeSignIn({');
    expect(move).toContain('moveSidecar:');
    expect(commit).toContain('commitMindsSignIn()');
  });

  it('waits on placeSidecarOnCurrentAccountRoot, not the boolean guard that refuses a start in flight', () => {
    expect(move).toMatch(/await placeSidecarOnCurrentAccountRoot\(\)/);
    expect(handler).not.toContain('ensureSidecarOnCurrentAccountRoot');
  });

  it('fails the sign-in only when the move fails', () => {
    expect(move).toMatch(/return placement\.kind !== 'move-failed';/);
  });

  it('reloads the windows when the move changed the data root', () => {
    expect(move).toMatch(/movedDataRoot = placement\.kind === 'placed' && placement\.movedDataRoot/);
    expect(commit).toMatch(/dataRootChanged: dataRootChanged \|\| movedDataRoot/);
  });
});
