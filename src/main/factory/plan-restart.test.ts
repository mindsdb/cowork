import { describe, expect, it, vi } from 'vitest';
import type { HeldPlanGo } from '../../shared/factory-contract';
import type { ResumeResult } from '../../shared/factory-launch';
import { createPlanRestart, heldGoText, type AgentRestart } from './plan-restart';

vi.mock('../../shared/diagnostics', () => ({ diagnostic: vi.fn() }));

const SESSION = '9e4a6b1c-2d3e-4f50-8a61-7b8c9d0e1f23';
const OTHER = '1b2c3d4e-5f60-4a71-8b82-9c0d1e2f3a45';
const REQUEST = { sessionId: SESSION, launchSeq: 41 };
/* The line a held go carries, which is the sidecar's to word. */
const GO_LINE = 'Your plan has the go. Go on to Code.';
const GO: HeldPlanGo = { permission_mode: 'acceptEdits', line: GO_LINE, note: null };

/* The launcher's answer for a restart that ended the launch's process, and
   for one that found none to end. */
const afterEnd = (result: ResumeResult): AgentRestart => ({ ended: true, result });
const endedNothing = (reason: 'not_found' | 'unavailable'): AgentRestart => ({ ended: false, result: { ok: false, reason } });

function setup(restartResult: AgentRestart = afterEnd({ ok: true })) {
  const restart = vi.fn<(sessionId: string, launchSeq: number) => Promise<AgentRestart>>(async () => restartResult);
  const type = vi.fn<(sessionId: string, launchSeq: number, text: string) => Promise<boolean>>(async () => true);
  const untyped = vi.fn<(sessionId: string, launchSeq: number, text: string) => void>();
  const planRestart = createPlanRestart({ restart, typeWhenReady: type, untyped });
  return { restart, type, untyped, planRestart };
}

describe('the restart of an agent whose plan approval the sidecar holds', () => {
  it('restarts the launch the request names, with no wait', async () => {
    const { restart, planRestart } = setup();
    await expect(planRestart.request(REQUEST)).resolves.toEqual({ kind: 'restarted' });
    expect(restart).toHaveBeenCalledExactlyOnceWith(SESSION, 41);
  });

  it("answers a second request for the same agent and launch with the first one's outcome, and ends nothing", async () => {
    const { restart, planRestart } = setup();
    let finish!: (result: AgentRestart) => void;
    restart.mockImplementationOnce(() => new Promise<AgentRestart>((resolve) => { finish = resolve; }));
    /* One request while the first restart is still under way, and one after it. */
    const first = planRestart.request(REQUEST);
    const second = planRestart.request({ ...REQUEST });
    finish(afterEnd({ ok: true }));
    await expect(first).resolves.toEqual({ kind: 'restarted' });
    await expect(second).resolves.toEqual({ kind: 'restarted' });
    await expect(planRestart.request(REQUEST)).resolves.toEqual({ kind: 'restarted' });
    expect(restart).toHaveBeenCalledOnce();
  });

  it('restarts again for a later launch of the agent, and for another agent on the same launch', async () => {
    const { restart, planRestart } = setup();
    await planRestart.request(REQUEST);
    await planRestart.request({ sessionId: SESSION, launchSeq: 44 });
    await planRestart.request({ sessionId: OTHER, launchSeq: 41 });
    expect(restart.mock.calls).toEqual([[SESSION, 41], [SESSION, 44], [OTHER, 41]]);
  });

  /* The launch's tab wasn't ready, or Cowork was stopping its agents: the
     restart ended nothing, so the next request for the launch tries again. */
  it.each(['not_found', 'unavailable'] as const)('restarts on a second request after one that answered %s and ended nothing', async (reason) => {
    const { restart, planRestart } = setup();
    restart.mockResolvedValueOnce(endedNothing(reason));
    await expect(planRestart.request(REQUEST)).resolves.toEqual({ kind: 'not_restarted', reason, ended: false });
    await expect(planRestart.request(REQUEST)).resolves.toEqual({ kind: 'restarted' });
    expect(restart.mock.calls).toEqual([[SESSION, 41], [SESSION, 41]]);
  });

  /* The restart ended the process: the launch is over, so no later request
     for it ends anything, whatever the relaunch answered. */
  it.each([
    ['started the agent again', afterEnd({ ok: true }), { kind: 'restarted' }],
    ['ended the process and then its relaunch refused', afterEnd({ ok: false, reason: 'not_resumable' }),
      { kind: 'not_restarted', reason: 'not_resumable', ended: true }],
  ] as const)('answers a second request after one that %s with its outcome, and ends nothing', async (_name, answer, outcome) => {
    const { restart, planRestart } = setup();
    restart.mockResolvedValueOnce(answer);
    await expect(planRestart.request(REQUEST)).resolves.toEqual(outcome);
    await expect(planRestart.request(REQUEST)).resolves.toEqual(outcome);
    expect(restart).toHaveBeenCalledOnce();
  });

  it('answers a restart that threw as unavailable after the end, and keeps it for a second request', async () => {
    const { restart, planRestart } = setup();
    restart.mockRejectedValueOnce(new Error('preflight failed'));
    await expect(planRestart.request(REQUEST)).resolves.toEqual({ kind: 'not_restarted', reason: 'unavailable', ended: true });
    await expect(planRestart.request(REQUEST)).resolves.toEqual({ kind: 'not_restarted', reason: 'unavailable', ended: true });
    expect(restart).toHaveBeenCalledOnce();
  });
});

describe("a held plan's go after the start again", () => {
  it("types the go's line into the new launch, then the approval's note after a blank line", async () => {
    const { type, untyped, planRestart } = setup();
    await planRestart.heldGoStarted({ sessionId: SESSION, launchSeq: 43, go: { ...GO, note: 'Run the migration first.' } });
    expect(type).toHaveBeenCalledExactlyOnceWith(SESSION, 43, `${GO_LINE}\n\nRun the migration first.`);
    expect(untyped).not.toHaveBeenCalled();
  });

  it('types each launch once, and the line alone for an approval with no note', async () => {
    const { type, planRestart } = setup();
    await planRestart.heldGoStarted({ sessionId: SESSION, launchSeq: 43, go: GO });
    await planRestart.heldGoStarted({ sessionId: SESSION, launchSeq: 43, go: GO });
    expect(type).toHaveBeenCalledExactlyOnceWith(SESSION, 43, GO_LINE);
  });

  it.each([
    ['answered that Enter never landed', async () => false],
    ['threw', async () => { throw new Error('no terminal'); }],
  ])("hands the page the text of a go whose typing %s, and doesn't type it again", async (_name, typing) => {
    const { type, untyped, planRestart } = setup();
    type.mockImplementationOnce(typing);
    const go = { ...GO, note: 'Keep the old flag.' };
    await planRestart.heldGoStarted({ sessionId: SESSION, launchSeq: 43, go });
    await planRestart.heldGoStarted({ sessionId: SESSION, launchSeq: 43, go });
    expect(type).toHaveBeenCalledOnce();
    expect(untyped).toHaveBeenCalledExactlyOnceWith(SESSION, 43, `${GO_LINE}\n\nKeep the old flag.`);
    /* The next launch with a held go is another start, which types its own line. */
    await planRestart.heldGoStarted({ sessionId: SESSION, launchSeq: 44, go: GO });
    expect(type).toHaveBeenLastCalledWith(SESSION, 44, GO_LINE);
    expect(untyped).toHaveBeenCalledOnce();
  });

  it('joins the note after a blank line, and leaves the line alone with none', () => {
    expect(heldGoText(GO, null)).toBe(GO_LINE);
    expect(heldGoText(GO, '')).toBe(GO_LINE);
    expect(heldGoText(GO, 'Split it.')).toBe(`${GO_LINE}\n\nSplit it.`);
  });
});
