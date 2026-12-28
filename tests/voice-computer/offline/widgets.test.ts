/*
 * V2 on real-window plumbing (ENG-5836 Phase 7): the product's widget canvas (src/main/voice-widgets.ts)
 * runs every V2 case over stand-in BrowserWindows. Each case must pass the spec, and every open window
 * must sit where the model says, be shown inactive, and take focus only when the model gave it.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { BrowserWindow } from 'electron';
import { parseCases } from '../lib/format';
import { runCanvasCase } from '../lib/canvas-spec';
import { createWidgetCanvas } from '../../../src/main/voice-widgets';
import { FakeWindow } from '../lib/widgets-spec';

const CASES = parseCases(readFileSync(join(__dirname, '../datasets/v-visual.jsonl'), 'utf8')).filter((c) => c.suite === 'V2');

describe('V2 on the widget canvas over windows', () => {
  for (const c of CASES) {
    it(c.id, () => {
      const made: FakeWindow[] = [];
      let canvas: ReturnType<typeof createWidgetCanvas> | null = null;
      const out = runCanvasCase(c, (display) => (canvas = createWidgetCanvas({
        create: (o) => { const w = new FakeWindow(o as Record<string, unknown>); made.push(w); return w as unknown as BrowserWindow; },
        webPreferences: () => ({}), load: () => {}, workArea: () => display, now: () => 0, typing: () => false,
      })));
      expect(out.why).toBe('');
      const model = new Map(canvas!.windows().map((w) => [w.id, w]));
      const open = made.filter((w) => !w.destroyed);
      expect(open.length).toBe(model.size);
      for (const w of made) {
        expect(w.options).toMatchObject({ frame: false, focusable: false, type: 'panel', show: false });
        expect(w.shownActive).toBe(false);
      }
      for (const [, m] of model) expect(open.some((w) => JSON.stringify(w.bounds) === JSON.stringify(m.bounds) && w.focused === m.focused)).toBe(true);
    });
  }
});
