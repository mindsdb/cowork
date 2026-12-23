import * as path from 'path';

/** Names the app a bare Electron loads for a page check. cowork-server reads it. */
export const HTML_LINT_APP_ENV = 'ANTON_HTML_LINT_APP';

/* A packaged binary loads its own app whatever it is given, so it needs no name.
 * `mainDir` is the folder this app's compiled main process runs from. */
export function htmlLintAppEnv(packaged: boolean, mainDir: string): Record<string, string> {
  return packaged ? {} : { [HTML_LINT_APP_ENV]: path.join(mainDir, 'index.js') };
}
