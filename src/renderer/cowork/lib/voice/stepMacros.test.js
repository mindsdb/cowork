import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { STEP_MACROS, WIDGET_MACROS, META_MACROS, createStepMemory, joinSpelled, matchName, resolvePick, runStep, soundKey } from './stepMacros';

const CONTRACT = JSON.parse(readFileSync(join(__dirname, '../../../../../tests/voice-computer/recorded/step_macros.json'), 'utf8'));

describe('step-macros.1, the contract with the server\'s picker', () => {
  it('every macro the contract names has a runner here, and no other', () => {
    expect(Object.keys(CONTRACT.macros).sort()).toEqual([...Object.keys(STEP_MACROS), ...WIDGET_MACROS].sort());
    expect(Object.keys(CONTRACT.meta).sort()).toEqual([...META_MACROS].sort());
  });
  it('no step carries a lane: run_actions runs them all in front of the person', () => {
    const ctx = { os: 'mac', app: 'Slack', screen: { elements: [] }, memory: {} };
    for (const [name, def] of Object.entries(STEP_MACROS)) {
      const p = { app: 'Slack', text: 'x', name: 'x', label: 'x', op: 'new', state: 'minimize', where: 'left', dir: 'down', amount: 'page', path: ['File'], combo: 'tab', button: 'ok', what: 'window', kind: 'all_windows', n: 2 };
      for (const a of def.steps(p, ctx)) expect(a.lane, name).toBeUndefined();
    }
  });
});

describe('spelling and names', () => {
  it.each([['M I N U R A', 'MINURA'], ['em eye en you ar ay', 'MINURA'], ["no, it's M-I-N-U-R-A", 'MINURA'], ['type hello', null], ['A B', null]])('"%s"', (said, want) => expect(joinSpelled(said)).toBe(want));
  it('a misheard name finds the shown one by sound; a confirmed one wins', () => {
    expect(soundKey('Menorah')).toBe(soundKey('Minura'));
    expect(matchName('Menorah', ['general', 'Minura Example', 'acme_daily_stats'])?.name).toBe('Minura Example');
    expect(matchName('budget', ['general', 'Minura Example'])).toBeNull();
  });
});

describe('call memory: it, corrections, again', () => {
  it('"type it" is the last value; a spelling replaces it; a correction reruns the last macro with it', () => {
    const memory = createStepMemory();
    memory.value('Menorah');
    expect(resolvePick({ macro: 'type_text', params: { text: 'it' } }, memory)).toMatchObject({ macro: 'type_text', params: { text: 'Menorah' } });
    memory.set({ last_macro: { macro: 'search', params: { text: 'Menorah' } } });
    expect(resolvePick({ macro: 'correct', params: {}, spelled: 'MINURA' }, memory)).toMatchObject({ macro: 'search', params: { text: 'MINURA', replaces: true } });
    expect(resolvePick({ macro: 'repeat', params: { scale: 'same' } }, memory)).toMatchObject({ macro: 'search' });
    expect(resolvePick({ macro: 'yes', params: {} }, memory)).toEqual({ say: "There's nothing waiting for a yes." });
  });
});

describe('runStep', () => {
  const world = () => {
    const s = { app: 'Electron', window: 'Cowork', elements: [{ n: 1, role: 'searchfield', name: 'Search', value: '', focused: true }] };
    return {
      s,
      see: vi.fn(async () => JSON.parse(JSON.stringify(s))),
      act: vi.fn(async (actions) => {
        for (const a of actions) {
          if (a.kind === 'app.front') { s.app = a.args.name; s.window = 'general'; }
          if (a.kind === 'key.type') s.elements[0].value += a.args.text;
          if (a.kind === 'key.press' && /\+a$/.test(a.args.combo)) s.elements[0].value = '';
        }
        return { results: actions.map((a) => ({ id: a.id, status: 'done' })) };
      }),
      widget: vi.fn(async () => ({ handled: true, ok: true, line: 'Closed "Acme".' })),
    };
  };
  it('brings the place up first when our own window is in front, then types, and says what the field shows', async () => {
    const w = world();
    const memory = createStepMemory();
    memory.place({ app: 'Slack' });
    const out = await runStep({ macro: 'type_text', params: { text: 'hello' } }, { ...w, memory });
    expect(w.act.mock.calls[0][0]).toEqual([{ id: 'p1', kind: 'app.front', args: { name: 'Slack' } }]);
    expect(out).toMatchObject({ ok: true, line: 'Typed hello in Search.' });
    // "Type it" again replaces what we typed.
    const again = await runStep({ macro: 'correct', params: {}, spelled: 'MINURA' }, { ...w, memory });
    expect(again).toMatchObject({ ok: true, line: 'Typed MINURA in Search.' });
    expect(w.s.elements[0].value).toBe('MINURA');
  });
  it('never passes the background lane; widgets go to main\'s widget commands', async () => {
    const w = world();
    const memory = createStepMemory();
    await runStep({ macro: 'app_open', params: { app: 'Slack' } }, { ...w, memory });
    for (const [actions] of w.act.mock.calls) for (const a of actions) expect(a.lane ?? 'fg').toBe('fg');
    expect(await runStep({ macro: 'widget_close', params: { title: 'Acme' } }, { ...w, memory })).toMatchObject({ ok: true, line: 'Closed "Acme".' });
    expect(w.widget).toHaveBeenCalledWith('widget_op', { tool: 'widget_close', title: 'Acme' });
  });
});
