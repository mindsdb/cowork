import { readFileSync } from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(path.join(__dirname, 'artifact-widget.css'), 'utf-8');

describe('the floating widget\'s HUD look (artifact-widget.css)', () => {
  it('the header is no OS drag region (a click on one brought Cowork forward): the page moves the window itself', () => {
    expect(css).not.toMatch(/-webkit-app-region: drag/);
    expect(css).toMatch(/\.aw-header \{[^}]*touch-action: none/);
  });
  it('a compact strip (28-32 px), 24 px icon targets, the title in small bold caps with an ellipsis', () => {
    const h = Number(/\.aw-header \{[^}]*height: (\d+)px/.exec(css)?.[1]);
    expect(h).toBeGreaterThanOrEqual(28);
    expect(h).toBeLessThanOrEqual(32);
    expect(css).toMatch(/\.aw-icon \{[^}]*width: 24px; height: 24px/);
    expect(css).toMatch(/\.aw-title \{[^}]*text-overflow: ellipsis[^}]*font-size: 11px; font-weight: 700;[^}]*text-transform: uppercase/);
  });
  it('a thin cyan scrollbar inside; a light theme of its own; no motion when reduced motion is asked', () => {
    expect(css).toMatch(/\.aw-body \{[^}]*overflow: auto; scrollbar-width: thin; scrollbar-color: var\(--aw-line\)/);
    expect(css).toMatch(/body\[data-theme='light'\] \{/);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\.aw-icon \{ transition: none; \}/);
    // The widget itself never moves; only the generating HUD (W4) and the fold into the orb do, and all of it stops
    // (the fold only fades) under reduced motion.
    const animated = [...new Set([...css.matchAll(/(\.[\w-]+(?:\s*>\s*\w+)?)\s*\{[^}]*animation:/g)].map((m) => m[1]))];
    expect(animated.sort()).toEqual(['.aw-dot--working', '.aw-gen-line', '.aw-gen-scan', '.aw-panel--folded', '.aw-panel--unfolding', '.aw-sweep', '.aw-title']);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\.aw-dot--working, \.aw-gen-scan, \.aw-gen-line \{ animation: none; \}/);
    expect(css).toMatch(/\.aw-panel--still\.aw-panel--folding, \.aw-panel--still\.aw-panel--folded \{ animation: aw-fade 150ms/);
  });
  it('W2: every control takes clicks in the header; W4: the generating HUD is monospaced with a scan and a bar', () => {
    expect(css).toMatch(/\.aw-icon, \.aw-ask, \.aw-field, \.aw-gen-close \{ -webkit-app-region: no-drag; \}/);
    expect(css).toMatch(/\.aw-gen \{[^}]*font-family: ui-monospace/);
    expect(css).toMatch(/\.aw-gen-scan \{/);
    expect(css).toMatch(/\.aw-gen-bar > span \{/);
  });
});
