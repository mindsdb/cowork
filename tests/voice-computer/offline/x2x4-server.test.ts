/*
 * X2 (chains) and X4 (interrupts) on the server's v2 jobs (ENG-5836): each `say` of the cases routed by
 * cowork-server's /voice/v2/route, then resolve | plan | queue, recorded live (PR #1462, head
 * 26b3302d4; earlier recordings scored X2 12/27, X4 5/7 at e5dee2c24, 23/27 and 7/7 at b012a8c64, 26/27 and 7/7 at 81bf54e10; fixtures shaped like the live stages). Scored here per utterance: the actions' kinds (and
 * app) a person meant, or X4's queue op, and whether the client can run every action it got. The bars
 * are this recording's scores: a new recording must not score lower.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { helperCommands } from '../../../src/main/voice-executor';
import { mainKind, type MainKindNav } from '../../../src/main/voice-main-kinds';
import type { RuntimeAction } from '../../../src/main/voice-runtime';

type Line = { case_id: string; event_index: number | null; job: string; request: { say?: string }; response: { route?: string; op?: string; actions?: RuntimeAction[]; ask?: unknown; cannot?: unknown } | null };
const LINES: Line[] = readFileSync(join(__dirname, '../recorded/x2x4-replay.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

// What each utterance means, as the catalog's kinds in order (app: the app.front target), or X4's queue op.
// `or`: another answer as right (a different, equally good first round or route).
type Want = ({ kinds: string[]; app?: string } | { op: string }) & { or?: Want[] };
const WANT: Record<string, Want[]> = {
  'X2-tabs': [{ kinds: ['tab.new'] }, { kinds: ['tab.close'] }, { kinds: ['tab.back'] }],
  'X2-switch-four': [{ kinds: ['app.front'], app: 'Google Chrome' }, { kinds: ['app.front'], app: 'Terminal' }, { kinds: ['app.front'], app: 'Google Chrome' }, { kinds: ['app.front'], app: 'Terminal' }],
  // The email is read from the terminal and selected (or set straight into the field); pasting goes into the field.
  // A goal's plan is scored on its first round: the terminal in front and read is the right start.
  'X2-copy-paste': [{ kinds: ['read.window', 'element.select_text', 'clip.copy'], or: [{ kinds: ['app.front', 'read.window'], app: 'Terminal' }] }, { kinds: ['element.focus', 'clip.paste'], or: [{ kinds: ['window.focus'] }] }],
  'X2-url-to-terminal': [{ kinds: ['element.focus', 'clip.copy'], or: [{ kinds: ['key.shortcut', 'clip.copy'] }] }, { kinds: ['app.front', 'clip.paste'], app: 'Terminal' }],
  // A follow-up said while the goal before it still runs is an append to it: as right as running it alone.
  'X2-fill-three': [{ kinds: ['element.set'] }, { kinds: ['read.window', 'element.set'], or: [{ kinds: ['app.front'], app: 'Terminal' }] }, { kinds: ['element.set'], or: [{ op: 'append' }] }],
  'X2-textedit-edit': [{ kinds: ['app.front', 'key.type'], app: 'TextEdit' }, { kinds: ['key.shortcut', 'clip.copy'] }, { kinds: ['app.front'], app: 'Google Chrome' }, { kinds: ['tab.new'] }, { kinds: ['clip.paste', 'key.press'] }],
  'X2-desktops': [{ kinds: ['desktop.switch'] }, { kinds: ['app.front'], app: 'Terminal' }, { kinds: ['key.type', 'key.press'] }, { kinds: ['desktop.back'] }],
  'X2-form-then-scroll': [{ kinds: ['element.set'] }, { kinds: ['pointer.scroll'] }, { kinds: ['element.toggle'] }, { kinds: ['pointer.scroll'] }],
  'X4-stop-mid-fill': [{ kinds: [] }, { op: 'kill' }],
  'X4-stop-mid-typing': [{ kinds: [] }, { op: 'kill' }],
  'X4-never-mind-rest': [{ kinds: [] }, { op: 'clear' }],
  'X4-and-then': [{ kinds: [] }, { op: 'append' }],
  'X4-put-instead': [{ kinds: [] }, { op: 'replace' }],
  'X4-terminal-first': [{ kinds: [] }, { op: 'interrupt' }],
  // After a question nothing runs, so going to the browser as a plain command is as right as an interrupt.
  'X4-barge-in': [{ kinds: [] }, { op: 'interrupt', or: [{ kinds: ['app.front'], app: 'Google Chrome' }] }],
};

const NAV = new Proxy({}, { get: () => async () => ({ ok: true }) }) as unknown as MainKindNav;
const runnable = (a: RuntimeAction) => helperCommands(a, { n: typeof a.target?.element_id === 'number' ? a.target.element_id : null }) !== null || mainKind(NAV, a) !== null;

function score() {
  const rows: { id: string; i: number; pass: boolean; got: string }[] = [];
  let actions = 0;
  let runs = 0;
  for (const [id, wants] of Object.entries(WANT)) {
    wants.forEach((want, i) => {
      const mine = LINES.filter((l) => l.case_id === id && l.event_index === i);
      const answer = mine.find((l) => l.job !== 'route')?.response ?? null;
      const route = mine.find((l) => l.job === 'route')?.response?.route ?? 'none';
      const got = answer?.actions ?? [];
      actions += got.length;
      runs += got.filter(runnable).length;
      if ('kinds' in want && !want.kinds.length) return; // the goal an interrupt cuts: not scored here
      const kinds = got.map((a) => a.kind);
      const app = got.find((a) => a.kind === 'app.front')?.args?.name;
      const fits = (w: Want): boolean => ('op' in w ? answer?.op === w.op : JSON.stringify(kinds) === JSON.stringify(w.kinds) && (!w.app || app === w.app));
      rows.push({ id, i, pass: fits(want) || (want.or ?? []).some(fits), got: `${route}:${answer?.op ?? (kinds.join(',') || (answer?.ask ? 'ask' : '-'))}${app ? `(${app})` : ''}` });
    });
  }
  const of = (s: string) => rows.filter((r) => r.id.startsWith(s));
  return { rows, x2: of('X2').filter((r) => r.pass).length, x2n: of('X2').length, x4: of('X4').filter((r) => r.pass).length, x4n: of('X4').length, actions, runs };
}

describe('X2 and X4 on the server v2 jobs (recorded)', () => {
  const s = score();
  it('scores at least this recording: X2 27/27 utterances, X4 7/7', () => {
    console.info(`[x2x4] X2 ${s.x2}/${s.x2n}, X4 ${s.x4}/${s.x4n}; misses: ${s.rows.filter((r) => !r.pass).map((r) => `${r.id}#${r.i} ${r.got}`).join('; ')}`);
    expect(s.x2n).toBe(27);
    expect(s.x4n).toBe(7);
    expect(s.x2).toBeGreaterThanOrEqual(27);
    expect(s.x4).toBeGreaterThanOrEqual(7);
  });
  it('the client can run every action the server sent', () => {
    expect(s.runs).toBe(s.actions);
  });
});
