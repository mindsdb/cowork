/*
 * Step-by-step mode (ENG-5770): every step a macro emits is one the desktop's executor really runs, on a Mac and on a
 * PC. A kind it doesn't run fails in production as "unsupported" while an offline world might accept it: never again.
 * Each macro runs over its contract's params (tests/voice-computer/recorded/step_macros.json, every enum value).
 */
import { readFileSync } from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { executorCapabilities } from '../../../src/main/voice-executor';
import { MAIN_KINDS } from '../../../src/main/voice-main-kinds';
// @ts-expect-error: the step macros are plain JS.
import { STEP_MACROS } from '../../../src/renderer/cowork/lib/voice/stepMacros';
// @ts-expect-error: the offline world is plain JS.
import { EXECUTOR_KINDS } from '../stepwise/world.mjs';

const contract = JSON.parse(readFileSync(path.join(__dirname, '../recorded/step_macros.json'), 'utf8')) as { macros: Record<string, { params?: Record<string, string> }> };

/** Every params object worth trying for a macro: each enum value of each param, with the others at a sample. */
function paramSets(spec: Record<string, string> = {}): Record<string, unknown>[] {
  const sample = (type: string): unknown => (/^int|number/.test(type) ? 2 : /bool/.test(type) ? true : /\[\]/.test(type) ? ['Projects', 'Docs'] : 'Projects');
  const base = Object.fromEntries(Object.entries(spec).map(([k, type]) => [k, /\|/.test(type) && !/^string/.test(type) ? type.split('|')[0].replace(/\?.*$/, '').trim() : sample(type)]));
  const sets: Record<string, unknown>[] = [base];
  for (const [k, type] of Object.entries(spec)) {
    if (!/\|/.test(type) || /^string|^int|^number/.test(type)) continue;
    for (const v of type.split('|').map((x) => x.replace(/\?.*$/, '').replace(/\s*\(.*$/, '').trim()).filter(Boolean)) sets.push({ ...base, [k]: v });
    sets.push({ ...base, [k]: undefined });
  }
  return sets;
}

const screen = {
  app: 'Finder', window: 'Documents', elements: [{ role: 'slider', name: 'Projects', value: 3 }, { role: 'textfield', name: 'Notes', value: 'hello world', focused: true }],
  windows: [{ app: 'Finder', title: 'Documents' }, { app: 'Slack', title: 'Slack – acme-example' }],
};

describe('step macros emit only what the executor runs', () => {
  for (const os of ['mac', 'win'] as const) {
    it(`on a ${os === 'mac' ? 'Mac' : 'PC'}`, () => {
      const runs = new Set(executorCapabilities(MAIN_KINDS, { win: os === 'win' }).kinds);
      const unsupported = new Set<string>();
      for (const [name, def] of Object.entries(STEP_MACROS) as [string, { steps?: (p: unknown, c: unknown) => { kind: string }[] }][]) {
        if (typeof def.steps !== 'function') continue;
        for (const params of paramSets(contract.macros[name]?.params)) {
          const steps = def.steps(params, { os, app: 'Finder', screen, memory: {} }) || [];
          for (const s of steps) if (!runs.has(s.kind)) unsupported.add(`${name}: ${s.kind}`);
        }
      }
      expect([...unsupported].sort()).toEqual([]);
    });
  }
  it('the offline world runs exactly the Mac executor\'s kinds', () => {
    expect([...EXECUTOR_KINDS].sort()).toEqual(executorCapabilities(MAIN_KINDS).kinds);
  });
});
