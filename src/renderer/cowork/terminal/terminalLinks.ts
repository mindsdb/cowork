import type { ITerminalAddon, Terminal } from '@xterm/xterm';
import type { WebLinksAddon } from '@xterm/addon-web-links';
import { host } from '../../platform/host';
import { normalizeWebUrl } from '../../../shared/external-url';

/* Opens a link's address. A caller under code/ passes `openCodeExternalUrl`,
   since code/ reaches the OS shell only through shellLinks.ts. */
export type OpenTerminalLink = (url: string) => Promise<unknown>;

type WebLinksAddonClass = new (...args: ConstructorParameters<typeof WebLinksAddon>) => ITerminalAddon;

/**
 * Opens a terminal link in the default browser, for `http:` and `https:` only,
 * so a printed `file:` or custom-scheme link can't start a program. Desktop
 * main's `OPEN_EXTERNAL` handler checks the scheme again with
 * `normalizeExternalBrowserUrl` before `shell.openExternal`.
 */
export async function openTerminalLink(value: string): Promise<void> {
  const url = normalizeWebUrl(value);
  if (url) await host.openExternal(url);
}

/**
 * Opens a terminal's links on a click: a URL in its output, through the
 * web-links addon, and a hyperlink a program prints (OSC 8), through
 * `linkHandler`. Without a `linkHandler`, xterm asks with `confirm()` and then
 * opens a blank window, which main's `setWindowOpenHandler` denies, so the
 * link opens nothing. The caller imports the addon, as it imports xterm, so
 * neither enters the web bundle.
 */
export function loadTerminalLinks(term: Terminal, WebLinks: WebLinksAddonClass, open: OpenTerminalLink = openTerminalLink): void {
  const activate = (_event: MouseEvent, uri: string) => { open(uri).catch(() => {}); };
  term.options.linkHandler = { activate };
  term.loadAddon(new WebLinks(activate));
}
