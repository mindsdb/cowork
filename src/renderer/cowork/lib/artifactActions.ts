import i18n from '../../lib/i18n';

type Availability = {
  orgMode?: boolean;
  hasBridge?: boolean;
  published?: boolean;
  hasDraft?: boolean;
  canDownload?: boolean;
  canPreviewInline?: boolean;
  canPreviewDraft?: boolean;
  canPreviewPublished?: boolean;
};

const tr = (key: string, vars?: Record<string, unknown>) => i18n.t(`messages.artifactActions.${key}`, { ns: 'projects', ...vars });
/*
 * Which artifact card actions exist, per deployment mode.
 *
 * In an org deployment the in-app preview/review reads the authenticated draft
 * URL, so it is offered wherever an artifact is rendered; OS/file actions and
 * owner-side publish controls remain desktop-only.
 *
 * Open and Copy link need a published URL to point at. Download needs the
 * authenticated draft URL: on an org deployment it is the only route to the
 * bytes, and it is set for every artifact with a primary file — so a .xlsx or
 * .docx the viewer cannot render is downloadable rather than a dead end
 * (ENG-2044). An action that cannot work is not offered rather than offered
 * disabled — there is nothing the user could do to enable it from the card.
 */

const ORG_MODE_ALWAYS = new Set(['preview', 'delete', 'remove-from-project']);
const ORG_MODE_NEEDS_URL = new Set(['open', 'copy-url']);
const ORG_MODE_NEEDS_DRAFT = new Set(['download']);
// Reveal reaches the local filesystem through the Electron bridge.
const NEEDS_BRIDGE = new Set(['reveal']);
/*
 * Download streams the file from its serve or draft URL. Desktop always offers
 * it; the web build against a local server offers it when the card carries one
 * of those URLs (`canDownload`, from canDownloadArtifact).
 */
const NEEDS_BRIDGE_OR_FILE_URL = new Set(['download']);

/** What a click shows once a file with no preview has downloaded. */
export const NO_PREVIEW_DOWNLOADED_NOTE = 'No preview for this file type; downloaded instead.';
export const noPreviewDownloadedNote = () => tr('noPreviewDownloaded');

export function isArtifactActionAvailable(id: string, { orgMode, hasBridge, published, hasDraft, canDownload }: Availability = {}) {
  if (orgMode) {
    if (ORG_MODE_ALWAYS.has(id)) return true;
    if (ORG_MODE_NEEDS_URL.has(id)) return Boolean(published);
    if (ORG_MODE_NEEDS_DRAFT.has(id)) return Boolean(hasDraft);
    return false;
  }
  /*
   * Second, independent gate: if /health was unreachable at boot then orgMode
   * is a guess. Reveal needs a real filesystem either way, and a download needs
   * the bridge or a URL that carries the bytes.
   */
  if (NEEDS_BRIDGE.has(id)) return Boolean(hasBridge);
  if (NEEDS_BRIDGE_OR_FILE_URL.has(id)) return Boolean(hasBridge || canDownload);
  return true;
}

/**
 * What a click on the artifact's own body should do.
 *
 * `'preview'` opens the in-app viewer, `'os'` hands the path to the desktop
 * shell, `'published'` opens the public URL, `'download'` saves the file, and
 * `null` means the body is not clickable at all.
 *
 * Separate from `isArtifactActionAvailable` because this is a choice between
 * mutually exclusive destinations rather than a per-action yes/no, and every
 * surface that renders an artifact body has to make it: the inline chat card,
 * the rail's Working-folder list and the artifacts grid each had their own
 * copy, keyed only on the file extension.
 *
 * A click means "show me this artifact" in both deployments, so org mode
 * previews whatever the draft URL can render and keeps the shared URL as a
 * named action beside it. Sending the click to the shared page instead put a
 * browser tab between the user and their own artifact, and the artifacts whose
 * draft cannot be rendered — a fullstack app, an image — still go there.
 *
 * An org artifact the draft cannot render and nobody has shared still has its
 * bytes behind the draft URL, so the click saves the file instead of dying
 * with "no shared link yet" (ENG-2044). Only when there is no primary file at
 * all is there genuinely nowhere to go.
 *
 * Locally, a file the viewer cannot render goes to the desktop shell when there
 * is one. The web build against a local server has no shell, so it saves the
 * file from its serve or draft URL (`canDownload`) instead of leaving the click
 * dead. Either way a `'download'` from a click shows NO_PREVIEW_DOWNLOADED_NOTE
 * once the download succeeds.
 *
 * `canPreviewInline` and `canPreviewDraft` stay the caller's to compute: the
 * extension rules differ slightly per surface and are not what this decides.
 * `canPreviewOrgDraft` in `artifactKinds.js` is the shared org-mode answer, and
 * every surface adds `canPreviewDocument` from `preview/kinds.js` to both.
 */
export function artifactOpenTarget({
  orgMode, published, canPreviewInline, canPreviewDraft, canPreviewPublished, hasBridge, hasDraft, canDownload,
}: Availability = {}) {
  if (orgMode) {
    // A full-stack app previews from its published address (the viewer frames
    // it), so it gets Preview like a page, not the shared page in a tab.
    if (canPreviewDraft || (canPreviewPublished && published)) return 'preview';
    if (published) return 'published';
    return hasDraft ? 'download' : null;
  }
  if (canPreviewInline) return 'preview';
  if (hasBridge) return 'os';
  return canDownload ? 'download' : null;
}

/**
 * Whether the CLIENT has to unpublish before deleting.
 *
 * Deleting a published artifact must never leave an orphaned public copy, and
 * two paths enforce that. On desktop the client unpublishes first, because its
 * delete goes to the path-addressed `DELETE /artifacts/?path=`, which only
 * removes the folder. In org mode the client must NOT: `DELETE /publish` is
 * desktop-only (it addresses artifacts by absolute server path and resolves the
 * credential from stored provider settings, neither of which exists on an org
 * deployment) and answers 501, which aborted the whole delete before it started.
 *
 * Nothing is lost by skipping it there — `services/artifacts.delete_artifact`
 * unpublishes first itself, with the acting user's turn key rather than a stored
 * provider key, and leaves the folder on disk if that fails.
 *
 * This only became reachable when auto-publishing was switched on: the client
 * step is guarded by `published`, so before then no artifact ever had a URL for
 * it to act on.
 */
export function needsClientUnpublishBeforeDelete({ orgMode, published }: Availability = {}) {
  return !orgMode && Boolean(published);
}
