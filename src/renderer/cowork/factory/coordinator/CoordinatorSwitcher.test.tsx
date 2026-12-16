import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CoordinatorNoProject } from './CoordinatorPage';

// The real ProjectPicker, so the pill is Cowork's own button with its own class.
const PROJECTS = [{ id: 'p1', name: 'general' }, { id: 'p2', name: 'auth' }];

afterEach(() => {
  cleanup();
  document.head.querySelectorAll('style[data-test-css]').forEach(style => style.remove());
});

describe('the coordinator page project switcher', () => {
  it('is the Start box pill: 30px tall, 8px corners, no fill', () => {
    const css = readFileSync(join(__dirname, '../start/start-box.css'), 'utf8');
    const style = document.createElement('style');
    style.dataset.testCss = '';
    style.textContent = css;
    document.head.appendChild(style);
    render(<CoordinatorNoProject projects={PROJECTS} onPickProject={vi.fn()} />);
    const computed = getComputedStyle(screen.getByRole('button', { name: 'Choose project' }));
    expect(computed.height).toBe('30px');
    expect(computed.borderRadius).toBe('8px');
    expect(computed.backgroundColor).toBe('transparent');
    /* jsdom drops a border shorthand that holds var(), so the border is read
       from the one rule that draws the pill. */
    const rules = css.match(/[^}]*\.factory-coordinator-page__switcher[^)]*\) \.meta-pill,[^{]*\{[^}]*\}/g) ?? [];
    expect(rules).toHaveLength(1);
    expect(rules[0]).toContain('border: 1px solid var(--line-2);');
  });
});
