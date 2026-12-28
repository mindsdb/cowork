/*
 * The live suites can run every live case (ENG-5836 Phase 0): each case's stage is defined
 * (live/stages.mjs) and each of its expect keys has a checker (live/checks.mjs). A stage may say
 * why it can't run here (a second desktop, an Electron fixture): those cases are reported as
 * skipped, never forced. Nothing here touches the screen.
 */
import { readdirSync, readFileSync } from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { CHECKERS, mirrored } from '../live/checks.mjs';
import { personaAction } from '../live/persona.mjs';
import { eventPlayable, skipReason } from '../live/run-cases.mjs';
import { STAGES } from '../live/stages.mjs';

interface LiveCase { id: string; suite?: string; mode: string[]; given?: { stage?: string; windows?: unknown }; expect?: Record<string, unknown>; events?: { at_ms?: number; kind: string; text?: string; target?: Record<string, unknown> }[]; actions?: unknown[]; say?: string }

const DATASETS = path.join(__dirname, '..', 'datasets');
const liveCases = (): LiveCase[] => readdirSync(DATASETS).filter((f) => f.endsWith('.jsonl')).flatMap((f) => readFileSync(path.join(DATASETS, f), 'utf8')
  .split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as LiveCase)).filter((c) => c.mode.includes('live'));

describe('live suites: every live case can be staged and scored', () => {
  it('every stage a live case names is defined, or the case is a recorded world scored offline', () => {
    const missing = liveCases().filter((c) => (c.given?.stage ? !STAGES[c.given.stage] : !c.given?.windows)).map((c) => `${c.id}: ${c.given?.stage ?? 'no stage'}`);
    expect(missing).toEqual([]);
  });
  it('every expect key of a live case has a checker', () => {
    const missing = liveCases().flatMap((c) => Object.keys(c.expect ?? {}).filter((k) => !CHECKERS[k]).map((k) => `${c.id}: ${k}`));
    expect(missing).toEqual([]);
  });
  it('every stage either builds or says why it is skipped', () => {
    for (const [name, s] of Object.entries(STAGES)) expect(Boolean(s.build) !== Boolean(s.skip), name).toBe(true);
  });
  it('skips what it must and nothing else', () => {
    expect(skipReason({ id: 'X1-a', mode: ['offline'] })).toBe('offline only');
    expect(skipReason({ id: 'X1-a', mode: ['live'], given: { stage: 'two-desktops' } })).toMatch(/second empty desktop/);
    expect(skipReason({ id: 'X1-a', mode: ['live'], given: { stage: 'chrome-docs' }, say: 'Go to desktop 2.' })).toMatch(/second empty desktop/);
    expect(skipReason({ id: 'E2-a', suite: 'E2', mode: ['live'], given: { stage: 'chrome-form' }, events: [{ at_ms: 0, kind: 'change' }] })).toMatch(/world model/);
    expect(skipReason({ id: 'X1-a', mode: ['live'], given: { stage: 'chrome-docs' }, say: 'New tab.' })).toBe('');
  });
  it('plays the person\'s own actions it knows, and only those', () => {
    expect(personaAction('person types in TextEdit')?.background).toBe(true);
    expect(personaAction('person types 200 characters over 20 s')?.background).toBe(true);
    expect(personaAction('person clicks Full name and types Dana Whitfield')?.background).toBeUndefined();
    expect(personaAction('person presses cmd+c')).not.toBeNull();
    expect(personaAction('person deletes the folder')).toBeNull();
    expect(eventPlayable({ kind: 'change', text: 'person moves the pointer in circles' })).toBe(true);
    expect(eventPlayable({ kind: 'select', target: { label: 'row 1' } })).toBe(false);
    expect(skipReason({ id: 'E3-a', mode: ['live'], given: { stage: 'chrome-form' }, events: [{ at_ms: 0, kind: 'world', text: 'none' }], actions: [{}] })).toMatch(/helper-level/);
  });
  it('every live case either runs or says why it is skipped', () => {
    const reasons = liveCases().map((c) => skipReason(c as unknown as Record<string, unknown>));
    expect(reasons.every((r) => typeof r === 'string')).toBe(true);
    expect(reasons.filter((r) => r === '').length).toBeGreaterThan(0);
  });
  it("reads a harness page's fields from its title mirror", () => {
    expect(mirrored(['Project plan - Fixture Docs', 'Signup form|name=Dana|email=|company=Lighthouse|focus=company'], 'Signup form'))
      .toEqual({ sent: false, name: 'Dana', email: '', company: 'Lighthouse', focus: 'company' });
    expect(mirrored(['Signup form|name=a|email=b|company=c|focus=|SENT'], 'Signup form').sent).toBe(true);
  });
});
