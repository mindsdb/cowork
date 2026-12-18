import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ITerminalAddon, ILinkHandler, Terminal } from '@xterm/xterm';

const hostMock = vi.hoisted(() => ({ openExternal: vi.fn<(url: string) => Promise<void>>() }));
vi.mock('../../platform/host', () => ({ host: hostMock }));

import { loadTerminalLinks, openTerminalLink } from './terminalLinks';

type Activate = (event: MouseEvent, uri: string) => void;

/* A terminal with the two things the helper touches, and a web-links addon
   class that keeps the handler it was built with. */
function linkedTerminal(open?: (url: string) => Promise<unknown>) {
  const term = { options: {} as { linkHandler?: ILinkHandler | null }, loadAddon: vi.fn() };
  let webLink: Activate | null = null;
  class WebLinks implements ITerminalAddon {
    constructor(handler?: Activate) { webLink = handler ?? null; }
    activate() {}
    dispose() {}
  }
  loadTerminalLinks(term as unknown as Terminal, WebLinks, open);
  const click = new MouseEvent('click');
  return {
    term,
    /* A hyperlink a program prints (OSC 8). */
    clickHyperlink: (uri: string) => term.options.linkHandler!.activate(click, uri, { start: { x: 1, y: 1 }, end: { x: 1, y: 1 } }),
    /* A URL in the output, which the web-links addon finds. */
    clickUrl: (uri: string) => webLink!(click, uri),
  };
}

const PR = 'https://github.com/mindsdb/cowork/pull/1';
const REFUSED = ['file:///etc/passwd', 'mailto:someone@example.com', 'javascript:alert(1)', 'vscode://file/etc/passwd', 'not a url'];

beforeEach(() => {
  hostMock.openExternal.mockReset().mockResolvedValue(undefined);
});

describe('openTerminalLink', () => {
  it('opens an http or https address in the browser', async () => {
    await openTerminalLink(PR);
    await openTerminalLink('http://localhost:5173/');
    expect(hostMock.openExternal.mock.calls).toEqual([[PR], ['http://localhost:5173/']]);
  });

  it.each(REFUSED)('opens nothing for %s', async (uri) => {
    await openTerminalLink(uri);
    expect(hostMock.openExternal).not.toHaveBeenCalled();
  });
});

describe('loadTerminalLinks', () => {
  it('loads the web-links addon and opens a URL in the output on a click', () => {
    const { term, clickUrl } = linkedTerminal();
    expect(term.loadAddon).toHaveBeenCalledTimes(1);
    clickUrl(PR);
    expect(hostMock.openExternal).toHaveBeenCalledWith(PR);
  });

  it('opens a printed hyperlink (OSC 8) on a click through its link handler', () => {
    const { clickHyperlink } = linkedTerminal();
    clickHyperlink(PR);
    expect(hostMock.openExternal).toHaveBeenCalledWith(PR);
  });

  it.each(REFUSED)('opens nothing for a hyperlink or a URL to %s', (uri) => {
    const { clickHyperlink, clickUrl } = linkedTerminal();
    clickHyperlink(uri);
    clickUrl(uri);
    expect(hostMock.openExternal).not.toHaveBeenCalled();
  });

  it("sends both kinds of link to the caller's own opener", () => {
    const open = vi.fn<(url: string) => Promise<boolean>>().mockResolvedValue(true);
    const { clickHyperlink, clickUrl } = linkedTerminal(open);
    clickHyperlink(PR);
    clickUrl('https://example.com/');
    expect(open.mock.calls).toEqual([[PR], ['https://example.com/']]);
    expect(hostMock.openExternal).not.toHaveBeenCalled();
  });

  it('swallows an opener that fails, so a click raises no unhandled rejection', async () => {
    const { clickHyperlink } = linkedTerminal(async () => { throw new Error('no browser'); });
    expect(() => clickHyperlink(PR)).not.toThrow();
    await Promise.resolve();
  });
});
