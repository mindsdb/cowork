import { existsSync } from 'fs';
import { userInfo } from 'os';
import { isAbsolute } from 'path';

/* The shell the account's own record names, or null when it names none. */
function accountShell(): string | null {
  try {
    const { shell } = userInfo();
    return shell && isAbsolute(shell) ? shell : null;
  } catch {
    /* userInfo() throws for an account with no record. */
    return null;
  }
}

/* The user's login shell: $SHELL when it is a path, else the shell the account
   names, else the system's own: zsh on macOS, and bash or sh elsewhere. */
export function userShell(env: NodeJS.ProcessEnv): string {
  if (env.SHELL && isAbsolute(env.SHELL)) return env.SHELL;
  const system = process.platform === 'darwin' ? '/bin/zsh' : existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh';
  return accountShell() ?? system;
}
