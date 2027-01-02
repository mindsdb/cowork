import type { PageSyncState } from '../../../../shared/library-linear';
import { currentLocale } from '../../../lib/i18n';
import type { Translate } from '../inbox/inboxLabels';
import { problemValues, UploadRefusal, uploadProblem, type UploadProblem } from './linearUpload';
import { findingsProblem } from './useFindingsSync';
import { timeAgo } from './versionLabels';

/** The one word that a page's line, its Library row and the Findings card show for its Linear sync. */
export type SyncWord = 'synced' | 'syncing' | 'outdated' | 'failed' | 'off';

/** What a click on the status does. A person can only act on a sync that failed. */
export type SyncClick = 'retry' | 'review';

export interface LinearSyncStatus {
  word: SyncWord;
  click: SyncClick | null;
  /** The status's tooltip, or null for a word that says it all. The time in it is relative to `now`. */
  tip: (t: Translate, now: number) => string | null;
}

/* What the three places know about a sync. The Library list has no destination or versions. */
type SyncFacts = Pick<PageSyncState, 'state' | 'last_synced_at' | 'error'>
  & Partial<Pick<PageSyncState, 'error_image' | 'common_version'>> & { destination?: object | null };

export interface LinearSyncInput {
  /** Which of the two syncs it is: a page the person uploaded, or a work item's findings document. */
  kind: 'page' | 'findings';
  /** Null before the first answer. */
  sync: SyncFacts | null;
  /** A read or an action that failed, which the stored state doesn't hold. */
  failure?: UploadProblem | null;
  /** An action is running. */
  busy?: boolean;
  /** Nothing can be sent now, as while the window has no connection to the sidecar. */
  blocked?: boolean;
  /** The version that the person's open edit started from. */
  editBase?: number;
}

/* The reasons that another try alone can settle. Every other reason says what to do first, or that nothing helps. */
const CLICK_HELPS: ReadonlySet<string> = new Set([
  'linearUpload.connection', 'linearUpload.imageFailed', 'linearUpload.readError', 'findingsSync.documentUnavailable',
]);

const none = () => null;

/** One rule for the word, the tooltip and the click, so the line, the row and the card never disagree. */
export function linearSyncStatus({ kind, sync, failure = null, busy = false, blocked = false, editBase }: LinearSyncInput): LinearSyncStatus {
  /* While an action runs, the status says so instead of repeating the failure that the action answers. */
  if (busy) return { word: 'syncing', click: null, tip: none };
  /* The page changed after its approval, so only a new approval sends it. A findings document has no preview. */
  const review = kind === 'page' && sync?.state === 'needs_consent';
  const problem = failure ?? (sync?.state !== 'unavailable' ? null
    : kind === 'page' ? uploadProblem(new UploadRefusal(sync.error ?? '', sync.error_image ?? null), 'reader')
      : findingsProblem(sync.error));
  /* With no destination, sync never started here, so there is nothing to retry. */
  const off = sync?.state === 'unavailable' && sync.destination === null;
  if (problem && off) return { word: 'off', click: null, tip: t => t(problem.key, problemValues(problem)) };
  if (problem || review) {
    /* A retry does nothing for a sync that is off. The menu turns it on again. */
    const ended = sync?.state === 'stopped' || (kind === 'findings' && sync?.state === 'needs_consent');
    const idle = blocked || ended;
    const helps = review || (problem !== null && CLICK_HELPS.has(problem.key));
    return {
      word: 'failed',
      click: idle ? null : review ? 'review' : 'retry',
      tip: t => {
        const reason = problem ? t(problem.key, problemValues(problem)) : t('linearSync.pageChanged');
        return idle || !helps ? reason : t(review ? 'linearSync.clickToReview' : 'linearSync.clickToRetry', { reason });
      },
    };
  }
  if (!sync) return { word: 'syncing', click: null, tip: none };
  if (sync.state === 'stopped' || sync.state === 'needs_consent') return { word: 'off', click: null, tip: t => t('linearSync.offTip') };
  if (editBase !== undefined && sync.common_version != null && editBase < sync.common_version) {
    return { word: 'outdated', click: null, tip: t => t('linearSync.outdatedTip') };
  }
  if (sync.state === 'pending') return { word: 'syncing', click: null, tip: none };
  /* An open conflict is synced too: Linear's version is on the page, and the panel below asks about the other one. */
  const at = sync.last_synced_at;
  return { word: 'synced', click: null, tip: (t, now) => at && t('linearSync.syncedTip', { time: timeAgo(t, at, now, currentLocale()) }) };
}
