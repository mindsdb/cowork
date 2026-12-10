import { downloadUnavailableMessage } from '../lib/browserDownload';
// Live artifacts page — mirrors the Projects header / filter pattern.
//
// Header:    "Live artifacts" Inter title + Inter subtitle (no CTA —
//            artifacts are produced by Anton, not authored here).
// Filter:    search (⌘K) · sort pill · count · grid/list toggle.
// Sort:      default "Published first", then Recent · Oldest · Title · Type.
// Grid:      ArtifactBubble cards as today (HTML preview, URL pill,
//            Publish/Unpublish action).
// List:      kit rows (ListGroup / ListItem) — icon · title · filename, then
//            status · project · updated inline, ↗ and ⋯ shown at rest.

import { forwardRef, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { projectLabel } from '../lib/projectLabel';
import { findDefaultProject, ownerDisplayName } from '../lib/sharedResourceAccess';
import { SharingSectionTitle } from '../components/SharingSectionTitle';
import Ico from '../components/Icons';
import { Card } from '../components/ui/Card';
import OverflowMenu from '../components/OverflowMenu';
import { useToastManager } from '../components/ui/Toast';
import { Button, Tooltip } from '../components/ui';
import { Checkbox } from '../components/ui/Checkbox';
import { badgeVariants } from '../components/ui/Badge';
import { cn } from '../lib/cn';
import {
  revealArtifact, unpublishArtifact, updateArtifact, cloudApi,
  publishTargetPath, artifactServeUrl, openArtifactFile,
} from '../api';
import { copyText } from '../lib/clipboard';
import { projectNameOf } from '../lib/artifactProject';
import {
  noPreviewDownloadedNote, artifactOpenTarget, isArtifactActionAvailable, needsClientUnpublishBeforeDelete,
} from '../lib/artifactActions';
import { deleteArtifactAndSync, noteArtifactDeleted, revalidate } from '../lib/artifactsStore';
import { RemoveArtifactDialog, REMOVE_ACTION } from '../components/project/RemoveArtifactDialog';
import { useOrgMode } from '../../lib/orgMode';
import { useLiveApps } from '../../lib/liveApps';
import { shareLiveAppLabel, canShareLiveApp, isLiveAppCard } from '../lib/liveAppSharing';
import {
  launchLiveAppLabel, canLaunchLiveApp, launchLiveAppPrompt, liveAppLines, liveAppOpenAddress,
} from '../lib/liveAppState';
import { useLiveAppStates } from '../hooks/useLiveAppStates';
import { LiveAppShareDialog } from '../components/artifacts/LiveAppShareDialog';
import { SharedLiveAppsSection } from '../components/artifacts/SharedLiveAppsSection';
import { downloadArtifactFile } from '../lib/artifactDownload';
import {
  canDownloadArtifact, canDownloadOrgDraft, canPreviewLocally, canPreviewOrgDraft, canShowInBrowserTab,
  isHtmlArtifact, isPublishableArtifact, isBackendArtifact, isInlinePreviewable, isWidgetArtifact,
} from '../lib/artifactKinds';
import { canPreviewDocument } from '../preview/kinds';
import { askAgentAbout } from '../lib/docViewContext';
import { ArtifactViewer } from '../components/artifact';
import DocModal from '../components/doc/DocModal';
import { docPageTarget, isDocArtifact } from '../components/doc/docArtifact';
import {
  ARTIFACT_AUDIENCE_ORDER, AUDIENCE_CHOICE, artifactAudienceChoice, groupArtifactsBySection, isOrgSharingOn, canRemoveFromProject,
} from '../lib/orgSharing';
import { useArtifactAudiencesState } from '../hooks/useArtifactAudiences';
import { useKnownPeople, useMindsHubTeams, useSharingCapabilities, useSharingOrgName } from '../hooks/useOrgSharing';
import { artifactOwnerUserId } from '../lib/artifactAuthorship';
import { LOAD_STATUS } from '../lib/sharingContract';
import {
  publishRefusalMessage, unapprovedDatasourcesNotice,
} from '../components/artifact/publish/publishErrors';
import {
  reportLinkCopied, reportWithdrawal,
  shareSnapshot,
} from '../lib/artifactShareAnalytics';
import { republishNotice, stopSharingNotice } from '../components/artifact/publish/linkLeftLive';
import { ArtifactIcon, splitArtifactName, displayTitle, fileNameOf, isWebAppArtifact } from '../components/artifacts/ArtifactIcon';
import {
  ArtifactStatus, ArtifactStatusOrgName, ArtifactStatusTeams, audienceChoiceLabel,
} from '../components/artifacts/ArtifactStatus';
import { ArtifactOwnerNamesProvider, useArtifactAuthorship } from '../hooks/useArtifactAuthorship';
import {
  PageHeader,
  FilterRow,
  FilterMenu,
  FilterChips,
  SearchInput,
  SortPill,
  HoverMenu,
  ViewToggle,
  CollectionState,
  ListGroup,
  ListItem,
  ItemActions,
  useCollectionShortcut,
  useCollectionView,
  useSelection,
  SelectionBar,
  SelectToggle,
} from '../components/collection';
import { ConfirmModal } from '../components/ConfirmModal';
import { host } from '../../platform/host';
import { surfaceCopy } from '../lib/surface';
import { PLATFORM_UI } from '../../lib/deployment';
import { useRevealOnHover } from '../hooks/useRevealOnHover';
import { forgetOpenCommentCount, useOpenCommentCounts } from '../hooks/useOpenCommentCounts';
import i18n, { useTranslation } from '../../lib/i18n';
import { useCloud } from '../lib/cloudAvailability';
import { isCloudItem } from '../lib/cloudItems';
import { OriginChatContext } from '../lib/originChat';
import { cloudMenuAllows, deleteCloudArtifact, stopSharingCloudArtifact } from '../lib/cloudArtifactActions';
import { useCloudArtifacts } from '../hooks/useCloudArtifacts';
import CloudBadge from '../components/cloud/CloudBadge';
import ProjectPlaceIcon from '../components/cloud/ProjectPlaceIcon';
import CloudSectionNotice from '../components/cloud/CloudSectionNotice';
import MoveToCloudBanner from '../components/artifacts/MoveToCloudBanner';

const tr = (key, vars) => i18n.t(key, { ns: 'artifacts', ...vars });

const EMPTY_ARTIFACTS = [];

// A cloud card's menus offer the cloud's own actions (lib/cloudArtifactActions).
const allowedFor = (artifact) => (it) => cloudMenuAllows(artifact, it);

// Page padding of the row group, shared with its loading skeleton so loading
// does not shift the layout.
const LIST_CLASS = 'mx-8 mb-[60px]';

// How long the page waits for what decides its sections (sharing, teams, who
// restricted artifacts reach) before showing anyway, so a slow or failing read
// never leaves it loading (ENG-4585).
export const GROUPING_WAIT_MS = 4000;

// One empty list, so a page without teams doesn't hand a new array to the
// badges' context and memos on every render.
const NO_TEAMS = Object.freeze([]);

// With sharing in the org, artifacts are grouped by whose they are (ENG-4647):
// Yours, and Shared by others. Who each reaches is its badge and the Access
// filter, never its group.
// Sort options for the artifacts collection. Per-page (publishing
// state isn't relevant to other collections).
// Labels are artifactsView.sort.<id>, translated where the pill renders.
const SORT_IDS = ['published', 'recent', 'oldest', 'title', 'type'];

// ─── Helpers ─────────────────────────────────────────────────────────────

// projectNameOf moved to lib/artifactProject.js — in org mode the list spans every
// project of the organization, so the label has to come from the card's projectId /
// projectName rather than from its filesystem path.

// Resolve to the actual project object so the label can navigate
// the user to that project's detail view. Returns null when the
// artifact's path doesn't fall under any known project root — in
// that case the label stays informational (no click affordance).
function projectOf(artifact, projects = []) {
  const p = artifact?.path || '';
  if (!p) return null;
  return projects.find((proj) => {
    if (!proj?.path) return false;
    const pre = proj.path.replace(/\/+$/, '') + '/';
    return p.startsWith(pre);
  }) || null;
}

// "Updated" is pre-formatted by the server (e.g. "3h ago") from the same
// content_mtime this sorts by (ENG-1123 Bug 2) — so the sort order and the
// printed age can no longer disagree. a.mtime is always a plain number of
// seconds (content_mtime) or absent/0 — never a string, so no Date.parse.
export function timestampOf(a) {
  return a.mtime || 0;
}

// Kind pill — short uppercase tag for the file type. Pulls from
// `artifact.kind` or falls back to the file extension.
// Who an artifact belongs to, for the Owner filter: the caller's own, a
// colleague by user id, or someone the server could not name.
const OWNER_ME = 'me';
const OWNER_UNKNOWN = 'unknown';
function ownerKeyOf(a) {
  const caps = a?.capabilities;
  if (!caps || caps.role !== 'reviewer') return OWNER_ME;
  return artifactOwnerUserId(caps) || OWNER_UNKNOWN;
}

// For the Status filter: shared or not. There is no separate "Draft" status
// for a kind that can't be shared yet (ENG-4647): it isn't shared either.
function statusOf(a) {
  return a?.publishedUrl ? 'shared' : 'not_shared';
}

function kindOf(a) {
  if (a.kind) return String(a.kind).toLowerCase();
  const ext = (a.ext || '').replace(/^\./, '').toLowerCase();
  return ext || 'file';
}

// Shared by both comparison levels below, so a numeric-aware order (v2
// before v10) applies consistently to the primary compare AND the filename
// tie-break — using different collator options per level would let the
// tie-break re-introduce the wrong order it's supposed to help fix.
// Locale pinned to 'en' (not `undefined`, i.e. not the runtime's default
// locale) so digit-vs-letter collation order — and therefore this file's
// own test fixtures — can't vary between a developer's machine and CI.
// No `sensitivity: 'base'`: default sensitivity treats "Report" and "report"
// as unequal, which matters here — the tie-break must only ever run when the
// primary text is truly identical on screen, not merely case/accent-equivalent.
const NAME_COLLATOR = new Intl.Collator('en', { numeric: true });

export function titleCompare(a, b) {
  const t = NAME_COLLATOR.compare(displayTitle(a), displayTitle(b));
  if (t !== 0) return t;
  // Tie-break only when a visible secondary line exists on both sides —
  // web-app artifacts render no secondary line, so there is nothing on
  // screen to justify breaking the tie by (falling back to fileNameOf here
  // would reintroduce the exact "invisible sort key" bug this fixes).
  if (isWebAppArtifact(a) || isWebAppArtifact(b)) return 0;
  return NAME_COLLATOR.compare(fileNameOf(a), fileNameOf(b));
}

// ─── Card / Bubble (grid view) ───────────────────────────────────────────

// Ghost icon button for the card header (open ↗ / ⋯). forwardRef so the
// kebab can be the anchor for the page-level HoverMenu.
// Hover treatment stays a JS handler (mutates .style on over/out) — a
// deliberate carry-over, not converted to a CSS `hover:` variant here.
const CardIconButton = forwardRef(function CardIconButton({ onClick, ariaLabel, children, ...rest }, ref) {
  return (
    <button
      ref={ref}
      type="button"
      aria-label={ariaLabel}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={onClick}
      {...rest}
      style={{
        width: 28, height: 28, borderRadius: 7,
        display: 'inline-grid', placeItems: 'center',
        background: 'transparent', border: 0, padding: 0, cursor: 'pointer',
        color: 'var(--ink-4)', transition: 'background var(--dur-hover) ease, color var(--dur-hover) ease',
      }}
      onMouseOver={(e) => { e.currentTarget.style.background = 'var(--surface-2)'; e.currentTarget.style.color = 'var(--ink)'; }}
      onMouseOut={(e) => { e.currentTarget.style.background = 'transparent'; e.currentTarget.style.color = 'var(--ink-4)'; }}
    >
      {children}
    </button>
  );
});

/*
 * Download with feedback. `downloadArtifactFile` is async and fallible — an
 * expired bearer, a file deleted server-side, or a network drop resolves it
 * false — and a discarded promise leaves the click doing nothing at all
 * (review pass 2 on #764). Every download this page offers routes through
 * here so the failure reaches a toast. `note`, when given, is a neutral toast
 * shown only once the download succeeded.
 */
async function downloadWithFeedback(artifact, toastManager, { note } = {}) {
  if (!(await downloadArtifactFile(artifact, { entry: 'list' }))) {
    toastManager.add({ title: downloadUnavailableMessage(tr('artifactsView.downloadFailed')), type: 'danger' });
    return;
  }
  if (note) toastManager.add({ title: note });
}

// Open comments on one of the caller's own artifacts (ENG-4560): an accent
// pill with the count, drawn only when there is at least one. A click opens
// the preview on its Comments panel, and only that: the row or card under it
// does not open as well.
function OpenCommentsCounter({ count, onOpen }) {
  const { t } = useTranslation('artifacts');
  if (!count || !onOpen) return null;
  const label = t('artifactsView.openComments', { count });
  return (
    <Tooltip
      content={(
        <span className="flex flex-col gap-0.5">
          <span className="font-semibold">{label}</span>
          <span className="opacity-80">{t('artifactsView.openCommentsHint')}</span>
        </span>
      )}
    >
      <button
        type="button"
        aria-label={label}
        data-testid="open-comments"
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => { e.stopPropagation(); onOpen(); }}
        className={cn(
          badgeVariants({ variant: 'accent', size: 'sm' }),
          'm-0 shrink-0 cursor-pointer font-semibold tabular-nums transition-colors',
          'hover:bg-[color-mix(in_srgb,var(--accent)_18%,transparent)]',
          'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent',
        )}
      >
        <span className="inline-flex shrink-0" aria-hidden="true">{Ico.chats(12)}</span>
        {count > 99 ? '99+' : count}
      </button>
    </Tooltip>
  );
}

function ArtifactBubble({ artifact, projects = [], onOpenViewer, onOpenComments, openComments = null, onMenuOpen, isMenuOpen, phase, onOpenProject, liveLines = null, liveAppCard = false, liveAppAddress = '', select }) {
  /* Same open rules as the list row: the body opens the best destination, and
     ↗ opens the artifact outside the app. */
  const { target, openBest, openOutside, canOpenOutside } = useArtifactOpen(artifact, onOpenViewer, { liveAppCard, liveAppAddress });
  const orgMode = useOrgMode() || isCloudItem(artifact);
  const { t } = useTranslation('artifacts');

  const { hoverProps } = useRevealOnHover(isMenuOpen);
  const kebabRef = useRef(null);

  // Not `projectLabel`: that name belongs to the imported
  // `projectLabel(project)` function the tooltip below calls, and shadowing it
  // with this string made that call throw "projectLabel is not a function",
  // blanking the whole page. Not `projectName` either — that name is reserved
  // for slugs (projectLabelSurfaces guards it). This is a resolved display
  // label: projectNameOf routes through projectLabel itself.
  const projectDisplay = projectNameOf(artifact, projects);
  // The project the artifact belongs to. When resolved, the project label
  // becomes a clickable affordance that navigates to that project's page.
  const projectMatch = projectOf(artifact, projects);
  const canOpenProject = !!(projectMatch && typeof onOpenProject === 'function');

  // Hand the click off to the parent — it owns the single shared
  // menu so the dropdown isn't rendered inside the card (cards
  // apply `transform` on hover, which would re-anchor a
  // position:fixed descendant to the card instead of the viewport).
  const openMenu = (e) => {
    e.stopPropagation();
    if (!kebabRef.current) return;
    onMenuOpen?.(artifact, kebabRef.current.getBoundingClientRect());
  };

  // Publishable = HTML, Markdown and files shared as a page of their own
  // (isPublishableArtifact, the same predicate the Share action and the
  // backend use); the badge's hover says whether an unshared one can be
  // shared. Distinct from isWebAppArtifact (icon / name-only), so a .md is a
  // "file" (shows its extension) yet still publishable. The name renders
  // base-truncated with the extension always visible.
  const publishable = isPublishableArtifact(artifact);
  // The owner's name, "Another member" or "Unknown owner" (ENG-2979,
  // ENG-4455). Null for the viewer's own artifact, so ArtifactStatus renders
  // exactly what it did before.
  const authorship = useArtifactAuthorship(artifact.capabilities);
  const { base, secondary } = splitArtifactName(artifact);
  // A duplicated live app says whose it was, in the line a web app leaves empty.
  const received = liveLines?.received ?? null;
  // ↗
  const onOpenExternal = (e) => {
    e.stopPropagation();
    openOutside();
  };

  return (
    <Card
      as="div"
      interactive
      padding="none"
      className="railed cw-artifact-card flex flex-col"
      selected={!!select?.checked}
      {...hoverProps}
      // In select mode a click ticks the card (ENG-4937).
      onActivate={select ? select.onChange : openBest}
    >
      {/* Body — icon + name·ext + actions, then the status row. */}
      <div className="flex flex-col gap-3 py-[14px] px-4 flex-1">
        <div className="flex items-center gap-[10px] min-w-0">
          {select && (
            // Above the card's own click, which also ticks it.
            <span className="relative z-10 inline-flex shrink-0 self-start mt-0.5" onClick={(e) => e.stopPropagation()}>
              <Checkbox size="sm" checked={select.checked} onCheckedChange={select.onChange} aria-label={select.label} />
            </span>
          )}
          <span className="inline-flex shrink-0 self-start mt-0.5">
            <ArtifactIcon artifact={artifact} size={18} />
          </span>
          {/* Name: title primary, filename secondary (ENG-1123 Bug 1) — the
              secondary line always renders (empty for web apps) so row
              height stays uniform whether or not there's a filename. */}
          <div className="flex flex-col gap-0.5 min-w-0 flex-1">
            <div
              className="flex items-baseline min-w-0 font-[family-name:var(--font-display)] text-base font-semibold leading-[1.2]"
              title={base}
            >
              <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-ink">{base}</span>
            </div>
            <div
              className="flex items-baseline min-w-0 font-[family-name:var(--font-body)] text-[12px] leading-[1.2] min-h-[1.2em]"
              title={received || (secondary ? secondary.name + secondary.ext : undefined)}
            >
              {received ? (
                <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-ink-3">{received}</span>
              ) : secondary && (
                <>
                  <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-ink-3">{secondary.name}</span>
                  <span className="shrink-0 text-ink-4">{secondary.ext}</span>
                </>
              )}
            </div>
          </div>
          {/* Actions — open-in-browser + ⋯ menu; hidden in select mode. */}
          <div className={cn('flex items-center gap-0.5 shrink-0', select && 'hidden')}>
            {canOpenOutside && (
              <Tooltip content={t('documentPreview.open')}>
                <CardIconButton ariaLabel={t('documentPreview.open')} onClick={onOpenExternal}>{Ico.externalLink(16)}</CardIconButton>
              </Tooltip>
            )}
            <Tooltip content={t('header.moreActions')}>
              <CardIconButton ref={kebabRef} ariaLabel={t('artifactsView.menu')}
                onClick={(e) => { e.stopPropagation(); openMenu(e); }}>
                {Ico.moreVert(16)}
              </CardIconButton>
            </Tooltip>
          </div>
        </div>

        <div className="flex min-w-0 items-center gap-2">
          <ArtifactStatus
            artifact={artifact}
            phase={phase}
            publishable={publishable}
            authorship={authorship}
            orgMode={orgMode}
            // A live app has no page link to report; its state line says what matters.
            pageBadge={!liveAppCard}
          />
          {isCloudItem(artifact) && <CloudBadge />}
          <OpenCommentsCounter
            count={openComments}
            onOpen={target === 'preview' && onOpenComments ? () => onOpenComments(artifact) : null}
          />
        </div>
        {liveLines?.state && (
          <div className="font-[family-name:var(--font-body)] text-[12px] leading-[1.35] text-ink-3">{liveLines.state}</div>
        )}
      </div>

      {/* Footer — project origin + last-updated, divided from the body. */}
      <div className="card__rail flex items-center gap-2 py-[9px] px-4">
        <ProjectPlaceIcon cloud={isCloudItem(artifact)} />
        {canOpenProject ? (
          <Tooltip content={t('artifactsView.openProject', { project: projectLabel(projectMatch) })}>
            <button
              type="button"
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => { e.stopPropagation(); onOpenProject(projectMatch); }}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); onOpenProject(projectMatch); } }}
              style={{
                all: 'unset', cursor: 'pointer',
                fontFamily: 'var(--font-body)', fontSize: 12, color: 'var(--ink-3)',
                minWidth: 0, flex: '0 1 auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                transition: 'color var(--dur-hover) ease',
              }}
              onMouseOver={(e) => { e.currentTarget.style.color = 'var(--accent)'; e.currentTarget.style.textDecoration = 'underline'; e.currentTarget.style.textUnderlineOffset = '2px'; }}
              onMouseOut={(e) => { e.currentTarget.style.color = 'var(--ink-3)'; e.currentTarget.style.textDecoration = 'none'; }}
            >{projectDisplay}</button>
          </Tooltip>
        ) : (
          <span title={projectDisplay} className="font-[family-name:var(--font-body)] text-[12px] text-ink-3 min-w-0 flex-[0_1_auto] overflow-hidden text-ellipsis whitespace-nowrap">{projectDisplay}</span>
        )}
        <span className="ml-auto shrink-0 font-[family-name:var(--font-body)] text-[12px] text-ink-4">{artifact.updated || '—'}</span>
      </div>
    </Card>
  );
}

// ─── List view ───────────────────────────────────────────────────────────
//
// Rows sit on the collection kit (ListGroup / ListItem): the title is a real
// button stretched over the row, and anything else clickable (the project
// link, the status badges and their Try again, the ↗ and ⋯ controls) is
// lifted above it. The ↗ and ⋯ controls show at rest, like the grid card's.

async function openUrl(url) {
  try { await host.openExternal(url); } catch {}
}

// The file to hand the OS for an artifact: a doc's is its page.
const fileToOpen = (artifact) => docPageTarget(artifact) || artifact;

// How a row or a grid card opens. `liveAppAddress` is where an unpublished
// live app runs (liveAppOpenAddress), '' while it isn't running.
function useArtifactOpen(artifact, onOpenViewer, { liveAppCard = false, liveAppAddress = '' } = {}) {
  // A cloud artifact on the desktop is a cloud card: addressed by id, opened
  // through its link or the viewer pointed at the cloud (ENG-4938).
  const orgMode = useOrgMode() || isCloudItem(artifact);
  const toastManager = useToastManager();
  const published = !!artifact.publishedUrl;
  // In the browser the artifact's address is its HTTP serve URL, not a local
  // OS path the user can't reach — open that "private" URL instead.
  const privateUrl = !orgMode && host.isWeb ? artifactServeUrl(fileToOpen(artifact)) : '';
  /*
   * A click means "show me this artifact" in both deployments: Desktop renders
   * the local bytes, org mode renders the authenticated draft. What org mode
   * cannot render (a fullstack app, an image) falls through to the shared
   * page, then to a download. Desktop hands an image to the default app; with
   * no shell to hand it to, the viewer shows it, as the chat card does. The
   * document types join both previews wherever the shared document gate
   * allows them. A doc opens in the doc editor in both deployments.
   */
  const hasBridge = host.isElectron;
  const canPreviewDoc = canPreviewDocument(artifact, host) || isDocArtifact(artifact);
  const target = artifactOpenTarget({
    orgMode,
    published,
    canPreviewInline: (hasBridge ? isInlinePreviewable(artifact) : canPreviewLocally(artifact)) || canPreviewDoc,
    canPreviewDraft: canPreviewOrgDraft(artifact) || canPreviewDoc,
    canPreviewPublished: isBackendArtifact(artifact),
    hasBridge,
    hasDraft: canDownloadOrgDraft(artifact),
    canDownload: canDownloadArtifact(artifact),
  });

  /*
   * Open the live thing: the viewer, else a download that says why, else the
   * shared page. Desktop tries the shared page before it hands the file to the
   * default app.
   */
  const openBest = () => {
    if (target === 'preview') onOpenViewer?.(artifact);
    else if (target === 'download') downloadWithFeedback(artifact, toastManager, { note: noPreviewDownloadedNote() });
    else if (published) openUrl(artifact.publishedUrl);
    else if (target === 'os') openArtifactFile(fileToOpen(artifact));
  };
  /* ↗ skips the viewer: the shared page, else the serve URL, else the file.
     Org mode has no serve URL and no local file, so there ↗ opens only the
     shared page. A live app opens only where it runs: the serve URL's copy of
     its page has no backend. */
  const openOutside = async () => {
    if (liveAppCard) {
      if (liveAppAddress) await openUrl(liveAppAddress);
      return;
    }
    const url = published ? artifact.publishedUrl : privateUrl;
    if (url) await openUrl(url);
    else if (!orgMode) openArtifactFile(fileToOpen(artifact));
  };
  /* Org mode offers ↗ only once a shared link exists, the same rule as its
     "Open shared link" menu item; an unshared file saves from the menu's
     Download. On web a tab shows only what canShowInBrowserTab allows and
     saves anything else without a word, so ↗ is offered for those alone. A
     live app offers ↗ only while it runs, as its viewer does. */
  const canOpenOutside = liveAppCard
    ? Boolean(liveAppAddress)
    : isArtifactActionAvailable('open', { orgMode, published })
      && (!host.isWeb || canShowInBrowserTab(fileToOpen(artifact)));
  return { orgMode, toastManager, published, target, openBest, openOutside, canOpenOutside };
}

// Name: title primary, filename secondary (ENG-1123 Bug 1). Web apps have no
// secondary line. The extension always stays visible.
function ArtifactTitle({ artifact }) {
  const { base } = splitArtifactName(artifact);
  return <span title={base}>{base}</span>;
}

function ArtifactFileName({ artifact, liveLines = null }) {
  /* A live app's state, and whom a duplicated one came from, in the line a web app leaves empty. */
  const live = liveLines ? [liveLines.state, liveLines.received].filter(Boolean).join(' · ') : '';
  if (live) return <span className="min-w-0 truncate text-ink-3" title={live}>{live}</span>;
  const { secondary } = splitArtifactName(artifact);
  if (!secondary) return null;
  return (
    <span className="flex min-w-0 items-baseline" title={secondary.name + secondary.ext}>
      <span className="min-w-0 truncate text-ink-3">{secondary.name}</span>
      <span className="shrink-0 text-ink-4">{secondary.ext}</span>
    </span>
  );
}

// Project origin. When it resolves to a known project, the label opens it.
function ArtifactProject({ artifact, projects, onOpenProject }) {
  const { t } = useTranslation('artifacts');
  // Not `projectName`: that name is reserved for slugs (projectLabelSurfaces
  // guards it). projectNameOf routes through projectLabel itself.
  const projectDisplay = projectNameOf(artifact, projects);
  const projectMatch = projectOf(artifact, projects);
  const canOpenProject = !!(projectMatch && typeof onOpenProject === 'function');
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <ProjectPlaceIcon cloud={isCloudItem(artifact)} />
      {canOpenProject ? (
        <ItemActions className="min-w-0 shrink">
          <Tooltip content={t('artifactsView.openProject', { project: projectLabel(projectMatch) })}>
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onOpenProject(projectMatch); }}
              className="m-0 min-w-0 cursor-pointer truncate border-0 bg-transparent p-0 font-body text-xs text-ink-3 underline-offset-2 transition-colors hover:text-accent hover:underline"
            >{projectDisplay}</button>
          </Tooltip>
        </ItemActions>
      ) : (
        <span title={projectDisplay} className="min-w-0 truncate text-ink-3">{projectDisplay}</span>
      )}
    </span>
  );
}

// Status badges carry tooltips and a Try again link, so they sit above the
// stretched open button.
function ArtifactStatusSlot({ artifact, phase, inlineChanges = false, pageBadge = true }) {
  const orgMode = useOrgMode();
  const authorship = useArtifactAuthorship(artifact.capabilities);
  return (
    <ItemActions className="min-w-0 shrink">
      <ArtifactStatus
        orgMode={orgMode}
        artifact={artifact}
        phase={phase}
        // Publishable = HTML, Markdown and files shared as a page of their own
        // (isPublishableArtifact, the same predicate the Share action and the
        // backend use); the badge's hover says whether an unshared one can be.
        publishable={isPublishableArtifact(artifact)}
        inlineChanges={inlineChanges}
        pageBadge={pageBadge}
        // The owner's name, "Another member" or "Unknown owner" (ENG-2979,
        // ENG-4455). Null for the viewer's own artifact.
        authorship={authorship}
      />
    </ItemActions>
  );
}

function ArtifactActions({ onOpen, showOpen, menuItems }) {
  const { t } = useTranslation('artifacts');
  return (
    <>
      {showOpen && (
        <Tooltip content={t('documentPreview.open')}>
          {/* Same ghost icon Button as the menu trigger beside it. */}
          <Button
            icon
            size="sm"
            variant="subtle"
            aria-label={t('documentPreview.open')}
            onClick={(e) => { e.stopPropagation(); onOpen(); }}
          >
            {Ico.externalLink(14)}
          </Button>
        </Tooltip>
      )}
      <OverflowMenu
        items={menuItems}
        label={t('artifactsView.menu')}
        title={t('header.moreActions')}
        icon={Ico.moreVert(16)}
        size="sm"
        zIndex={60}
      />
    </>
  );
}

// The list view's menu. Built separately from the grid's (in the view) — the
// two have always offered different items; the org-mode gate covers both.
function rowMenuItems({ artifact, orgMode, liveApps = false, onOpen, onOpenShared, onPreview, onReveal, onDownload, onCopyUrl, onPublish, onUnpublish, onUpdate, onShareLiveApp, onLaunchLiveApp, onDelete, busy = false, isMacPlatform = false }) {
  const isHtml = isHtmlArtifact(artifact);
  const published = !!artifact.publishedUrl;
  return [
    (orgMode || onOpen) && {
      id: 'open',
      /*
       * "Open viewer" would be a lie in org mode: the row itself previews the
       * authenticated draft there, and this item is the page a collaborator
       * opens. The filter below drops it when nothing is shared yet. Outside
       * org mode the row leaves out onOpen when its click downloads, since the
       * Download item below already does that.
       */
      label: orgMode ? tr('artifactsView.openSharedLink') : (isHtml ? tr('artifactsView.openViewer') : tr('documentPreview.open')),
      icon: Ico.externalLink(14),
      onClick: orgMode ? onOpenShared : onOpen,
    },
    // Org only: on Desktop the item above already opens the viewer.
    orgMode && (canPreviewOrgDraft(artifact) || canPreviewDocument(artifact, host)) && {
      id: 'preview',
      label: tr('modeTabs.preview'),
      icon: (Ico.eye?.(13) || Ico.sparkle(14)),
      onClick: onPreview,
    },
    onReveal && {
      id: 'reveal',
      label: isMacPlatform ? tr('header.showInFinder') : tr('artifactsView.showInExplorer'),
      icon: Ico.folder(14),
      onClick: onReveal,
    },
    /* Presence of EITHER url, checked without building it; a fullstack app's
       primary is only its shell, so it gets none. */
    onDownload && canDownloadArtifact(artifact) && {
      id: 'download',
      label: tr('documentPreview.download'),
      icon: Ico.download(14),
      onClick: onDownload,
    },
    published && {
      id: 'copy-url',
      label: tr('publish.copyUrl'),
      icon: Ico.copy(14),
      onClick: onCopyUrl,
    },
    published && artifact.modified && {
      id: 'update',
      label: tr('publish.update'),
      icon: Ico.refresh(14),
      onClick: onUpdate,
    },
    // A live app shares through "Share with…": cowork-server refuses it as a page.
    !published && isPublishableArtifact(artifact) && !isLiveAppCard(artifact, liveApps) && {
      id: 'publish',
      label: tr('publish.share'),
      icon: Ico.upload(14),
      onClick: onPublish,
    },
    published && {
      id: 'unpublish',
      label: tr('publish.stopSharing'),
      icon: Ico.upload(14),
      onClick: onUnpublish,
    },
    onShareLiveApp && canShareLiveApp(artifact, liveApps) && {
      id: 'share-live-app',
      label: shareLiveAppLabel(),
      icon: Ico.userPlus(14),
      onClick: onShareLiveApp,
    },
    // Only for an app that isn't running (canLaunchLiveApp), so the caller passes it or not.
    onLaunchLiveApp && {
      id: 'launch-live-app',
      label: launchLiveAppLabel(),
      icon: Ico.play(14),
      onClick: onLaunchLiveApp,
    },
    onDelete && { divider: true },
    onDelete && {
      id: 'delete',
      // See the grid menu's delete for why this is disabled while busy.
      label: busy ? tr('status.deleting') : tr('artifactsView.deleteItem'),
      icon: Ico.trash(14),
      danger: true,
      disabled: busy,
      onClick: onDelete,
    },
  ]
    .filter(Boolean)
    .filter(allowedFor(artifact))
    // Mode gate on top of each item's own condition — see lib/artifactActions.
    // A cloud card's items were decided by cloudMenuAllows.
    .filter((it) => it.divider || isCloudItem(artifact) || isArtifactActionAvailable(it.id, {
      orgMode,
      hasBridge: host.isElectron,
      published,
      hasDraft: canDownloadOrgDraft(artifact),
      canDownload: canDownloadArtifact(artifact),
    }));
}

function ArtifactRow({ artifact, projects, onOpenViewer, onOpenComments, openComments = null, onPublish: doPublish, onUnpublish: doUnpublish, onUpdate: doUpdate, onShareLiveApp: doShareLiveApp, onLaunchLiveApp: doLaunchLiveApp, onDelete: doDelete, onOpenProject, phase, isMacPlatform, liveLines = null, liveAppCard = false, liveAppAddress = '', select }) {
  const { orgMode, toastManager, published, target, openBest, openOutside, canOpenOutside } = useArtifactOpen(artifact, onOpenViewer, { liveAppCard, liveAppAddress });
  const liveApps = useLiveApps();
  const menuItems = rowMenuItems({
    artifact,
    orgMode,
    liveApps,
    onOpen: target === 'download' ? undefined : openBest,
    onOpenShared: () => openUrl(artifact.publishedUrl),
    onPreview: () => onOpenViewer?.(artifact),
    onReveal: host.isWeb ? undefined : () => { try { revealArtifact(artifact.path); } catch { } },
    onDownload: () => downloadWithFeedback(artifact, toastManager),
    onCopyUrl: async () => {
      const copied = published ? await copyText(artifact.publishedUrl) : false;
      if (copied) reportLinkCopied(artifact, { entry: 'list' });
      return copied;
    },
    onPublish: () => doPublish?.(artifact),
    onUnpublish: () => doUnpublish?.(artifact),
    onUpdate: () => doUpdate?.(artifact),
    onShareLiveApp: doShareLiveApp ? () => doShareLiveApp(artifact) : undefined,
    onLaunchLiveApp: doLaunchLiveApp ? () => doLaunchLiveApp(artifact) : undefined,
    onDelete: doDelete && artifact?.capabilities?.canEdit !== false
      ? () => doDelete(artifact)
      : undefined,
    // Derived from `phase` rather than threading a second prop: the row
    // already receives it, and 'deleting' is exactly the window to disable.
    busy: phase === 'deleting',
    isMacPlatform,
  });
  return (
    <ListItem
      leading={<ArtifactIcon artifact={artifact} size={16} />}
      title={<ArtifactTitle artifact={artifact} />}
      description={<ArtifactFileName artifact={artifact} liveLines={liveLines} />}
      // In select mode a click ticks the row, and the selection bar holds
      // the actions.
      onActivate={select ? select.onChange : openBest}
      select={select}
      selected={!!select?.checked}
      actions={select ? undefined : <ArtifactActions onOpen={openOutside} showOpen={canOpenOutside} menuItems={menuItems} />}
      meta={(
        <>
          <ArtifactStatusSlot
            artifact={artifact}
            phase={phase}
            inlineChanges
            pageBadge={!liveAppCard}
          />
          {isCloudItem(artifact) && <CloudBadge />}
          {openComments > 0 && target === 'preview' && onOpenComments && (
            <ItemActions>
              <OpenCommentsCounter count={openComments} onOpen={() => onOpenComments(artifact)} />
            </ItemActions>
          )}
          <ArtifactProject artifact={artifact} projects={projects} onOpenProject={onOpenProject} />
          <span className="shrink-0 whitespace-nowrap">{artifact.updated || '—'}</span>
        </>
      )}
    />
  );
}

// ─── Composed view ───────────────────────────────────────────────────────

export default function ArtifactsView({
  artifacts: cards = EMPTY_ARTIFACTS,
  // Shown under the empty state, for someone with no artifacts yet: the Use
  // Case Gallery's examples to start from (ENG-4923). A node, so this page
  // does not need to know the gallery.
  starters = null,
  // App owns the list (it also feeds the sidebar count), so publish-state
  // changes go up rather than into a local copy that the next prop would reset.
  // Deletes reach App on their own through artifactsStore.onArtifactDeleted.
  onArtifactChanged,
  // Reads the list again; a copy of a shared live app is new to it.
  onRefreshArtifacts,
  projects = [],
  onOpenProject,
  onAddressWithAgent,
  resolveRepairConversation,
  // "Edit with agent" in a doc opened here: `{ artifact, message, docRequest }`.
  onEditDocWithAgent,
  onOpenConversation,
  // (conversationId, artifact): a cloud artifact's conversation, read-only (ENG-4938).
  onOpenCloudConversation,
  agentLabel = 'the agent',
  // True until the app's first artifacts fetch settles; shows skeletons.
  loading = false,
}) {
  // For the grid's shared menu below. The list view's menu (rowMenuItems) reads
  // this for itself; the grid's is built here, so the gate has to be applied at
  // both sites or one view silently keeps the desktop-only actions.
  const orgMode = useOrgMode();
  // In MindsHub mode a restricted card doesn't say who it reaches; read it,
  // so its badge, hover and Access filter say (useArtifactAudiences).
  // A widget (ENG-4684) is input collected in the chat, not a deliverable:
  // cowork-server leaves it out of the list, and so does the page.
  // Desktop with a MindsHub cloud (ENG-4938): the cloud's artifacts join the
  // local drafts here, each with a Cloud label. Kept out of App's list, which
  // also feeds counts and lookups by local path.
  const cloud = useCloud();
  const cloudArtifacts = useCloudArtifacts(cloud.state, { enabled: host.isElectron && !orgMode });
  const deliverables = useMemo(
    () => [...cards, ...cloudArtifacts.cards].filter((a) => !isWidgetArtifact(a)),
    [cards, cloudArtifacts.cards],
  );
  const { list } = useArtifactAudiencesState(deliverables, { enabled: orgMode });
  // Sections, where the org shares (as on the Skills page); one list elsewhere.
  // The teams tell an artifact shared with the org's default team, which
  // reaches everyone there.
  const sharingState = useSharingCapabilities();
  const sharingCapabilities = sharingState.capabilities;
  const sectionsOn = isOrgSharingOn(sharingCapabilities);
  const orgName = useSharingOrgName(sectionsOn);
  const teamsState = useMindsHubTeams(sectionsOn);
  const teams = teamsState?.teams || NO_TEAMS;
  const audienceChoiceOf = (a) => artifactAudienceChoice(a, { orgMode, teams });
  const liveApps = useLiveApps();
  // App hands down a new list after each turn, so the states re-read with it.
  const liveAppStates = useLiveAppStates(liveApps, list);
  const linesOf = (a) => liveAppLines(a, { liveApps, states: liveAppStates });
  const liveAddressOf = (a) => liveAppOpenAddress(a, { liveApps, states: liveAppStates });
  // Launch asks the agent in a chat of the app's project, behind the usual card.
  const launchLiveApp = onAddressWithAgent
    ? (a) => onAddressWithAgent({ artifact: a, prompt: launchLiveAppPrompt(a) })
    : null;
  const launchOf = (a) => (launchLiveApp && canLaunchLiveApp(a, { liveApps, states: liveAppStates })
    ? launchLiveApp
    : undefined);
  // Where a copy made from "Shared with you" goes; boot creates it (hooks/useBootDecisions.js).
  const generalProjectId = findDefaultProject(projects)?.id || null;
  // The live app whose "Share with…" dialog is open.
  const [shareTarget, setShareTarget] = useState(null);
  // By path, so the viewer always shows the current card and closes once the
  // card leaves the list (e.g. after a delete).
  const [viewerPath, setViewerPath] = useState(null);
  const viewer = viewerPath ? list.find((a) => a.path === viewerPath) || null : null;
  const viewerInCloud = isCloudItem(viewer);
  // The app's own "Open chat" answers for local chats; a cloud card's chat is
  // checked and opened in the cloud.
  const originChat = useContext(OriginChatContext);
  const cloudOriginChat = useMemo(() => ({
    check: async (id) => ((await cloudApi.fetchSession(id)) ? 'ok' : 'unavailable'),
    open: (id) => onOpenCloudConversation?.(id, viewer),
  }), [onOpenCloudConversation, viewer]);
  // A new object each time a comments counter opens the viewer: it opens on
  // its Comments panel then (ArtifactViewer's commentsRequest), and as it
  // remembers otherwise.
  const [commentsRequest, setCommentsRequest] = useState(null);
  // The same for Share: the page's Share opens the viewer's own Share menu
  // (ENG-4687), as the chat card does, rather than a dialog of its own.
  const [shareRequest, setShareRequest] = useState(null);
  const openViewer = (artifact, { comments = false, share = false } = {}) => {
    setCommentsRequest(comments ? {} : null);
    setShareRequest(share ? {} : null);
    setViewerPath(artifact?.path || null);
  };
  const openComments = (artifact) => openViewer(artifact, { comments: true });
  // Read again after the viewer closes: its comments may have been resolved
  // or added while it was open.
  const [commentsRefresh, setCommentsRefresh] = useState(0);
  const closeViewer = () => {
    if (viewer) forgetOpenCommentCount(viewer);
    setViewerPath(null);
    setCommentsRequest(null);
    setShareRequest(null);
    setCommentsRefresh((n) => n + 1);
  };
  // Phones always get the grid (list rows are 5 columns); see ViewToggle.
  const { view, setView, effectiveView } = useCollectionView('anton:artifacts-view');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('published');
  // Per-artifact-path "in flight" set so multiple cards can publish
  // independently without freezing the whole grid.
  const [busyPaths, setBusyPaths] = useState(() => new Set());
  // Page-level state for the shared HoverMenu — mounting the menu at
  // the parent (and not inside a card) is required because cards
  // apply `transform` on hover, which would re-anchor a position:fixed
  // descendant to the card itself instead of the viewport.
  const [menuFor, setMenuFor] = useState(null); // { artifact, rect }
  const { t } = useTranslation('artifacts');
  const { t: tp } = useTranslation('projects');
  const sortOptions = SORT_IDS.map((id) => ({ id, label: t(`artifactsView.sort.${id}`) }));
  const isMacPlatform = host.isMac() || /Mac|iPhone|iPod|iPad/.test(typeof navigator !== 'undefined' ? navigator.userAgent : '');
  // Toast surfaces publish/unpublish results — primarily so failures
  // don't disappear into the console.
  const toastManager = useToastManager();
  // A warning names a shared link Cowork left live, so it stays until the
  // person dismisses it.
  const showToast = ({ kind, message }) => toastManager.add(
    kind === 'warning'
      ? { title: message, type: 'warning', timeout: 0 }
      : { title: message, type: kind === 'ok' ? 'success' : 'danger' },
  );
  const searchRef = useRef(null);


  // ⌘K focuses the search input.
  useCollectionShortcut(searchRef);


  // A cloud card's change is the cloud's: read its list again rather than
  // put it into App's local one.
  // A local one that just moved there stays open in the viewer, as its cloud card.
  const updateOne = (updated) => {
    if (!isCloudItem(updated)) return onArtifactChanged?.(updated);
    if (viewerPath) setViewerPath(updated.path);
    return cloudArtifacts.refresh();
  };

  const setBusy = (path, isBusy) => {
    setBusyPaths((prev) => {
      const next = new Set(prev);
      if (isBusy) next.add(path);
      else next.delete(path);
      return next;
    });
  };

  // Per-path transient status the status pills read: 'updating' |
  // 'unpublishing' | 'deleting', cleared (idle) when the action settles. Pure
  // map → the pill is whatever's here, so the status can't get stuck. Sharing
  // happens in the viewer's Share menu, which shows its own progress.
  const [statusByPath, setStatusByPath] = useState({});
  const setPhase = (path, phase) => setStatusByPath((prev) => {
    if (!phase) {
      if (!(path in prev)) return prev;
      const { [path]: _drop, ...rest } = prev;
      return rest;
    }
    return { ...prev, [path]: phase };
  });

  // Share opens the viewer on its Share menu (ENG-4687): the one place an
  // artifact is shared from, with the same panel the chat card and the
  // viewer's own button open. It publishes, reports and updates the card
  // (the viewer's onChange) itself.
  const handlePublish = (artifact) => {
    if (!artifact?.path) return;
    if (!isPublishableArtifact(artifact)) {
      showToast({ kind: 'error', message: t('artifactsView.onlyHtmlMd') });
      return;
    }
    openViewer(artifact, { share: true });
  };

  const handleUnpublish = async (artifact) => {
    if (!artifact?.path || busyPaths.has(artifact.path)) return;
    setBusy(artifact.path, true);
    setPhase(artifact.path, 'unpublishing');
    if (isCloudItem(artifact)) {
      // In the cloud, through the cloud's own access route; never the local server.
      try {
        await stopSharingCloudArtifact(artifact);
        reportWithdrawal(artifact, { entry: 'list', before: shareSnapshot(artifact), leftLive: false });
        await cloudArtifacts.refresh();
        showToast({ kind: 'ok', message: t('artifactsView.stoppedInCloud') });
      } catch (e) {
        showToast({ kind: 'error', message: t('publish.errors.stopFailed', { message: String(e?.message || e) }) });
      } finally {
        setBusy(artifact.path, false);
        setPhase(artifact.path, null);
      }
      return;
    }
    try {
      const leftLive = stopSharingNotice(await unpublishArtifact(publishTargetPath(artifact)));
      reportWithdrawal(artifact, { entry: 'list', before: shareSnapshot(artifact), leftLive: !!leftLive });
      updateOne({ ...artifact, publishedUrl: '', reportId: '' });
      // Without the platform UI the deployment decides where shares live,
      // so the toast names no service.
      showToast(leftLive
        ? { kind: 'warning', message: leftLive }
        : { kind: 'ok', message: PLATFORM_UI ? t('artifactsView.stoppedOnMindsHub') : t('artifactsView.stopped') });
    } catch (e) {
      showToast({ kind: 'error', message: t('publish.errors.stopFailed', { message: String(e?.message || e) }) });
    } finally {
      setBusy(artifact.path, false);
      setPhase(artifact.path, null);
    }
  };

  const handleUpdate = async (artifact) => {
    if (!artifact?.path || busyPaths.has(artifact.path)) return;
    setBusy(artifact.path, true);
    setPhase(artifact.path, 'updating');
    try {
      const r = await updateArtifact(publishTargetPath(artifact));
      // Server refreshed last_md5 + published_mtime, so the artifact is no
      // longer "modified". Reflect it locally without a refetch.
      updateOne({ ...artifact, modified: false, publishedUrl: r?.url || artifact.publishedUrl });
      const replaced = republishNotice(r);
      showToast(replaced ? { kind: 'warning', message: replaced } : { kind: 'ok', message: t('artifactsView.updated') });
      const unapproved = unapprovedDatasourcesNotice(r);
      if (unapproved) showToast({ kind: 'warning', message: unapproved });
    } catch (e) {
      const message = publishRefusalMessage(e) ?? t('publish.errors.updateFailed', { message: String(e?.message || e) });
      showToast({ kind: 'error', message });
    } finally {
      setBusy(artifact.path, false);
      setPhase(artifact.path, null);
    }
  };

  const handleTrash = async (artifact) => {
    if (artifact?.capabilities?.canEdit === false) {
      showToast({ kind: 'error', message: t('artifactsView.ownerOnlyDelete') });
      return;
    }
    const outcome = await trashOne(artifact);
    if (!outcome) return;
    if (outcome.error) {
      showToast({ kind: 'error', message: t('artifactsView.deleteFailed', { message: String(outcome.error?.message || outcome.error) }) });
    } else {
      showToast(outcome.leftLive ? { kind: 'warning', message: outcome.leftLive } : { kind: 'ok', message: t('artifactsView.deleted') });
    }
  };

  // Deletes one artifact and says how it went, without a toast of its own, so
  // a bulk delete can sum several up in one: `{ leftLive }` when deleted
  // (naming a shared link left live, if any), `{ error }` when not, null when
  // there was nothing to do.
  const trashOne = async (artifact) => {
    if (artifact?.capabilities?.canEdit === false) return null;
    if (!artifact?.path || busyPaths.has(artifact.path)) return null;
    setBusy(artifact.path, true);
    // Delete is the slowest action on the card — it unpublishes remotely before
    // it removes anything, and in org mode it also mints a turn key first — so
    // without a phase the card sat there looking untouched for seconds and the
    // only feedback was the row vanishing at the end.
    setPhase(artifact.path, 'deleting');
    if (isCloudItem(artifact)) {
      // The cloud's own delete takes its page down too; never the local server.
      try {
        await deleteCloudArtifact(artifact);
        reportWithdrawal(artifact, { entry: 'list_delete', before: shareSnapshot(artifact) });
        await cloudArtifacts.refresh();
        return { leftLive: '' };
      } catch (e) {
        setPhase(artifact.path, null);
        return { error: e };
      } finally {
        setBusy(artifact.path, false);
      }
    }
    try {
      // Unpublish first so deletion never leaves an orphaned public copy.
      // If this fails we abort and keep the artifact (the server enforces
      // the same rule as a backstop). Skipped in org mode — see
      // needsClientUnpublishBeforeDelete: there this call 501s and the server's
      // own delete does the unpublish with the right credential.
      let leftLive = '';
      const clientUnpublishes = needsClientUnpublishBeforeDelete({ orgMode, published: artifact.publishedUrl });
      if (clientUnpublishes) {
        leftLive = stopSharingNotice(await unpublishArtifact(artifact.path));
        reportWithdrawal(artifact, { entry: 'list_delete', before: shareSnapshot(artifact), leftLive: !!leftLive });
      }
      await deleteArtifactAndSync(artifact);
      // On Web the delete itself takes the page down, or fails.
      if (!clientUnpublishes && artifact.publishedUrl) {
        reportWithdrawal(artifact, { entry: 'list_delete', before: shareSnapshot(artifact) });
      }
      return { leftLive };
    } catch (e) {
      // Only on failure: on success the row is already gone, and clearing the
      // phase of a removed path would just leave a dead entry in statusByPath.
      setPhase(artifact.path, null);
      return { error: e };
    } finally {
      setBusy(artifact.path, false);
    }
  };

  // Bulk delete (ENG-4937): one confirm for the selection, then each artifact
  // goes the way a single delete does, and one toast sums it up. A shared
  // link a delete left live still gets its own warning.
  const [pendingBulkDelete, setPendingBulkDelete] = useState([]);
  // Someone else's artifact the caller is removing from their own project
  // (ENG-4943): `{ artifact, project }`.
  const [removeTarget, setRemoveTarget] = useState(null);
  const deleteSelected = async (paths) => {
    const chosen = paths.map((path) => (list || []).find((a) => a.path === path)).filter(Boolean);
    const outcomes = await Promise.all(chosen.map((a) => trashOne(a)));
    const done = outcomes.filter((o) => o && !o.error);
    const failed = outcomes.filter((o) => o?.error);
    for (const o of done) if (o.leftLive) showToast({ kind: 'warning', message: o.leftLive });
    if (failed.length) {
      showToast({ kind: 'error', message: t('artifactsView.bulkDeleteFailed', { failed: failed.length, total: chosen.length, message: String(failed[0].error?.message || failed[0].error) }) });
    } else if (done.length) {
      showToast({ kind: 'ok', message: t('artifactsView.bulkDeleted', { count: done.length }) });
    }
  };

  // Filter + sort.
  // Type, Status and Owner filters (ENG-4560): a facet only where it would
  // narrow anything, with one way to clear them all.
  const [typeFilter, setTypeFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const statuses = useMemo(
    () => ['shared', 'not_shared'].filter((s) => (list || []).some((a) => statusOf(a) === s)),
    [list],
  );
  // Access (ENG-4647): who can open it, as its badge says.
  const [accessFilter, setAccessFilter] = useState('all');
  const accessChoices = useMemo(
    () => ARTIFACT_AUDIENCE_ORDER.filter((choice) => (list || []).some((a) => audienceChoiceOf(a) === choice)),
    // audienceChoiceOf reads orgMode and teams.
    [list, orgMode, teams],
  );
  const [ownerFilter, setOwnerFilter] = useState('all');
  const kinds = useMemo(() => [...new Set((list || []).map(kindOf))].sort(), [list]);
  const ownerKeys = useMemo(() => [...new Set((list || []).map(ownerKeyOf))], [list]);
  const colleagueIds = useMemo(
    () => ownerKeys.filter((key) => key !== OWNER_ME && key !== OWNER_UNKNOWN),
    [ownerKeys],
  );
  const { people: owners } = useKnownPeople(colleagueIds);
  const ownerName = (id) => ownerDisplayName(owners.find((p) => p.id === id), t('artifactsView.filter.anotherMember'));
  // A filter on a value the list no longer has would hide everything.
  useEffect(() => { if (typeFilter !== 'all' && !kinds.includes(typeFilter)) setTypeFilter('all'); }, [kinds, typeFilter]);
  useEffect(() => { if (ownerFilter !== 'all' && !ownerKeys.includes(ownerFilter)) setOwnerFilter('all'); }, [ownerKeys, ownerFilter]);
  useEffect(() => { if (statusFilter !== 'all' && !statuses.includes(statusFilter)) setStatusFilter('all'); }, [statuses, statusFilter]);
  useEffect(() => { if (accessFilter !== 'all' && !accessChoices.includes(accessFilter)) setAccessFilter('all'); }, [accessChoices, accessFilter]);
  const STATUS_LABELS = {
    shared: t('publish.shared'),
    not_shared: t('status.notShared'),
  };
  const filters = [
    kinds.length > 1 && {
      id: 'type',
      label: t('artifactsView.filter.type'),
      value: typeFilter,
      allValue: 'all',
      onChange: setTypeFilter,
      options: [
        { value: 'all', label: t('artifactsView.filter.allTypes') },
        ...kinds.map((kind) => ({ value: kind, label: kind.toUpperCase() })),
      ],
    },
    statuses.length > 1 && {
      id: 'status',
      label: t('artifactsView.filter.status'),
      value: statusFilter,
      allValue: 'all',
      onChange: setStatusFilter,
      options: [
        { value: 'all', label: t('artifactsView.filter.allStatuses') },
        ...statuses.map((s) => ({ value: s, label: STATUS_LABELS[s] })),
      ],
    },
    accessChoices.length > 1 && {
      id: 'access',
      label: t('artifactsView.filter.access'),
      value: accessFilter,
      allValue: 'all',
      onChange: setAccessFilter,
      options: [
        { value: 'all', label: t('artifactsView.filter.allAccess') },
        ...accessChoices.map((choice) => ({ value: choice, label: audienceChoiceLabel(choice, orgName) })),
      ],
    },
    ownerKeys.length > 1 && {
      id: 'owner',
      label: t('artifactsView.filter.owner'),
      value: ownerFilter,
      allValue: 'all',
      onChange: setOwnerFilter,
      options: [
        { value: 'all', label: t('artifactsView.filter.allOwners') },
        ...(ownerKeys.includes(OWNER_ME) ? [{ value: OWNER_ME, label: t('artifactsView.filter.me') }] : []),
        ...colleagueIds
          .map((id) => ({ value: id, label: ownerName(id) }))
          .sort((a, b) => a.label.localeCompare(b.label)),
        ...(ownerKeys.includes(OWNER_UNKNOWN) ? [{ value: OWNER_UNKNOWN, label: t('artifactsView.filter.unknownOwner') }] : []),
      ],
    },
  ].filter(Boolean);
  const clearFilters = () => { setTypeFilter('all'); setStatusFilter('all'); setAccessFilter('all'); setOwnerFilter('all'); };

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    let out = (list || []).slice();
    if (typeFilter !== 'all') out = out.filter((a) => kindOf(a) === typeFilter);
    if (statusFilter !== 'all') out = out.filter((a) => statusOf(a) === statusFilter);
    if (accessFilter !== 'all') out = out.filter((a) => audienceChoiceOf(a) === accessFilter);
    if (ownerFilter !== 'all') out = out.filter((a) => ownerKeyOf(a) === ownerFilter);
    if (q) out = out.filter((a) =>
      (a.title || '').toLowerCase().includes(q)
      || (a.path || '').toLowerCase().includes(q)
      || (a.kind || '').toLowerCase().includes(q),
    );

    out.sort((a, b) => {
      switch (sort) {
        case 'recent': return timestampOf(b) - timestampOf(a);
        case 'oldest': return timestampOf(a) - timestampOf(b);
        case 'title': return titleCompare(a, b);
        case 'type': return kindOf(a).localeCompare(kindOf(b));
        case 'published':
        default: {
          const pa = a.publishedUrl ? 0 : 1;
          const pb = b.publishedUrl ? 0 : 1;
          if (pa !== pb) return pa - pb;
          // Within each group, recency.
          return timestampOf(b) - timestampOf(a);
        }
      }
    });
    return out;
    // audienceChoiceOf reads orgMode and teams.
  }, [list, search, sort, typeFilter, statusFilter, accessFilter, ownerFilter, orgMode, teams]);

  // Select mode (ENG-4937): only artifacts the person can delete take part,
  // since delete is the one bulk action here. Moving an artifact to another
  // project needs a server endpoint first (it moves with its task today).
  const selectableIds = useMemo(
    () => visible.filter((a) => a.path && a.capabilities?.canEdit !== false).map((a) => a.path),
    [visible],
  );
  const selection = useSelection(selectableIds);
  const selectProps = (a) => {
    if (!selection.active || !a.path || a.capabilities?.canEdit === false) return undefined;
    return {
      checked: selection.isSelected(a.path),
      onChange: () => selection.toggle(a.path),
      label: t('artifactsView.selectItem', { title: displayTitle(a) || a.path }),
    };
  };
  const bulkActions = [{
    id: 'delete',
    icon: Ico.trash(14),
    label: t('common.delete'),
    tone: 'danger',
    onClick: (paths) => setPendingBulkDelete(paths),
  }];

  // Open comments on the caller's own artifacts the page shows, read after it
  // paints (useOpenCommentCounts).
  const openCommentsOf = useOpenCommentCounts(visible, { refresh: commentsRefresh });

  const total = (list || []).length;
  const { artifactsNote } = surfaceCopy(host.isWeb);

  // The page shows once, in its final sections (ENG-4585): the skeleton stays
  // until, in MindsHub mode, sharing is known (off draws one list, on draws
  // sections). Sections follow only whose an artifact is (ENG-4647), which
  // every card says, so nothing else is waited on: who an artifact reaches
  // (its audience, the org's default team) only fills in its badge, in place.
  // Once shown it never goes back to the skeleton, so a list that changes
  // after a turn just updates in place.
  const groupingSettled = !orgMode || sharingState.status !== LOAD_STATUS.LOADING;
  const [shownOnce, setShownOnce] = useState(false);
  const bodyReady = !loading && (shownOnce || groupingSettled);
  useEffect(() => {
    if (bodyReady && !shownOnce) setShownOnce(true);
  }, [bodyReady, shownOnce]);
  useEffect(() => {
    if (loading || shownOnce) return undefined;
    const timer = setTimeout(() => setShownOnce(true), GROUPING_WAIT_MS);
    return () => clearTimeout(timer);
  }, [loading, shownOnce]);
  const sections = useMemo(
    () => (sectionsOn ? groupArtifactsBySection(visible) : null),
    [sectionsOn, visible],
  );

  const renderCard = (a) => (
    <ArtifactBubble
      key={a.id || a.path}
      artifact={a}
      projects={projects}
      onOpenViewer={openViewer}
      onOpenComments={openComments}
      openComments={openCommentsOf(a)}
      onMenuOpen={(art, rect) => setMenuFor((prev) =>
        prev?.artifact?.path === art.path ? null : { artifact: art, rect },
      )}
      isMenuOpen={menuFor?.artifact?.path === a.path}
      phase={statusByPath[a.path]}
      onOpenProject={onOpenProject}
      liveLines={linesOf(a)}
      liveAppCard={isLiveAppCard(a, liveApps)}
      liveAppAddress={liveAddressOf(a)}
      select={selectProps(a)}
    />
  );
  const renderRow = (a) => (
    <ArtifactRow
      key={a.id || a.path}
      artifact={a}
      projects={projects}
      onOpenViewer={openViewer}
      onOpenComments={openComments}
      openComments={openCommentsOf(a)}
      onPublish={handlePublish}
      onUnpublish={handleUnpublish}
      onUpdate={handleUpdate}
      onShareLiveApp={setShareTarget}
      onLaunchLiveApp={launchOf(a)}
      onDelete={handleTrash}
      onOpenProject={onOpenProject}
      phase={statusByPath[a.path]}
      isMacPlatform={isMacPlatform}
      liveLines={linesOf(a)}
      liveAppCard={isLiveAppCard(a, liveApps)}
      liveAppAddress={liveAddressOf(a)}
      select={selectProps(a)}
    />
  );

  return (
    // Background intentionally omitted so the gravity-field canvas
    // painted behind the React root shows through.
    <div
      className="scroll-clean flex-1 overflow-y-auto flex flex-col [container-type:inline-size]"
    >
      <PageHeader
        title={t('artifactsView.title')}
        subtitle={t('artifactsView.subtitle', { agent: agentLabel })}
        // 20px below the subtitle text so the page reads with a
        // little air before the search-row begins. The 20px spacer
        // below the header still adds the standard between-section
        // rhythm — together they make Live Artifacts breathe a touch
        // more than other collection pages, where the action button
        // already anchors the lower edge of the header.
      />

      {/* Subtitle → search-row gap. Set to 20px per the design;
          ProjectsView uses 18px because its header has an anchor
          button on the right ("+ New project"), which reads as
          slightly taller — Artifacts compensates with a few extra.
          shrink-0: this is a flex child of the scroll column, so without it
          the spacer collapses whenever the body overflows (and by a different
          amount in grid vs list, since their heights differ). */}
      <div className="h-5 shrink-0" />

      {liveApps && generalProjectId && (
        <SharedLiveAppsSection
          projectId={generalProjectId}
          // The copy sorts with the viewer's own artifacts, often below the
          // fold, so the toast is what says it worked.
          onDuplicated={() => {
            showToast({ kind: 'ok', message: t('artifactsView.duplicated') });
            onRefreshArtifacts?.();
          }}
          className="mx-8 mb-6"
        />
      )}

      {host.isElectron && !orgMode && (
        <>
          <CloudSectionNotice state={cloud.state} className="mx-8 mb-4" onRetry={cloudArtifacts.refresh} />
          <MoveToCloudBanner artifacts={cards} cloudState={cloud.state} className="mx-8 mb-4" />
        </>
      )}

      {(loading || total > 0) && (
        <FilterRow
          search={
            <SearchInput
              value={search}
              onChange={setSearch}
              inputRef={searchRef}
              placeholder={t('artifactsView.search')}
            />
          }
          filter={filters.length > 0 ? <FilterMenu filters={filters} /> : undefined}
          chips={filters.length > 0 ? <FilterChips filters={filters} onClear={clearFilters} /> : undefined}
          right={selectableIds.length > 0 || selection.active ? <SelectToggle selection={selection} /> : undefined}
          sort={<SortPill value={sort} onChange={setSort} options={sortOptions} />}
          view={<ViewToggle value={view} onValueChange={setView} />}
        />
      )}

      {selection.active && bodyReady && (
        <SelectionBar selection={selection} actions={bulkActions} className="mx-8 mb-3" />
      )}

      {/* Every card's owner named in one lookup (ENG-4455), and the org's
          name for "Everyone at ‹org›" badges once for the list. */}
      <ArtifactStatusOrgName.Provider value={orgName}>
      <ArtifactStatusTeams.Provider value={teams}>
      <ArtifactOwnerNamesProvider capabilitiesList={visible.map((a) => a.capabilities)}>
      <CollectionState
        loading={!bodyReady}
        total={total}
        shown={visible.length}
        query={search}
        // Search and the Type and Owner filters all narrow the list, so the
        // copy and the action cover them all.
        onClear={() => { setSearch(''); clearFilters(); }}
        noMatchTitle={filters.length > 0 ? t('artifactsView.filter.noMatch') : undefined}
        clearLabel={filters.length > 0 ? t('artifactsView.filter.clear') : undefined}
        // Each skeleton takes its loaded layout's own wrapper classes.
        skeleton={effectiveView === 'grid' ? 'cards' : 'group'}
        skeletonClassName={effectiveView === 'grid' ? 'px-8 pb-[60px]' : LIST_CLASS}
        skeletonGridClassName="artifacts-grid"
        empty={{
          icon: Ico.fileStack(20),
          title: t('artifactsView.emptyTitle'),
          // Second line (ENG-2169): the two apps keep separate artifacts, so
          // someone looking for work made in the other one is told where it is.
          description: (
            <>
              {t('artifactsView.emptyBody', { agent: agentLabel })}
              {artifactsNote && <span className="block mt-2 text-ink-4">{artifactsNote}</span>}
            </>
          ),
          className: 'mx-8 mb-6',
          // Shorter than other pages' empty state: the gallery's examples
          // sit under it (ENG-4923).
          style: starters ? { minHeight: 0, padding: '36px 24px' } : undefined,
        }}
      >
        {effectiveView === 'grid' ? (
          sections ? (
            <div className="px-8 pb-[60px] flex flex-col gap-6">
              {sections.map((section) => (
                <section key={section.id} aria-label={section.title} className="flex flex-col gap-3">
                  <div className="flex items-center gap-2 font-body text-[13px] font-semibold text-ink">
                    <SharingSectionTitle section={section} />
                    <span className="font-normal text-ink-4" data-testid="section-count">{section.artifacts.length}</span>
                  </div>
                  <div className="artifacts-grid">
                    {section.artifacts.map((a) => renderCard(a))}
                  </div>
                </section>
              ))}
            </div>
          ) : (
            <div className="artifacts-grid px-8 pb-[60px]">
              {/* Grid layout (display + responsive columns + gap) lives in CSS
                  (.artifacts-grid in globals.css): 2 cols, 3 when wide, 1 on
                  mobile — pure CSS media queries, no JS resize listener. */}
              {visible.map(renderCard)}
            </div>
          )
        ) : (
          sections ? (
            <div className={`${LIST_CLASS} flex flex-col gap-6`}>
              {sections.map((section) => (
                <ListGroup
                  key={section.id}
                  aria-label={section.title}
                  title={<SharingSectionTitle section={section} />}
                  description={<span data-testid="section-count">{section.artifacts.length}</span>}
                >
                  {section.artifacts.map((a) => renderRow(a))}
                </ListGroup>
              ))}
            </div>
          ) : (
            <ListGroup className={LIST_CLASS}>
              {visible.map(renderRow)}
            </ListGroup>
          )
        )}
      </CollectionState>
      {bodyReady && total === 0 && starters}
      </ArtifactOwnerNamesProvider>
      </ArtifactStatusTeams.Provider>
      </ArtifactStatusOrgName.Provider>

      {/* A doc opens in the doc editor; every other artifact in the file viewer. */}
      {viewer && isDocArtifact(viewer) && (
        <DocModal
          artifact={viewer}
          onClose={() => setViewerPath(null)}
          onAskAgent={onEditDocWithAgent ? (ask) => {
            // Sent as the doc beside a chat sends it: the host takes it to the
            // doc's chat (or a new one) with the doc docked there.
            // The preview's bar also brings the images pasted into it.
            setViewerPath(null);
            return onEditDocWithAgent({
              artifact: viewer,
              ...askAgentAbout({ artifactId: viewer.id, projectId: viewer.projectId || 'local' }, ask),
              attachments: ask.attachments || [],
            });
          } : undefined}
        />
      )}
      <RemoveArtifactDialog
        artifact={removeTarget?.artifact || null}
        project={removeTarget?.project || null}
        onClose={() => setRemoveTarget(null)}
        onRemoved={(action) => {
          const target = removeTarget?.artifact;
          if (action === REMOVE_ACTION.DELETE && target) noteArtifactDeleted(target);
          revalidate().catch(() => {});
          showToast({ kind: 'ok', message: tp(action === REMOVE_ACTION.DELETE ? 'projectSharing.remove.deleted' : 'projectSharing.remove.givenBack') });
        }}
      />
      <ConfirmModal
        open={pendingBulkDelete.length > 0}
        title={t('artifactsView.bulkDeleteTitle', { count: pendingBulkDelete.length })}
        message={t('artifactsView.bulkDeleteMessage')}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        destructive
        onClose={() => setPendingBulkDelete([])}
        onConfirm={async () => {
          const paths = pendingBulkDelete;
          setPendingBulkDelete([]);
          await deleteSelected(paths);
        }}
      />
      {/* A cloud card's "Open chat" opens its cloud conversation, read-only
          (ENG-4938), never a local one. */}
      <OriginChatContext.Provider value={viewerInCloud ? cloudOriginChat : originChat}>
      <ArtifactViewer
        open={!!viewer && !isDocArtifact(viewer)}
        artifact={viewer}
        onClose={closeViewer}
        commentsRequest={commentsRequest}
        shareRequest={shareRequest}
        shareEntry={shareRequest ? 'list' : 'viewer'}
        onChange={updateOne}
        // The viewer closes once its card leaves the list, so a link the
        // delete left live is told here instead.
        onDelete={(_path, { notice } = {}) => { if (notice) showToast({ kind: 'warning', message: notice }); }}
        // A cloud card's changes are asked for in the cloud: no local chat.
        onAddressWithAgent={viewerInCloud ? undefined : onAddressWithAgent}
        // No host chat here — the viewer asks which one a repair belongs to.
        resolveRepairConversation={resolveRepairConversation}
        // The viewer stays open while the agent works in the artifact's chat;
        // "Open in chat" goes there.
        onOpenConversation={viewerInCloud
          ? (id) => onOpenCloudConversation?.(id, viewer)
          : onOpenConversation}
      />
      </OriginChatContext.Provider>

      {shareTarget && (
        <LiveAppShareDialog artifact={shareTarget} onClose={() => setShareTarget(null)} />
      )}

      {/* Single shared menu for the whole grid — anchored to whichever
          card the user just clicked. Mounted here at the page level
          (not inside each card) so the dropdown's `position: fixed`
          stays viewport-relative regardless of card-level transforms. */}
      <HoverMenu
        open={!!menuFor}
        anchorRect={menuFor?.rect}
        onClose={() => setMenuFor(null)}
        items={(() => {
          const a = menuFor?.artifact;
          if (!a) return [];
          const isHtml = isHtmlArtifact(a);
          const isBackend = isBackendArtifact(a);
          const published = !!a.publishedUrl;
          const busyA = busyPaths.has(a.path);
          const items = [];
          const canManage = a.capabilities?.canEdit !== false;
          if (published) {
            if (a.modified) {
              items.push({
                id: 'update',
                label: busyA ? t('artifactsView.working') : t('publish.update'),
                icon: Ico.refresh(14),
                onClick: () => handleUpdate(a),
              });
            }
            items.push({
              id: 'unpublish',
              label: busyA ? t('artifactsView.working') : t('publish.stopSharing'),
              icon: Ico.power(14),
              onClick: () => handleUnpublish(a),
            });
          } else if (isHtml && !isLiveAppCard(a, liveApps)) {
            // A live app shares through "Share with…": cowork-server refuses it as a page.
            items.push({
              id: 'publish',
              label: t('publish.share'),
              icon: Ico.power(14),
              onClick: () => handlePublish(a),
            });
          }
          // Desktop keeps images here — the viewer renders them, and this menu
          // used to be the only way in (a click on an image card hands the file
          // to the OS instead, which is what it did before this branch too).
          if (canPreviewDocument(a, host) || (orgMode ? canPreviewOrgDraft(a) : canPreviewLocally(a))) {
            items.push({
              id: 'preview',
              label: t('modeTabs.preview'),
              icon: (Ico.eye?.(13) || Ico.sparkle(14)),
              onClick: () => openViewer(a),
            });
          }
          /*
           * Fullstack apps can't be opened from their static entry html
           * (it needs the backend), so only offer "Open in browser" for
           * them once published — then it opens the live public URL.
           * Unpublished fullstack gets no open/reveal item.
           *
           * Org mode asks a different question. The card body previews the
           * draft there, so this item is the page a collaborator opens, and
           * every published artifact needs it — a shared .md would otherwise
           * have no route to its URL from this card at all, because the HTML
           * test below is the only one it ever fails. Grid is the default
           * view and the only view on mobile, so there is no list row to
           * fall back to.
           */
          if (orgMode ? published : (isHtml && (!isBackend || published))) {
            items.push({
              id: 'open',
              label: orgMode ? t('artifactsView.openSharedLink') : t('liveAppPreview.openInBrowser'),
              icon: (Ico.link?.(13) || Ico.globe?.(13) || Ico.doc(14)),
              /*
               * Awaited so a rejected bridge call is caught rather than left
               * unhandled. No raw window.open fallback: host.openExternal is
               * what restricts the agent-writable URL to http(s)/mailto.
               */
              onClick: async () => {
                if (a.publishedUrl) {
                  try { await host.openExternal(a.publishedUrl); } catch {}
                } else {
                  openArtifactFile(fileToOpen(a));
                }
              },
            });
          } else if (!isBackend && !host.isWeb) {
            // Reveal hits the server's /artifacts/reveal endpoint which
            // shells out to the OS opener — meaningful only on the
            // desktop where the renderer and server share a filesystem.
            items.push({
              id: 'reveal',
              label: isMacPlatform ? t('header.showInFinder') : t('artifactsView.showInExplorer'),
              icon: Ico.folder(14),
              onClick: () => { try { revealArtifact(a.path); } catch { } },
            });
          }
          /*
           * Org mode and web: the draft or serve URL is the one route to a
           * file's bytes there. Desktop's grid keeps its existing menu, since the
           * list view already offers Download from `serveUrl`.
           */
          if ((orgMode || host.isWeb) && canDownloadArtifact(a)) {
            items.push({
              id: 'download',
              label: t('documentPreview.download'),
              icon: Ico.download(14),
              onClick: () => downloadWithFeedback(a, toastManager),
            });
          }
          if (canShareLiveApp(a, liveApps)) {
            items.push({
              id: 'share-live-app',
              label: shareLiveAppLabel(),
              icon: Ico.userPlus(14),
              onClick: () => setShareTarget(a),
            });
          }
          const launch = launchOf(a);
          if (launch) {
            items.push({
              id: 'launch-live-app',
              label: launchLiveAppLabel(),
              icon: Ico.play(14),
              onClick: () => launch(a),
            });
          }
          if (canManage) {
            items.push({ separator: true });
            items.push({
              id: 'delete',
              // Delete unpublishes remotely first, so it is the slowest item here.
              // Disabled while it runs: handleTrash already ignores a re-entrant
              // call, but a menu item that still looks clickable reads as "nothing
              // happened" and invites the second click.
              label: busyA ? t('status.deleting') : t('common.delete'),
              icon: Ico.trash(14),
              danger: true,
              disabled: busyA,
              onClick: () => handleTrash(a),
            });
          }
          // Someone else's artifact in the caller's own project: delete it or
          // give it back (ENG-4943).
          const home = !canManage && a.projectId ? (projects || []).find((p) => p.id === a.projectId) : null;
          if (home && canRemoveFromProject(a, home)) {
            items.push({ separator: true });
            items.push({
              id: 'remove-from-project',
              label: tp('projectSharing.remove.menuItem'),
              icon: Ico.trash(14),
              danger: true,
              disabled: busyA,
              onClick: () => setRemoveTarget({ artifact: a, project: home }),
            });
          }
          // Same mode gate the list view's menu applies — see lib/artifactActions.
          // Note this menu marks its rule with `separator`, not `divider` like
          // rowMenuItems, so the pass-through key differs.
          return items.filter(allowedFor(a)).filter((it) => it.separator || isCloudItem(a) || isArtifactActionAvailable(it.id, {
            orgMode,
            hasBridge: host.isElectron,
            published,
            hasDraft: canDownloadOrgDraft(a),
            canDownload: canDownloadArtifact(a),
          }));
        })()}
      />
    </div>
  );
}
