/* The browsers a suite runs as, so a test holds on a Mac and on Linux whatever computer runs it. */
export const USER_AGENTS = {
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
  linux: 'Mozilla/5.0 (X11; Linux x86_64)',
} as const;

export type Platform = keyof typeof USER_AGENTS;

/* The hint for the key that starts a hand-off, as each computer writes it. */
export const ENTER_HINTS: Readonly<Record<Platform, string>> = { mac: '⌘↵', linux: 'Ctrl+↵' };
