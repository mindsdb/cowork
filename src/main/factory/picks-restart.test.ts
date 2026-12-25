import { describe, expect, it, vi } from 'vitest';
import type { PicksRestartRequest, ResumeResult } from '../../shared/factory-launch';
import { createPicksRestart, PICKS_RESTART_KEY_QUIET_MS } from './picks-restart';
import type { AgentRestart } from './plan-restart';
import { fixtureScreens } from '../../../tests/helpers/claudeScreens';
import type { ScreenRead } from './claude-screen';
import { createTypingTurns, type TurnSlot } from './tray-send';

vi.mock('../../shared/diagnostics', () => ({ diagnostic: vi.fn() }));

const SESSION = '9e4a6b1c-2d3e-4f50-8a61-7b8c9d0e1f23';
const AT_REST: PicksRestartRequest = { sessionId: SESSION, launchSeq: 41, now: false };
const NOW: PicksRestartRequest = { ...AT_REST, now: true };
const RESTARTED: AgentRestart = { ended: true, result: { ok: true } };

const REPLAYED = fixtureScreens();
async function shown(label: string) {
  const found = (await REPLAYED).find(replayed => replayed.label === label);
  if (!found) throw new Error(`no recorded screen ${label}`);
  return found;
}

/* The service over one recorded screen of the agent's Terminal. */
async function setup(label = 'idle-after-pong', { keyAge = 60_000, typedDuringRead = false, noTerminal = false } = {}) {
  const { screen, editorMode } = await shown(label);
  const restart = vi.fn<(sessionId: string, launchSeq: number) => Promise<AgentRestart>>(async () => RESTARTED);
  const typingTurns = createTypingTurns();
  const terminal = {
    editorMode: async () => editorMode, inputMark: () => 0, keyAgeMs: () => keyAge,
    screen: async (): Promise<ScreenRead> => ({ kind: 'read', screen }), userKeysSince: () => typedDuringRead,
  };
  const service = createPicksRestart({ restart, terminal: () => noTerminal ? null : terminal, typingTurns });
  return { restart, typingTurns, service };
}

describe("the restart of an agent on the window's saved picks", () => {
  it("restarts an agent whose Terminal waits at an empty prompt", async () => {
    const { restart, service } = await setup();
    await expect(service.request(AT_REST)).resolves.toEqual({ kind: 'restarted' });
    expect(restart).toHaveBeenCalledExactlyOnceWith(SESSION, 41);
  });

  it.each([
    ['wrap-draft', 'unsent_text'], ['multiline-draft', 'unsent_text'], ['bash-dialog', 'terminal_busy'], ['ask-dialog', 'terminal_busy'],
    ['running-empty', 'terminal_busy'], ['history-search', 'terminal_busy'],
  ] as const)('holds the restart on the recorded screen %s, and ends nothing', async (label, reason) => {
    const { restart, service } = await setup(label);
    await expect(service.request(AT_REST)).resolves.toEqual({ kind: 'held', reason });
    expect(restart).not.toHaveBeenCalled();
  });

  it.each([
    ['pressed a key a moment ago', { keyAge: PICKS_RESTART_KEY_QUIET_MS - 1 }], ['typed while main read the screen', { typedDuringRead: true }],
  ])('holds the restart while the user %s', async (_what, typing) => {
    const { restart, service } = await setup('idle-after-pong', typing);
    await expect(service.request(AT_REST)).resolves.toEqual({ kind: 'held', reason: 'terminal_busy' });
    expect(restart).not.toHaveBeenCalled();
  });

  it('holds the restart behind a message Cowork typed and sent, and restarts once the typing it waited for sent nothing', async () => {
    for (const [entered, outcome] of [[true, { kind: 'held', reason: 'terminal_busy' }], [false, { kind: 'restarted' }]] as const) {
      const { typingTurns, service } = await setup();
      const slot: TurnSlot = { afterEnter: false, entered: false };
      let finish!: () => void;
      const typing = typingTurns.take(SESSION, slot, () => new Promise<void>((resolve) => { finish = resolve; }));
      const asked = service.request(AT_REST);
      await vi.waitFor(() => { expect(finish).toBeTypeOf('function'); });
      slot.entered = entered;
      finish();
      await typing;
      await expect(asked).resolves.toEqual(outcome);
    }
  });

  it('restarts at once on Restart now, whatever the Terminal shows', async () => {
    const { restart, service } = await setup('wrap-draft', { keyAge: 0 });
    await expect(service.request(NOW)).resolves.toEqual({ kind: 'restarted' });
    expect(restart).toHaveBeenCalledOnce();
  });

  it('ends the process once for two requests at the same time, and lets a click go past a check that holds', async () => {
    const { restart, service } = await setup();
    let finish!: (restarted: AgentRestart) => void;
    restart.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const first = service.request(AT_REST);
    const second = service.request(AT_REST);
    await vi.waitFor(() => { expect(restart).toHaveBeenCalledOnce(); });
    finish(RESTARTED);
    expect(await Promise.all([first, second])).toEqual([{ kind: 'restarted' }, { kind: 'restarted' }]);
    expect(restart).toHaveBeenCalledOnce();

    const held = await setup('wrap-draft');
    const waiting = held.service.request(AT_REST);
    await expect(held.service.request(NOW)).resolves.toEqual({ kind: 'restarted' });
    await expect(waiting).resolves.toMatchObject({ kind: 'held' });
  });

  it('says what became of the process when no agent came back', async () => {
    const refused: ResumeResult = { ok: false, reason: 'unavailable' };
    const { restart, service } = await setup();
    restart.mockResolvedValueOnce({ ended: true, result: refused });
    await expect(service.request(NOW)).resolves.toEqual({ kind: 'not_restarted', reason: 'unavailable', ended: true });
    restart.mockResolvedValueOnce({ ended: false, result: { ok: false, reason: 'not_found' } });
    await expect(service.request(NOW)).resolves.toEqual({ kind: 'not_restarted', reason: 'not_found', ended: false });
    restart.mockRejectedValueOnce(new Error('socket closed'));
    await expect(service.request(NOW)).resolves.toEqual({ kind: 'not_restarted', reason: 'unavailable', ended: true });
    const gone = await setup('idle-after-pong', { noTerminal: true });
    await expect(gone.service.request(AT_REST)).resolves.toEqual({ kind: 'not_restarted', reason: 'not_found', ended: false });
    expect(gone.restart).not.toHaveBeenCalled();
  });
});
