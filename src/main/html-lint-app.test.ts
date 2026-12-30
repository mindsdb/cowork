import { describe, expect, it } from 'vitest';
import * as path from 'path';
import { htmlLintAppEnv } from './html-lint-app';

describe('htmlLintAppEnv', () => {
  it("names this app's entry point in an unpackaged run", () => {
    const dir = path.resolve('dist', 'main', 'main');
    expect(htmlLintAppEnv(false, dir)).toEqual({ ANTON_HTML_LINT_APP: path.join(dir, 'index.js') });
  });

  it('clears the name in a packaged build', () => {
    expect(htmlLintAppEnv(true, '/app')).toEqual({ ANTON_HTML_LINT_APP: '' });
  });
});
