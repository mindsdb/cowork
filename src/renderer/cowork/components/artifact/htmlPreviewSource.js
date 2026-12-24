// Where a framed HTML preview gets its page from: the one function the
// artifact viewer and the inline chat card (ENG-4684) both load through, so
// the two cannot disagree on how a deployment serves a draft.
//
// It resolves to exactly one of `url` (the frame navigates) or `doc` (the
// frame renders it through `srcdoc`), and never touches React state: the
// caller owns cancellation, the loading flag and what it shows on failure.
//
//   - Org web with signed draft links: a fresh link on the draft host, so the
//     page carries that host's CSP (CDN scripts, fonts and images load).
//   - A draft URL the frame can navigate to (embedded, cross-origin, or the
//     desktop loopback that injects the bearer itself): that URL.
//   - Any other draft URL: fetched with the credential and inlined into a
//     srcdoc document, because a frame navigation cannot carry it.
//   - A fullstack app on an org deployment (`publishedApp`): its artifact
//     host, where it runs once published, since the server can't start its
//     backend there. The view host trades the user's token for a frame
//     credential (publishedFrameCredential), and the frame loads
//     <origin>/_t/<credential>/ without the view host's shell.
//   - Otherwise (desktop / local web): mounted by path, as a static bundle
//     or, for a fullstack app, behind the loopback proxy.
//   - In the desktop main window with the server's preview listener, a draft
//     on this server, a static mount and a fullstack app load from the
//     listener instead of the API port.

import { mountArtifactPreview } from '../../api';
import {
  artifactRef as artifactWorkspaceRef,
  createDraftLink,
  loadArtifactDraftDocument,
  loadArtifactRevision,
} from '../../lib/artifactWorkspaceApi';
import { absoluteDraftUrl, inlineArtifactFrameDocument } from './workspace/inlineArtifactFrame';
import {
  draftLinksWithdrawal,
  draftLinkUrl,
  draftRouteParts,
  previewListenerPage,
  previewListenerUrl,
} from '../../lib/draftLinkRules';
import { setDraftLinks } from '../../../lib/draftLinks';
import { previewListenerPossible, previewListenerUsable } from '../../../lib/previewListener';
import { inlineHtmlFromApi } from '../../lib/inlineHtmlAssets';
import { artifactFrameName } from './useArtifactFrameName';
import { listenerBaseFor } from './listenerBase';
import { withOnlineImages } from './onlineImageProxy';
import { BACKEND_ARTIFACT_TYPES } from '../../lib/artifactKinds';
import { getAccessToken, host } from '../../../platform/host';
import { publishedFrameCredential } from '../../../lib/viewSession';
import { diagnostic } from '../../../../shared/diagnostics';
import i18n from '../../../lib/i18n';
import {
  canFetchDraftWithCredentials,
  draftDirectoryUrl,
  draftFileName,
  draftNavigationIsAuthorized,
  draftPreviewErrorMessage,
  injectDraftBaseHref,
  isAbsoluteArtifactPreviewUrl,
  limitArtifactFrames,
  withArtifactCommentFlag,
  withArtifactVersion,
} from './artifactPreviewUtils';

const tr = (key) => i18n.t(key, { ns: 'artifacts' });

// A published app's address, for the preview frame: an https page on
// another origin than this page and its API, or ''. The frame keeps the app's
// origin (allow-same-origin), which is safe only because that origin is not
// Cowork's: a page on Cowork's own origin with scripts and same-origin could
// reach the shell around it.
export function publishedAppUrl(value) {
  try {
    const url = new URL(String(value || ''));
    if (url.protocol !== 'https:') return '';
    const own = [window.location?.origin, host.getApiOrigin?.()].filter(Boolean)
      .map((origin) => { try { return new URL(origin).origin; } catch { return ''; } });
    return own.includes(url.origin) ? '' : url.href;
  } catch {
    return '';
  }
}

// The notice for each reason a published app's preview can't load.
export const PUBLISHED_FAILURE_MESSAGE_KEYS = {
  no_access: 'viewer.publishedNoAccess',
  password: 'viewer.publishedPassword',
  update_needed: 'viewer.publishedUpdateNeeded',
  retry: 'viewer.publishedRetry',
  unavailable: 'viewer.publishedUnavailable',
};

// The reasons a published app's preview falls back to its frontend from the
// draft when it has one: nothing about them is the viewer's access.
export const PUBLISHED_FALLBACK_REASONS = new Set(['update_needed', 'retry', 'unavailable']);

// What the view host's shell gives the app's frame, so downloads, copy
// buttons and fullscreen work in the preview as on the published page. The
// app keeps its own origin, which is never Cowork's.
export const PUBLISHED_FRAME_SANDBOX =
  'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads';
export const PUBLISHED_FRAME_ALLOW = 'fullscreen; clipboard-write; autoplay';

/**
 * A failed load. `message` is the sentence to show; `cause` the original
 * error; `stage` where it failed, so a caller can tell a refused draft link
 * (which turns links off: see withdrawDraftLinks) from the rest. `port` is
 * the running backend's of a fullstack app that can't show here: the browser
 * can still open it.
 */
export class HtmlPreviewError extends Error {
  constructor(message, { cause = null, stage = '', reason = '', port = null } = {}) {
    super(message);
    this.name = 'HtmlPreviewError';
    this.cause = cause;
    this.stage = stage;
    // For stage 'published': why the app has no preview (publishedFrameCredential's error).
    this.reason = reason;
    this.port = port;
  }
}

/**
 * Turns draft links off for this page when a failed request says so
 * (draftLinksWithdrawal), and logs why: a page that silently stops using
 * links would hide a misconfigured draft host. Every preview then reloads
 * through srcdoc. True when links went off.
 */
export async function withdrawDraftLinks(error) {
  const event = await draftLinksWithdrawal(error, host.checkConfigured);
  if (!event) return false;
  diagnostic('renderer.cowork.components.artifact.htmlPreviewSource', 'WARNING', event, error);
  setDraftLinks(false);
  return true;
}

/**
 * Whether a signed draft link is the way to load this artifact's draft:
 * org web with links on, and a draft on this server's own drafts route (an
 * embedded or another origin's draft URL keeps its own route).
 */
export function usesDraftLink(artifact, draftLinksOn) {
  const draftUrl = artifact?.draftUrl || '';
  return host.isWeb && !!draftLinksOn
    && !!draftUrl && canFetchDraftWithCredentials(draftUrl, host.getApiOrigin());
}

function withFlags(url, cacheVersion, withCommentLayer) {
  const versioned = withArtifactVersion(url, cacheVersion);
  return withCommentLayer ? withArtifactCommentFlag(versioned) : versioned;
}

// A failure here fails the preview rather than falling back to the API port.
// The listener's cached answer is dropped, so a reload asks the server again.
function previewLinkError(error, message) {
  host.forgetPreviewListener();
  return new HtmlPreviewError(message, { cause: error, stage: 'preview-link' });
}

/**
 * @param {object} options
 * @param {object} options.artifact
 * @param {string} options.actionPath    the local path the desktop mount reads
 * @param {boolean} options.hasActionPath a usable local path (none disabled)
 * @param {string} options.cacheVersion  cache-buster for the frame's URL
 * @param {boolean} [options.withCommentLayer]
 * @param {boolean} [options.draftLinkEnabled] see usesDraftLink
 * @param {AbortSignal} [options.signal] aborts the srcdoc inlining
 * @param {{ url: string } | null} [options.publishedApp]
 *   an org deployment's fullstack app: where it's published, and its access.
 *   Only the viewer passes it; its frame keeps the app's own origin.
 * @returns {Promise<{
 *   kind: 'static' | 'proxy' | 'published',
 *   awaitingPublish: boolean,
 *   publishedFallback: string,
 *   url: string,
 *   doc: string,
 *   port: number | null,
 *   expiresAt: string | number | null,
 *   frameName: string | undefined,
 * }>} `frameName`: the name to mount the frame with (useArtifactFrameName)
 */
export async function loadHtmlPreview(options) {
  const source = await loadHtmlPreviewSource(options);
  return { ...source, frameName: await artifactFrameName(source.url) };
}

async function loadHtmlPreviewSource({
  artifact,
  actionPath,
  hasActionPath,
  cacheVersion,
  withCommentLayer = false,
  draftLinkEnabled = false,
  signal,
  publishedApp = null,
}) {
  const draftPreviewUrl = artifact?.draftUrl || '';
  const isBackend = BACKEND_ARTIFACT_TYPES.has(artifact?.type);
  // An org fullstack app not published yet (ENG-5126): its frontend is a page
  // like any other, so it previews from its draft. Its `api()` calls have no
  // backend there, so it shows the data it was built with until it's
  // published; the viewer says so. Only with no address yet: an address
  // that isn't an https page is still refused below.
  const awaitingPublish = isBackend && !!publishedApp && !publishedApp.url && !!draftPreviewUrl;
  // A published app this page can't frame (an environment whose view host or
  // artifact hosts don't serve it, or an old address): its frontend from the
  // draft, with a note, rather than no preview. Access refusals stay errors.
  let publishedFallback = '';
  const result = (fields) => ({
    kind: 'static', url: '', doc: '', port: null, expiresAt: null, awaitingPublish, publishedFallback, ...fields,
  });

  // An org deployment can't start a fullstack app's backend (preview-mount is
  // desktop-only), but the app runs on its artifact host once published. The
  // frame loads that host with a credential from the view host, so a
  // restricted app opens signed in. An address that isn't an https page, or a
  // refusal, is no preview.
  if (isBackend && publishedApp && !awaitingPublish) {
    if (!publishedAppUrl(publishedApp.url)) {
      throw new HtmlPreviewError(tr('viewer.appNotPublishedYet'), { stage: 'published' });
    }
    const frame = await publishedFrameCredential(publishedApp.url, getAccessToken, signal);
    if (frame.error && !(draftPreviewUrl && PUBLISHED_FALLBACK_REASONS.has(frame.error))) {
      const key = PUBLISHED_FAILURE_MESSAGE_KEYS[frame.error] || PUBLISHED_FAILURE_MESSAGE_KEYS.unavailable;
      throw new HtmlPreviewError(tr(key), { stage: 'published', reason: frame.error });
    }
    if (frame.error) {
      publishedFallback = frame.error;
    } else {
      const page = `${frame.origin}/_t/${frame.credential}/`;
      // A token's responses are never cached; a public app's are, for a minute.
      const url = frame.exp == null ? withArtifactVersion(page, cacheVersion) : page;
      return result({ kind: 'published', url, expiresAt: frame.exp });
    }
  }

  if (draftPreviewUrl && (!isBackend || !hasActionPath || awaitingPublish || publishedFallback)) {
    const linkRef = draftLinkEnabled ? artifactWorkspaceRef(artifact) : null;
    if (linkRef) {
      // A new link on every load: each expires (the caller reads `expiresAt`).
      // A link outside the draft hosts is refused here (draftLinkUrl throws),
      // which turns links off like a failed request does.
      let link;
      let linked;
      try {
        link = await createDraftLink(linkRef.projectRef, linkRef.artifactId);
        linked = draftLinkUrl(link);
      } catch (e) {
        throw new HtmlPreviewError(draftPreviewErrorMessage(e, tr('viewer.loadDraftFailed')), { cause: e, stage: 'draft-link' });
      }
      return result({ url: withFlags(linked, cacheVersion, withCommentLayer), expiresAt: link.expiresAt });
    }
    const rawUrl = isAbsoluteArtifactPreviewUrl(draftPreviewUrl)
      ? draftPreviewUrl
      : `${host.getApiOrigin()}${draftPreviewUrl}`;
    const fetchUrl = withFlags(rawUrl, cacheVersion, withCommentLayer);
    // Navigate unless fetch+srcdoc is the only way to carry a credential: a
    // srcdoc document inherits the shell's CSP, which blocks the artifact's
    // CDN scripts, web fonts and remote images (ENG-2818). Embedded content
    // needs no credential, a cross-origin URL must never get one, and the
    // desktop loopback injects it at the network layer.
    const shouldNavigate = !canFetchDraftWithCredentials(rawUrl, host.getApiOrigin())
      || draftNavigationIsAuthorized(host.isElectron, host.isLocalApiOrigin());
    if (shouldNavigate) {
      // On this server with the desktop injecting the bearer: the case the
      // listener replaces. Any other navigable URL keeps its own route.
      if (canFetchDraftWithCredentials(rawUrl, host.getApiOrigin())) {
        try {
          // The draft URL names the project and artifact the page comes
          // from; the card may lack an id or name another project.
          const ref = await previewListenerUsable()
            ? draftRouteParts(draftPreviewUrl) || artifactWorkspaceRef(artifact)
            : null;
          // With no identity from either, no link can be asked for, and the
          // draft keeps its API URL.
          if (ref) {
            const link = await createDraftLink(ref.projectRef, ref.artifactId);
            const page = previewListenerPage(previewListenerUrl(link?.url), draftPreviewUrl);
            // Checked again: this is the string the frame gets.
            return result({ url: withFlags(previewListenerUrl(page), cacheVersion, withCommentLayer) });
          }
        } catch (e) {
          throw previewLinkError(e, draftPreviewErrorMessage(e, tr('viewer.loadDraftFailed')));
        }
      }
      return result({ url: fetchUrl });
    }
    // Org deployment: the forward-auth ingress in front of the drafts route
    // reads only `Authorization: Bearer`, which a frame navigation cannot
    // send, so the draft is fetched and rendered through srcdoc.
    let doc;
    try {
      doc = await loadArtifactDraftDocument(fetchUrl);
    } catch (e) {
      throw new HtmlPreviewError(draftPreviewErrorMessage(e, tr('viewer.loadDraftFailed')), { cause: e, stage: 'draft' });
    }
    if (!doc.isHtml) {
      // Expected only on Desktop (org mode offers .html here): the frame
      // fetches the URL again, which the loopback serves.
      return result({ url: fetchUrl });
    }
    // The files the draft loads from its folder can't carry the token either,
    // so they are inlined with it. The inliner never reads above the draft's
    // own folder. If inlining fails, the draft still shows as it loaded.
    const html = await inlineHtmlFromApi(doc.content, {
      rootUrl: draftDirectoryUrl(fetchUrl),
      filePath: draftFileName(fetchUrl),
      signal,
      chatWorkspaces: false,
    }).catch(() => injectDraftBaseHref(doc.content, fetchUrl));
    // srcdoc inherits the shell's CSP, which blocks online images: they come
    // through the server's image proxy, with a bounded wait (onlineImageProxy).
    const withImages = await withOnlineImages(html, { signal });
    return result({ doc: limitArtifactFrames(withImages) });
  }

  let mounted;
  try {
    mounted = await mountArtifactPreview(actionPath);
  } catch (e) {
    throw new HtmlPreviewError(e?.message || tr('viewer.loadFailed'), { cause: e, stage: 'mount' });
  }
  const { kind, url, previewUrl, artifactDir, port, proxyUrl, backendRunning, launchError } = mounted || {};
  if (kind === 'proxy') {
    if (!artifactDir) throw new HtmlPreviewError(tr('viewer.noArtifactDir'), { stage: 'mount' });
    if (backendRunning === false) {
      throw new HtmlPreviewError(launchError || tr('viewer.backendFailed'), { stage: 'mount' });
    }
    const backendPort = typeof port === 'number' ? port : null;
    // The server hands out the app's own host only while its listener runs,
    // so there is nothing more to ask it.
    if (previewUrl && previewListenerPossible()) {
      let page;
      try {
        page = previewListenerUrl(previewUrl);
      } catch (e) {
        throw new HtmlPreviewError(tr('viewer.proxyUnavailable'), { cause: e, stage: 'preview-link', port: backendPort });
      }
      return result({ kind: 'proxy', url: withFlags(page, cacheVersion, withCommentLayer), port: backendPort });
    }
    if (!proxyUrl) throw new HtmlPreviewError(tr('viewer.proxyUnavailable'), { stage: 'mount' });
    let iframeUrl = proxyUrl;
    try {
      const u = new URL(proxyUrl);
      if (window.location?.protocol) u.protocol = window.location.protocol;
      if (window.location?.hostname) u.hostname = window.location.hostname;
      iframeUrl = u.toString();
    } catch { /* fall through with the raw URL */ }
    // A shell that registers frames but grants the proxy none would cancel the
    // app's every request: only the listener serves apps there.
    if (host.registersArtifactFrames && !await artifactFrameName(iframeUrl)) {
      throw new HtmlPreviewError(tr('viewer.proxyUnavailable'), { stage: 'mount', port: backendPort });
    }
    // The proxy injects the comment marker layer on the same activation flag
    // (preview_proxy.py), baked in at mount time so the src stays stable.
    return result({
      kind: 'proxy',
      url: withFlags(iframeUrl, cacheVersion, withCommentLayer),
      port: backendPort,
    });
  }
  if (!url) throw new HtmlPreviewError(tr('viewer.noMountUrl'), { stage: 'mount' });
  if (kind === 'static' && previewUrl) {
    try {
      if (await previewListenerUsable()) {
        return result({ url: withFlags(previewListenerUrl(previewUrl), cacheVersion, withCommentLayer) });
      }
    } catch (e) {
      // Not the error's own message: a refused link's speaks of a draft.
      throw previewLinkError(e, tr('viewer.loadFailed'));
    }
  }
  // The inert comment bridge goes into the first URL whenever asked for, so
  // transport readiness can change without swapping the frame's `src`.
  return result({ url: withFlags(url, cacheVersion, withCommentLayer) });
}

/**
 * One saved revision of the page, for a frame that shows the artifact as it
 * was (an earlier chat card, ENG-4684): the revision's source from the
 * workspace history, with its folder files inlined as the revision comparison
 * inlines them. The files are the revision's own (ENG-5509), so an earlier
 * version shows the images it had; a server without the revision files
 * route, or a revision saved before revisions kept their files, falls back
 * to the current draft's, as before. Resolves to `{ doc, frameName }`; it
 * never navigates. With the desktop's preview listener, the document's
 * `<base>` is the revision's folder there and the frame gets no name.
 *
 * @param {{ artifact: object, revisionId: string, signal?: AbortSignal }} options
 */
export async function loadHtmlRevision({ artifact, revisionId, signal }) {
  // The frame is a srcdoc: only what wasn't inlined loads from the server, from
  // the revision's folder on the listener where it is used, else against the
  // draft's folder or the revision's files on the API.
  const listenerAnswer = listenerBaseFor(artifact?.draftUrl || '', { revisionId });
  // A frame based on the listener needs no name: its link carries the access.
  const frameName = listenerAnswer.then(({ usable }) => (
    usable ? undefined : artifactFrameName(absoluteDraftUrl(artifact?.draftUrl || ''))
  ));
  let listener;
  let revision;
  try {
    [listener, revision] = await Promise.all([listenerAnswer, loadArtifactRevision(artifact, revisionId)]);
  } catch (e) {
    throw new HtmlPreviewError(draftPreviewErrorMessage(e, tr('viewer.loadFailed')), { cause: e, stage: 'revision' });
  }
  const content = typeof revision?.content === 'string' ? revision.content : '';
  if (!content) throw new HtmlPreviewError(tr('viewer.loadFailed'), { stage: 'revision' });
  const html = await inlineArtifactFrameDocument(content, absoluteDraftUrl(artifact?.draftUrl || ''), {
    signal,
    revisionId: revision?.id || revisionId,
    ...(listener.usable ? { base: listener.baseUrl } : {}),
  });
  return { doc: limitArtifactFrames(html), frameName: await frameName };
}
