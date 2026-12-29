/*
 * The two shells' Content-Security-Policy, pinned.
 *
 * A preview rendered into the iframe through `srcdoc` INHERITS its embedder's
 * policy, so index-web.html's script-src still decides whether a chart in such
 * a preview renders or the panel sits blank. With draft links on, the web
 * preview is a frame navigated to a signed link on an artifact host instead:
 * the artifact follows that host's policy, and the page only has to let the frame
 * load. The hosted build (web with the platform UI on) appends the artifact
 * domain, where draft links and published full-stack apps live, to
 * frame-src/child-src, and the draft hosts to media-src (a web <video> on a
 * signed link), at build time, through withDraftLinkFrameSources; the
 * template does not name it, because self-hosted and white-label pages are
 * built from it too.
 *
 * Desktop navigates its preview frame to its loopback server, so its policy
 * governs the app alone.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { ARTIFACT_HOST_FRAME_SOURCES, DRAFT_LINK_ORIGINS, withDraftLinkFrameSources } from '../shared/draft-link-origins';
import { orgBrandImageOrigins, withOrgBrandImageSources } from '../shared/org-brand-image-origins';
import { GALLERY_CONSOLE_ORIGINS, galleryImageOrigins, withGalleryImageSources } from '../shared/gallery-image-origins';

const ARTIFACT_CDN = 'https://cdn.jsdelivr.net';

const webTemplate = readFileSync(join(__dirname, 'index-web.html'), 'utf8');
const platformWebPage = withGalleryImageSources(withOrgBrandImageSources(withDraftLinkFrameSources(webTemplate)));
const desktopPage = readFileSync(join(__dirname, 'index.html'), 'utf8');

const WEB_PAGES: [string, string][] = [
  ['the web template', webTemplate],
  ['the platform-UI web page', platformWebPage],
];

function policy(html: string): string[][] {
  const meta = /http-equiv="Content-Security-Policy"\s+content="([^"]*)"/.exec(html);
  if (!meta) throw new Error('no CSP meta tag');
  return meta[1].split(';').map((part) => part.trim().split(/\s+/));
}

function directive(html: string, name: string): string[] {
  const found = policy(html).find(([directiveName]) => directiveName === name);
  if (!found) throw new Error(`no ${name} directive`);
  return found.slice(1);
}

// Wildcard https sources other than the Drive picker's image host.
function artifactWildcards(sources: string[]): string[] {
  return sources.filter(
    (source) => source.startsWith('https://*.') && source !== 'https://*.googleusercontent.com',
  );
}

// Sources on the artifact domain or on one of our own app domains, apex included.
function ourDomains(sources: string[]): string[] {
  return sources.filter((source) => /(^|[/.])mindshub\.(co|ai)(:|\/|$)/.test(source));
}

// A scheme source such as https: or a bare * would admit every host.
function schemeSources(sources: string[]): string[] {
  return sources.filter((source) => source === '*' || /^[a-z][a-z0-9+.-]*:$/i.test(source));
}

describe('shell CSP', () => {
  /*
   * The visual editor, the revision comparison and the srcdoc fallback (any
   * deployment that issues no draft links, self-hosted ones included) still
   * inherit this policy, and anton's dashboards load Tailwind and ECharts from
   * this host. It comes out only when nothing renders through srcdoc.
   */
  it.each(WEB_PAGES)('keeps the chart CDN in %s for previews that still render through srcdoc', (_name, html) => {
    expect(directive(html, 'script-src')).toContain(ARTIFACT_CDN);
  });

  it.each(WEB_PAGES)('keeps script-src in %s to the Drive picker and that one CDN', (_name, html) => {
    const hosts = directive(html, 'script-src').filter((token) => token.startsWith('https://'));
    expect(hosts).toEqual(['https://apis.google.com', ARTIFACT_CDN]);
  });

  /*
   * A srcdoc preview's web fonts (pinned Fontsource packages) come from the
   * same CDN as its charts: the stylesheet in style-src and the font files it
   * names in font-src (ENG-5497). That CDN, and no other host or scheme.
   */
  it.each(WEB_PAGES)("lets previews in %s load web fonts from the chart CDN only", (_name, html) => {
    for (const name of ['style-src', 'font-src']) {
      const sources = directive(html, name);
      expect(sources.filter((token) => token.startsWith('https://'))).toEqual([ARTIFACT_CDN]);
      expect(schemeSources(sources).filter((token) => token !== 'data:')).toEqual([]);
    }
  });

  it('gives the platform-UI web page the template script-src unchanged', () => {
    expect(directive(platformWebPage, 'script-src')).toEqual(directive(webTemplate, 'script-src'));
  });

  /*
   * Self-hosted and white-label pages are the template as it is, so it names
   * no artifact host and nothing else on our domains anywhere in its policy.
   */
  it('keeps the web template free of the artifact domain and our domains', () => {
    for (const origin of DRAFT_LINK_ORIGINS) expect(webTemplate).not.toContain(origin);
    expect(webTemplate).not.toContain('*.mindshub.co');
    expect(ourDomains(policy(webTemplate).flatMap((parts) => parts.slice(1)))).toEqual([]);
  });

  /*
   * The preview frames draft links and published full-stack apps, both on the
   * artifact domain. One build serves every environment and a meta CSP can't
   * name the host of the artifact on screen, so the page lists the artifact
   * domain's wildcard and nothing else on our domains: never one of our app
   * domains, which would let a frame load the console or cowork itself.
   */
  it.each(['frame-src', 'child-src'])('lets the platform-UI web page frame the artifact domain only in %s', (name) => {
    const sources = directive(platformWebPage, name);
    expect(artifactWildcards(sources)).toEqual([...ARTIFACT_HOST_FRAME_SOURCES]);
    expect(ourDomains(sources)).toEqual([...ARTIFACT_HOST_FRAME_SOURCES]);
    expect(schemeSources(sources)).toEqual([]);
  });

  it.each(['frame-src', 'child-src'])('lets the web template frame no artifact host in %s', (name) => {
    const sources = directive(webTemplate, name);
    expect(artifactWildcards(sources)).toEqual([]);
    expect(ourDomains(sources)).toEqual([]);
    expect(schemeSources(sources)).toEqual([]);
  });

  it.each(WEB_PAGES)('gives frame-src and child-src the same sources in %s', (_name, html) => {
    expect(directive(html, 'child-src')).toEqual(directive(html, 'frame-src'));
  });

  /*
   * Org logos and icons come from auth, so the hosted page's
   * img-src names exactly the auth hosts on top of the template's, and the
   * template (self-hosted and white-label) names none of them.
   */
  it('lets the platform-UI web page load org brand images and gallery pictures from the auth and console hosts only', () => {
    expect(directive(platformWebPage, 'img-src')).toEqual([
      ...directive(webTemplate, 'img-src'), ...orgBrandImageOrigins(undefined), ...galleryImageOrigins(undefined),
    ]);
    expect(ourDomains(directive(webTemplate, 'img-src'))).toEqual([]);
  });

  /*
   * Desktop never frames an artifact host (it navigates to its loopback server),
   * so neither the artifact domain nor the CDN belong in its policy.
   */
  it('does not widen the desktop shell', () => {
    expect(directive(desktopPage, 'script-src')).not.toContain(ARTIFACT_CDN);
    expect(directive(desktopPage, 'style-src')).not.toContain(ARTIFACT_CDN);
    expect(directive(desktopPage, 'font-src')).not.toContain(ARTIFACT_CDN);
    expect(ourDomains(directive(desktopPage, 'frame-src'))).toEqual([]);
    expect(ourDomains(directive(desktopPage, 'child-src'))).toEqual([]);
  });

  /*
   * A scheme source such as https: would let any frame in the desktop app,
   * the preview's editor frame included, load any site.
   */
  /*
   * The Use Case Gallery reads its list and pictures from the console. Desktop
   * is one bundle for every build kind, so it names production and staging,
   * for images and reads only: never a frame, and never a dev host.
   */
  it('lets the desktop shell read and show gallery pictures from the console hosts only', () => {
    expect(ourDomains(directive(desktopPage, 'img-src'))).toEqual([...GALLERY_CONSOLE_ORIGINS]);
    expect(ourDomains(directive(desktopPage, 'connect-src'))).toEqual([...GALLERY_CONSOLE_ORIGINS]);
    expect(schemeSources(directive(desktopPage, 'img-src'))).toEqual(['data:', 'blob:']);
  });

  it.each(['frame-src', 'child-src'])('lets the desktop shell frame only its loopback server and preview listener hosts in %s', (name) => {
    expect(schemeSources(directive(desktopPage, name))).toEqual([]);
    expect(directive(desktopPage, name)).toEqual(['http://127.0.0.1:*', 'http://localhost:*', 'http://*.localhost:*']);
  });

  // A video plays from the loopback server (desktop), from a blob read with
  // the credential (both), or, in the hosted build, from a signed draft link.
  it('lets the shells play media from their own server, blobs and the hosted build the draft hosts', () => {
    expect(directive(desktopPage, 'media-src')).toEqual(["'self'", 'blob:', 'http://127.0.0.1:*']);
    expect(directive(webTemplate, 'media-src')).toEqual(["'self'", 'blob:']);
    expect(directive(platformWebPage, 'media-src')).toEqual(["'self'", 'blob:', ...DRAFT_LINK_ORIGINS]);
  });

  it('lets the desktop shell open the realtime WebSocket to its own server', () => {
    // getApiOrigin() addresses the sidecar as http://127.0.0.1:<port>.
    expect(directive(desktopPage, 'connect-src')).toContain('ws://127.0.0.1:*');
  });

  // A srcdoc preview's `<base>` can be on the preview listener, so its fetches go there.
  it('lets the desktop shell connect to preview listener hosts, and widens no other list for them', () => {
    expect(directive(desktopPage, 'connect-src')).toContain('http://*.localhost:*');
    for (const name of ['default-src', 'script-src', 'style-src', 'img-src', 'font-src']) {
      expect(directive(desktopPage, name).filter((s) => /localhost|127\.0\.0\.1/.test(s))).toEqual([]);
    }
  });

  it('gives frame-src and child-src the same sources in the desktop shell', () => {
    expect(directive(desktopPage, 'child-src')).toEqual(directive(desktopPage, 'frame-src'));
  });
});

/*
 * A copy of cowork-server's preview policy (cowork/preview_policy.py), which cowork's CI cannot check out.
 * Static pages and fullstack drafts awaiting publish render through srcdoc and inherit the web shell's CSP.
 */
const PREVIEW_POLICY = JSON.parse(readFileSync(join(__dirname, '../shared/preview-policy.json'), 'utf8'));

// Whether a CSP source list admits https://host.
function allowsHost(sources: string[], host: string): boolean {
  return sources.some(
    (source) =>
      source === '*' ||
      source === 'https:' ||
      source === `https://${host}` ||
      (source.startsWith('https://*.') && host.endsWith(source.slice('https://*'.length))),
  );
}

const POLICY_DIRECTIVES: [string, string][] = [
  ['script_hosts', 'script-src'],
  ['style_hosts', 'style-src'],
  ['img_hosts', 'img-src'],
  ['connect_hosts', 'connect-src'],
];

describe('shell CSP and the preview policy', () => {
  it('reads version 1 of the policy, with a script host for static pages', () => {
    expect(PREVIEW_POLICY.version).toBe(1);
    expect(PREVIEW_POLICY.static.script_hosts.length).toBeGreaterThan(0);
  });

  // One case per page, page kind and list the policy fills, so no case checks nothing.
  const cases = WEB_PAGES.flatMap(([name, html]) =>
    ['static', 'live_app'].flatMap((kind) =>
      POLICY_DIRECTIVES.filter(([list]) => (PREVIEW_POLICY[kind][list] ?? []).length > 0).map(
        ([list, csp]) => [name, kind, list, csp, html],
      ),
    ),
  );

  it('checks every list the policy fills', () => {
    expect(cases.length).toBeGreaterThan(0);
  });

  it.each(cases)('lets a srcdoc preview in %s load every %s %s through %s', (_name, kind, list, csp, html) => {
    for (const host of PREVIEW_POLICY[kind][list]) {
      expect(allowsHost(directive(html, csp), host), host).toBe(true);
    }
  });

  it('admits a host only through its own source, a wildcard for its domain, or a scheme', () => {
    expect(allowsHost(['https://cdn.jsdelivr.net'], 'cdn.jsdelivr.net')).toBe(true);
    expect(allowsHost(['https://*.example.test'], 'tiles.example.test')).toBe(true);
    expect(allowsHost(['https:'], 'tiles.example.test')).toBe(true);
    expect(allowsHost(['https://cdn.jsdelivr.net'], 'tiles.example.test')).toBe(false);
    expect(allowsHost(['https://*.example.test'], 'example.test.evil')).toBe(false);
  });
});
