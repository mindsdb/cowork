import { readFileSync } from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(path.join(__dirname, 'artifact-widget.css'), 'utf-8');

describe('the floating widget\'s HUD look (artifact-widget.css)', () => {
  it('drags by the whole header strip, never by its buttons', () => {
    expect(css).toMatch(/\.aw-header \{[^}]*-webkit-app-region: drag/);
    expect(css).toMatch(/\.aw-actions \{[^}]*-webkit-app-region: no-drag/);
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
    expect(css).not.toMatch(/animation:/);
  });
});
