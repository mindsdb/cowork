import { DRAFT_LINK_ORIGINS } from '../../../shared/draft-link-origins';
import { isPreviewListenerHost } from '../../../shared/preview-listener';

// How long the server's links live (cowork-server DRAFT_TTL_SECONDS).
export const DRAFT_LINK_TTL_MS = 30 * 60 * 1000;

export class RefusedDraftLink extends Error {
  constructor() {
    super('The server returned no draft link.');
  }
}

// The frame's `src` and the new tab's address for a link from
// `createDraftLink`: an https URL on one of DRAFT_LINK_ORIGINS whose path
// starts at /_t/, rebuilt from that origin so nothing else in the server's
// string reaches a frame or a tab. Anything else is refused.
//
// `prefix` is /_v/ for a generated clip's media link (POST
// /videos/{id}/media-link), which the same hosts serve.
export function draftLinkUrl(link: { url?: unknown } | null, prefix = '/_t/') {
  const raw = typeof link?.url === 'string' ? link.url : '';
  let parsed = null;
  try { parsed = new URL(raw); } catch { parsed = null; }
  const origin = parsed?.protocol === 'https:'
    ? DRAFT_LINK_ORIGINS.find((allowed) => allowed === parsed.origin)
    : undefined;
  if (!parsed || !origin || !parsed.pathname.startsWith(prefix)) throw new RefusedDraftLink();
  return `${origin}${parsed.pathname}${parsed.search}`;
}

// The frame's `src` for a desktop preview listener link: http on one label
// under localhost, an explicit port, a path under /_t/, rebuilt from those
// parts. The port is not compared with /health's: a restarted server may
// listen elsewhere, and its fresh links must still load.
export function previewListenerUrl(raw: unknown) {
  let parsed;
  try { parsed = typeof raw === 'string' ? new URL(raw) : null; } catch { parsed = null; }
  if (!parsed || parsed.protocol !== 'http:' || !parsed.port
      || !isPreviewListenerHost(parsed.hostname) || !parsed.pathname.startsWith('/_t/')) {
    throw new RefusedDraftLink();
  }
  // Without a trailing dot, which would name another origin than the plain host.
  return `http://${parsed.hostname.replace(/\.$/, '')}:${parsed.port}${parsed.pathname}${parsed.search}`;
}

const DRAFT_PAGE = /\/artifacts\/drafts\/([^/]+)\/([^/]+)\/(.+)$/;
const CAPABILITY_PREFIX = /^\/_t\/[^/]+\//;
// Characters and escapes a URL parser or the server could read as a path
// step: the server's draft URLs never contain them.
// eslint-disable-next-line no-control-regex
const PATH_STEP_TRICKS = /[\u0000-\u0020\u007f\\]|%(2e|2f|5c)/i;

function staysUnderCapability(page: string) {
  return !PATH_STEP_TRICKS.test(page)
    && page.split('/').every((segment) => !['', '.', '..'].includes(segment));
}

// The project, artifact and page a URL on the drafts route names, or null.
export function draftRouteParts(draftUrl: unknown) {
  const match = DRAFT_PAGE.exec(String(draftUrl || '').split(/[?#]/)[0]);
  return match ? { projectRef: match[1], artifactId: match[2], page: match[3] } : null;
}

// The page the frame opened from the drafts route, under the link's
// capability: the link names the primary, which need not be that page. A page
// path that could leave the capability's prefix is refused, not swapped for
// the primary, so the frame never shows another page than the one asked for.
export function previewListenerPage(linkUrl: string, draftUrl: unknown) {
  const page = draftRouteParts(draftUrl)?.page;
  const link = new URL(linkUrl);
  const prefix = CAPABILITY_PREFIX.exec(link.pathname);
  if (!page || !prefix) return linkUrl;
  if (!staysUnderCapability(page)) throw new RefusedDraftLink();
  return `http://${link.host}${prefix[0]}${page}${link.search}`;
}

// Why a failed link request means the page should stop asking for links and
// preview drafts through srcdoc, which the same server still serves; null when
// it does not. A link the page cannot frame is refused outright. A 404 means
// links are off only once /health says so (rolled back while the page was
// open): a deleted artifact answers 404 too. `readHealth` is
// host.checkConfigured.
export async function draftLinksWithdrawal(error: { status?: number } | null, readHealth: () => Promise<{ draftLinks?: boolean }>) {
  if (error instanceof RefusedDraftLink) return 'draft_link_refused';
  if (error?.status !== 404) return null;
  try {
    return (await readHealth()).draftLinks === true ? null : 'draft_links_off';
  } catch {
    return null;
  }
}

// Milliseconds until `margin` before a link expires, by this page's clock.
// `expiresAt` is in seconds on the server's clock. When the two clocks
// disagree by more than a link's lifetime (less than the margin left, or more
// than `cap`), the full lifetime from now less the margin (`cap - margin`) is
// the better guess.
export function draftLinkLifetimeMs(expiresAt: number | string | null, now = Date.now(), { cap = DRAFT_LINK_TTL_MS, margin = 0 } = {}) {
  const left = Number(expiresAt) * 1000 - now;
  const trusted = Number.isFinite(left) && left - margin > 0 && left <= cap;
  return trusted ? left - margin : cap - margin;
}

// A published full-stack app's frame token (the view host's _cowork_token)
// lives an hour. Its preview asks for a reload this long before, so the
// overlay is up before the app's first request fails.
export const PUBLISHED_FRAME_TTL_MS = 60 * 60 * 1000;
export const PUBLISHED_FRAME_MARGIN_MS = 90 * 1000;

export function publishedFrameLifetimeMs(expiresAt: number | string | null, now = Date.now()) {
  return draftLinkLifetimeMs(expiresAt, now, { cap: PUBLISHED_FRAME_TTL_MS, margin: PUBLISHED_FRAME_MARGIN_MS });
}
