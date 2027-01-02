import { describe, expect, it } from 'vitest';
import { CODEX_SCREEN_MANIFEST, codexFixtureScreen, codexFixtureScreens, renderCodexScreen } from '../../../tests/helpers/codexScreens';
import { dialogShows } from './claude-screen';
import { CODEX_STOP_COMMAND } from './codex-args';
import { codexComposerHolds, codexReadyForEnter, codexScreenClear, codexTookCommand, readCodexComposer, readCodexTurn, readCodexVerdict, readProgramStatus } from './codex-screen';

/*
 * The Codex screen check against Codex 0.178.0's own recorded screens
 * (tests/helpers/codexScreens.ts), and a few drawn screens for the edges the
 * recordings don't reach.
 */

const REPLAYED = codexFixtureScreens();

describe('the Codex screen check on Codex 0.178.0 fixtures', () => {
  it('covers the states a send meets', async () => {
    const labels = (await REPLAYED).map((replayed) => replayed.label);
    expect(CODEX_SCREEN_MANIFEST.codex).toBe('0.178.0');
    expect(labels).toEqual(expect.arrayContaining([
      'main-120x40.ansi#idle-empty', 'main-120x40.ansi#draft', 'main-120x40.ansi#working-empty', 'main-120x40.ansi#working-draft',
      'main-120x40.ansi#done-empty', 'main-120x40.ansi#exec-approval', 'main-120x40.ansi#mcp-approval', 'main-120x40.ansi#slash-popup',
      'main-120x40.ansi#shell-mode', 'main-120x40.ansi#at-popup', 'main-120x40.ansi#long-paste', 'main-120x40.ansi#image-attached',
      'main-120x40.ansi#question-mark', 'main-120x40.ansi#model-menu', 'main-120x40.ansi#interrupted', 'trust-120x40.ansi#trust-prompt',
      'resume-120x40.ansi#resumed-mcp-starting', 'resume-120x40.ansi#working-reconnecting', 'narrow-80x24.ansi#draft-wrapped',
      'narrow-80x24.ansi#exec-approval', 'permissions-120x40.ansi#permissions-applied', 'spaces-120x40.ansi#permissions-line-space',
      'usage-120x40.ansi#notice-done', 'usage-120x40.ansi#notice-working', 'usage-120x40.ansi#notice-slash-popup', 'usage-80x24.ansi#notice-done',
      'stop-120x40.ansi#interrupted', 'stop-120x40.ansi#stop-line', 'stop-120x40.ansi#stop-applied',
    ]));
  });

  it('reads each state as the manifest says', async () => {
    const wrong = (await REPLAYED)
      .map((r) => ({ label: r.label, read: { clear: codexScreenClear(r.screen), ready: codexReadyForEnter(r.screen) }, check: r.check }))
      .filter((r) => r.read.clear !== r.check.clear || r.read.ready !== r.check.ready);
    expect(wrong).toEqual([]);
  });

  it('measures both ways: no false clear and no false ready in 81 states, and holds only under the shortcuts help or a list', async () => {
    const replayed = (await REPLAYED).map((r) => ({
      label: r.label, truth: r.truth, clear: codexScreenClear(r.screen), ready: codexReadyForEnter(r.screen),
    }));
    expect(replayed).toHaveLength(81);
    expect(replayed.filter((r) => r.clear && !r.truth.clear).map((r) => r.label)).toEqual([]);
    expect(replayed.filter((r) => r.ready && !r.truth.ready).map((r) => r.label)).toEqual([]);
    expect(replayed.filter((r) => (r.truth.clear && !r.clear) || (r.truth.ready && !r.ready)).map((r) => r.label)).toEqual([
      'main-120x40.ansi#question-mark', 'permissions-120x40.ansi#permissions-line', 'extra-120x40.ansi#shortcuts-open',
      'extra-120x40.ansi#paste-over-help', 'extra-120x40.ansi#help-cleared', 'extra-120x40.ansi#at-token-space',
      'extra-120x40.ansi#at-cleared', 'extra-120x40.ansi#permissions-line-space',
    ]);
  });

  it('reads the turn each recording shows from Codex status', async () => {
    const wrong = (await REPLAYED).filter((r) => r.turn !== undefined && readCodexTurn(r.screen) !== r.turn).map((r) => r.label);
    expect(wrong).toEqual([]);
  });

  it.each([
    ['main-120x40.ansi#exec-approval', 'dialog'],
    ['main-120x40.ansi#mcp-approval', 'dialog'],
    ['narrow-80x24.ansi#exec-approval', 'dialog'],
    ['main-120x40.ansi#model-menu', 'menu'],
    ['main-120x40.ansi#slash-popup', 'menu'],
    ['main-120x40.ansi#at-popup', 'menu'],
    ['usage-120x40.ansi#notice-slash-popup', 'menu'],
    ['usage-80x24.ansi#notice-at-popup', 'menu'],
    ['main-120x40.ansi#shell-mode', 'mode'],
    ['trust-120x40.ansi#trust-prompt', 'unrecognized'],
  ])('blocks %s with %s', async (label, blocker) => {
    expect(readCodexVerdict((await codexFixtureScreen(label)).screen)).toEqual({ kind: 'blocked', blocker });
  });

  it("reads Codex's usage warning over the composer as no menu, and a row in the left margin there as one", async () => {
    expect(readCodexVerdict((await codexFixtureScreen('usage-120x40.ansi#notice-done')).screen)).toEqual({ kind: 'clear' });
    expect(readCodexVerdict((await codexFixtureScreen('usage-80x24.ansi#notice-working')).screen)).toEqual({ kind: 'clear' });
    expect(readCodexVerdict((await codexFixtureScreen('usage-120x40.ansi#notice-working-draft')).screen)).toEqual({ kind: 'text', glyphShown: true });
    const gap = (row: string) => `\x1b]7501;state=idle:app=codex\x1b\\\r\n${row}\r\n\r\n› \x1b[2mAsk Codex to do anything\x1b[22m\x1b[4;3H`;
    expect(readCodexVerdict(await renderCodexScreen(40, 6, gap('            ⚠ weekly limit: 19% left')))).toEqual({ kind: 'clear' });
    expect(readCodexVerdict(await renderCodexScreen(40, 6, gap('  ⚠ weekly limit: 19% left')))).toEqual({ kind: 'blocked', blocker: 'menu' });
    expect(readCodexVerdict(await renderCodexScreen(40, 6, gap('          ↓ Back to bottom')))).toEqual({ kind: 'blocked', blocker: 'menu' });
  });

  it("reads the composer's text, not its dim placeholder, an attachment and a long paste's placeholder as text", async () => {
    const text = async (label: string) => readCodexComposer((await codexFixtureScreen(label)).screen)?.text;
    expect(await text('main-120x40.ansi#idle-empty')).toBe('');
    expect(await text('main-120x40.ansi#draft')).toBe('hello there');
    expect(await text('main-120x40.ansi#image-attached')).toBe('[Image #1]');
    expect(await text('main-120x40.ansi#long-paste')).toBe('[Pasted Content 1500 chars]');
    expect(await text('narrow-80x24.ansi#draft-wrapped')).toContain('\n');
  });

  it("takes Cowork's own /stop line for its own, and the composer clear again once Codex ran it", async () => {
    const held = (await REPLAYED).filter((r) => codexComposerHolds(r.screen, CODEX_STOP_COMMAND)).map((r) => r.label);
    expect(held).toEqual(['stop-120x40.ansi#stop-line']);
    const applied = (await codexFixtureScreen('stop-120x40.ansi#stop-applied')).screen;
    await expect(codexTookCommand(async () => applied, { now: () => 0, sleep: async () => {} })).resolves.toBe(true);
    const line = (await codexFixtureScreen('stop-120x40.ansi#stop-line')).screen;
    let now = 0;
    await expect(codexTookCommand(async () => line, { now: () => now, sleep: async (ms) => { now += ms; } })).resolves.toBe(false);
  });

  it("reads every recorded Codex screen as a dialog by Claude Code's check, which held Cowork's Enter in each", async () => {
    expect((await REPLAYED).filter((r) => !dialogShows(r.screen)).map((r) => r.label)).toEqual([]);
  });
});

describe("Codex's status record", () => {
  it.each([
    ['state=idle:app=codex', { status: { state: 'idle', kind: null } }],
    ['state=blocked:app=codex:kind=permission', { status: { state: 'blocked', kind: 'permission' } }],
    ['state=blocked:app=codex:kind=question', { status: { state: 'blocked', kind: 'question' } }],
    ['state=clear', { status: null }],
    ['state=sleeping:app=codex', { status: null }],
    ['state=blocked:app=codex:kind=permission:id=startup/trust', null],
    ['state=clear:id=startup/trust', null],
    ['state=idle:app=other', null],
  ])('reads %s', (data, read) => {
    expect(readProgramStatus(data)).toEqual(read);
  });

  it('keeps the root status past a child record, and drops it at a clear', async () => {
    const osc = (data: string) => `\x1b]7501;${data}\x1b\\`;
    const idle = await renderCodexScreen(40, 5, osc('state=idle:app=codex') + osc('state=blocked:app=codex:kind=permission:id=startup/hooks'));
    expect(idle.status).toEqual({ state: 'idle', kind: null });
    expect((await renderCodexScreen(40, 5, osc('state=working:app=codex') + osc('state=clear'))).status).toBeNull();
  });

  it('reads a screen whose Codex wrote no status, or whose cursor is hidden, as no composer to type into', async () => {
    const prompt = '\r\n\r\n› \x1b[2mAsk Codex to do anything\x1b[22m\x1b[3;3H';
    expect(readCodexVerdict(await renderCodexScreen(40, 5, prompt))).toEqual({ kind: 'blocked', blocker: 'unrecognized' });
    const withStatus = `\x1b]7501;state=idle:app=codex\x1b\\${prompt}`;
    expect(readCodexVerdict(await renderCodexScreen(40, 5, withStatus))).toEqual({ kind: 'clear' });
    expect(readCodexVerdict(await renderCodexScreen(40, 5, `${withStatus}\x1b[?25l`))).toEqual({ kind: 'blocked', blocker: 'menu' });
    expect(readCodexVerdict(await renderCodexScreen(40, 5, `${withStatus.replace('› ', '» ')}`))).toEqual({ kind: 'clear' });
  });
});
