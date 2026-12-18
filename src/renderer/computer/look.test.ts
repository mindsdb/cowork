import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { applyLook } from './look';

describe('the widget\'s look', () => {
  it('follows the app\'s saved theme and skin', () => {
    const body = document.createElement('body');
    applyLook(body, { getItem: (k: string) => (k === 'anton.theme' ? 'light' : null) }, () => '8bit');
    expect(body.dataset).toMatchObject({ theme: 'light', skin: '8bit' });
  });

  it('is dark when nothing is saved or storage fails', () => {
    const body = document.createElement('body');
    applyLook(body, { getItem: () => { throw new Error('denied'); } }, () => 'normal');
    expect(body.dataset.theme).toBe('dark');
  });

  it("wears the app's tokens, as the in-app voice card does: the accent rings, surface, ink and line", () => {
    const css = readFileSync(path.join(__dirname, 'computer-widget.css'), 'utf-8');
    expect(css).not.toMatch(/--accent:\s*#/);
    expect(css).toMatch(/\.cw-ring \{[^}]*border: 2px solid var\(--accent, #1F9CB0\)/);
    expect(css).toMatch(/--cw-surface: var\(--surface\)/);
    expect(css).toMatch(/--cw-ink: var\(--ink\)/);
    expect(css).toMatch(/--cw-line: var\(--line\)/);
    expect(css).toMatch(/\.cw-orb-mark \{[^}]*background: var\(--cw-ink\)/);
  });
});
