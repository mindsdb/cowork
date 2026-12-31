import { beforeEach, describe, expect, it, vi } from 'vitest';
import { diagnostic } from '../../shared/diagnostics';
import type { HeldPlanGo } from '../../shared/factory-contract';
import type { PlanRestartRequest, ResumeResult } from '../../shared/factory-launch';
import { createPlanRestart, heldGoText, type AgentRestart } from './plan-restart';

vi.mock('../../shared/diagnostics', () => ({ diagnostic: vi.fn() }));
beforeEach(() => { vi.mocked(diagnostic).mockClear(); });

/* What each WARNING of a restart that started nothing logged. */
const failures = () => vi.mocked(diagnostic).mock.calls
  .filter(([, level, event]) => level === 'WARNING' && event === 'factory_plan_restart_failed').map(([, , , fields]) => fields);

const SESSION = '9e4a6b1c-2d3e-4f50-8a61-7b8c9d0e1f23';
const OTHER = '1b2c3d4e-5f60-4a71-8b82-9c0d1e2f3a45';
/* The effort and Ultracode the row's plan_restart names. */
const PICKS = { effort: 'high', ultracode: false } as const;
const REQUEST: PlanRestartRequest = { sessionId: SESSION, launchSeq: 41, ...PICKS };
/* The line a held go carries, which is the sidecar's to word. */
const GO_LINE = 'Your plan is approved. Go on to Code.';
const GO: HeldPlanGo = { permission_mode: 'acceptEdits', line: GO_LINE, note: null };

/* The launcher's answer for a restart that ended the launch's process, and
   for one that found none to end. */
const afterEnd = (result: ResumeResult): AgentRestart => ({ ended: true, result });
const endedNothing = (reason: 'not_found' | 'unavailable'): AgentRestart => ({ ended: false, result: { ok: false, reason } });

function setup(restartResult: AgentRestart = afterEnd({ ok: true })) {
  const restart = vi.fn<(request: PlanRestartRequest) => Promise<AgentRestart>>(async () => restartResult);
  const type = vi.fn<(sessionId: string, launchSeq: number, text: string) => Promise<boolean>>(async () => true);
  const typed = vi.fn<(sessionId: string, launchSeq: number) => void>();
  const untyped = vi.fn<(sessionId: string, launchSeq: number, text: string) => void>();
  const typesFixedLine = vi.fn<(sessionId: string, text: string) => void>();
  const planRestart = createPlanRestart({ restart, typeWhenReady: type, typesFixedLine, typed, untyped });
  return { restart, type, typesFixedLine, typed, untyped, planRestart };
}

describe('the restart of an agent whose plan approval the sidecar holds', () => {
  it('restarts the launch the request names on its picks, with no wait', async () => {
    const { restart, planRestart } = setup();
    await expect(planRestart.request({ ...REQUEST, effort: 'xhigh', ultracode: true })).resolves.toEqual({ kind: 'restarted' });
    expect(restart).toHaveBeenCalledExactlyOnceWith({ sessionId: SESSION, launchSeq: 41, effort: 'xhigh', ultracode: true });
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
    await planRestart.request({ ...REQUEST, launchSeq: 44 });
    await planRestart.request({ ...REQUEST, sessionId: OTHER });
    expect(restart.mock.calls.map(([request]) => [request.sessionId, request.launchSeq])).toEqual([[SESSION, 41], [SESSION, 44], [OTHER, 41]]);
  });

  /* The launch's tab wasn't ready, or Cowork was stopping its agents: the
     restart ended nothing, so the next request for the launch tries again. */
  it.each(['not_found', 'unavailable'] as const)('restarts on a second request after one that answered %s and ended nothing', async (reason) => {
    const { restart, planRestart } = setup();
    restart.mockResolvedValueOnce(endedNothing(reason));
    await expect(planRestart.request(REQUEST)).resolves.toEqual({ kind: 'not_restarted', reason, ended: false });
    await expect(planRestart.request(REQUEST)).resolves.toEqual({ kind: 'restarted' });
    expect(restart.mock.calls).toEqual([[REQUEST], [REQUEST]]);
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

  /* Each window asks again for a launch with no process at each change of its
     row, so a not_found logs once for its agent and launch. */
  it('logs a launch that answered not_found once, however many requests ask, and a new launch or agent again', async () => {
    const { restart, planRestart } = setup(endedNothing('not_found'));
    await planRestart.request(REQUEST);
    await planRestart.request({ ...REQUEST });
    expect(restart).toHaveBeenCalledTimes(2);
    expect(failures()).toEqual([{ session_id: SESSION, relaunch_reason: 'not_found', ended: false }]);
    await planRestart.request({ ...REQUEST, launchSeq: 44 });
    await planRestart.request({ ...REQUEST, sessionId: OTHER });
    await planRestart.request({ ...REQUEST, sessionId: OTHER });
    expect(failures()).toEqual([
      { session_id: SESSION, relaunch_reason: 'not_found', ended: false },
      { session_id: SESSION, relaunch_reason: 'not_found', ended: false },
      { session_id: OTHER, relaunch_reason: 'not_found', ended: false },
    ]);
  });

  it('logs every other refusal that ended nothing each time', async () => {
    const { planRestart } = setup(endedNothing('unavailable'));
    await planRestart.request(REQUEST);
    await planRestart.request(REQUEST);
    expect(failures()).toEqual([
      { session_id: SESSION, relaunch_reason: 'unavailable', ended: false },
      { session_id: SESSION, relaunch_reason: 'unavailable', ended: false },
    ]);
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
  it("types the go's line into the new launch, then the approval's note after a blank line, and takes the restart line off once it typed", async () => {
    const { type, typed, untyped, planRestart } = setup();
    let land!: (entered: boolean) => void;
    type.mockImplementationOnce(() => new Promise<boolean>((resolve) => { land = resolve; }));
    const started = planRestart.heldGoStarted({ sessionId: SESSION, launchSeq: 43, go: { ...GO, note: 'Run the migration first.' } });
    expect(type).toHaveBeenCalledExactlyOnceWith(SESSION, 43, `${GO_LINE}\n\nRun the migration first.`);
    /* The restart line stays while the go waits for the launch's hooks. */
    expect(typed).not.toHaveBeenCalled();
    land(true);
    await started;
    expect(typed).toHaveBeenCalledExactlyOnceWith(SESSION, 43);
    expect(untyped).not.toHaveBeenCalled();
  });

  it("records the go it typed as a fixed line of Cowork's, unless it carries the user's note or never typed", async () => {
    const { type, typesFixedLine, planRestart } = setup();
    await planRestart.heldGoStarted({ sessionId: SESSION, launchSeq: 43, go: GO });
    expect(typesFixedLine).toHaveBeenCalledExactlyOnceWith(SESSION, GO_LINE);
    await planRestart.heldGoStarted({ sessionId: SESSION, launchSeq: 44, go: { ...GO, note: 'Run the migration first.' } });
    type.mockResolvedValueOnce(false);
    await planRestart.heldGoStarted({ sessionId: SESSION, launchSeq: 45, go: GO });
    expect(typesFixedLine).toHaveBeenCalledOnce();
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
    const { type, typed, untyped, planRestart } = setup();
    type.mockImplementationOnce(typing);
    const go = { ...GO, note: 'Keep the old flag.' };
    await planRestart.heldGoStarted({ sessionId: SESSION, launchSeq: 43, go });
    await planRestart.heldGoStarted({ sessionId: SESSION, launchSeq: 43, go });
    expect(type).toHaveBeenCalledOnce();
    expect(untyped).toHaveBeenCalledExactlyOnceWith(SESSION, 43, `${GO_LINE}\n\nKeep the old flag.`);
    expect(typed).not.toHaveBeenCalled();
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
