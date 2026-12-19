// A composer's picks lock while an agent can't take them, such as a running
// coordinator's effort. The effort and agents pills are `.meta-pill` buttons,
// so a disabled one must read as locked, as the model pill does, and take no
// hover fill. happy-dom does no styling, so lock the source rules.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Strip comments so a prose mention of a property can't satisfy a match.
const css = readFileSync(resolve(process.cwd(), 'src/renderer/cowork/styles/globals.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');

function ruleBody(selector: string): string | null {
  const at = css.indexOf(`${selector} {`);
  return at === -1 ? null : css.slice(at, css.indexOf('}', at));
}

describe('a disabled meta pill', () => {
  it('dims and shows the not-allowed cursor, as the model pill does', () => {
    const body = ruleBody('button.meta-pill:is(:disabled, [data-disabled])');
    expect(body, 'disabled meta-pill rule not found').not.toBeNull();
    expect(body).toMatch(/opacity:\s*0\.55;/);
    expect(body).toMatch(/cursor:\s*not-allowed;/);
  });

  it('takes no hover or press fill', () => {
    expect(ruleBody('button.meta-pill:hover')).toBeNull();
    expect(ruleBody('button.meta-pill:active')).toBeNull();
    expect(ruleBody('button.meta-pill:hover:not(:disabled, [data-disabled])')).toMatch(/background:/);
    expect(ruleBody('button.meta-pill:active:not(:disabled, [data-disabled])')).toMatch(/background:/);
  });
});
