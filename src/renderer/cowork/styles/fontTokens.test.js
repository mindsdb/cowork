import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import postcss from 'postcss';
import tailwind from 'tailwindcss';
import config from '../../../../tailwind.config.js';

describe('theme-aware typography', () => {
  it('compiles font utilities to the same theme tokens used by the app', async () => {
    const { root } = await postcss([tailwind({
      ...config,
      content: [{ raw: '<p class="font-body text-body"><span class="font-display"></span><code class="font-mono"></code></p>' }],
    })]).process('@tailwind utilities;', { from: undefined });
    const families = {};
    root.walkRules(rule => {
      rule.walkDecls('font-family', declaration => { families[rule.selector] = declaration.value; });
    });
    expect(families).toEqual({
      '.font-body': 'var(--font-body)',
      '.font-display': 'var(--font-display)',
      '.font-mono': 'var(--font-mono)',
    });
    // Conversation prose is 14px/1.5, the density Claude and Codex set
    // answers at.
    expect(root.toString()).toContain('font-size: var(--text-base)');
    expect(root.toString()).toContain('line-height: var(--leading-normal)');
    const globals = readFileSync(resolve(__dirname, 'globals.css'), 'utf8');
    expect(globals).toMatch(/--text-base:\s*14px;/);
    expect(globals).toMatch(/--leading-normal:\s*1\.5;/);
  });
});
