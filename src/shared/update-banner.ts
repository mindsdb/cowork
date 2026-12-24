// Turns the coordinator state into banner copy, shared by the sidebar and
// Settings so they cannot disagree. Copy is layer-agnostic except the manual
// installer fallback, which keeps "Download".

import type { UpdateAction, UpdateCoordinatorState } from './update-coordinator';
import { serverLabel } from './update-coordinator';
import { sourceTranslator, type Translate } from './i18n/translate';
import appSource from './i18n/locales/en/app.json';

/* The banner copy lives in the `app` catalog under `updateBanner`. The
   renderer passes its `app` translator; without one the copy is English. */
const english: Translate = sourceTranslator(appSource);
const withVersion = (version: string | undefined) => ({ version: version ?? '', hasVersion: version ? 'yes' : 'no' });

export { SHELL_AUTO_BANNER_PHASES, CHECK_ONLY_FAILURE_CODES } from './update-banner-rules';

export type UpdateBannerKind = 'shell-auto' | 'shell-manual' | 'ota-ready' | 'ota-error';
export type UpdateBannerTone = 'ready' | 'progress' | 'error';
export type UpdateBannerAction = UpdateAction;

export interface UpdateBanner {
  kind: UpdateBannerKind;
  tone: UpdateBannerTone;
  /** Primary line, already including any progress percentage. */
  title: string;
  /** Trailing action pill label, or null when the banner is in-flight/passive. */
  actionLabel: string | null;
  action: UpdateBannerAction;
  /** True while a download/install is running — the control is non-interactive. */
  disabled: boolean;
  /** Only the manual installer notice can be dismissed (per-version). */
  dismissible: boolean;
  /** Tooltip naming how the update lands if the pill is never clicked
   *  (ENG-2764). Absent when clicking is the only way. */
  hint?: string;
  version?: string;
  /** Manual notice only: the installer is a Debian package, so the copy names
   *  the install command instead of telling the user to open it. */
  debInstaller?: boolean;
}

export interface UpdateBannerOptions {
  /** Say nothing of a download the app started itself: there is nothing to do
   *  until it is ready. A download someone asked for still shows progress. */
  quietDownloads?: boolean;
  /** Settings passes nothing: it always reflects the true state. */
  dismissedManualVersion?: string | null;
  debInstaller?: boolean;
}

/** Why the last restart did not finish, for the banner hint and the Settings
 *  card. Shared so the two surfaces cannot drift. */
export function abortedInstallHint(code?: string, message?: string, t: Translate = english): string {
  if (code === 'install-authorization-declined') return t('updateBanner.abortedHintAuthDeclined');
  const reason = message?.trim();
  return reason ? t('updateBanner.abortedHintReason', { reason }) : t('updateBanner.abortedHint');
}

/** The install step for a Debian package. Shared so the sidebar hint and the
 *  Settings card cannot drift. Narrowed by version because the alias URL saves
 *  under a versioned Content-Disposition name, so an unbounded glob would hand
 *  apt every release still sitting in the download directory. */
export function debInstallStep(version?: string, t: Translate = english): string {
  return t('updateBanner.debInstallStep', { command: `sudo apt install ./mindshub-cowork-${version ?? ''}*.deb` });
}

/** True once main reports a restart underway: an OTA apply downloading or
 *  reloading the window, or the shell installer taking over. Surfaces that
 *  started the restart (the Settings modal) close on this, because the apply
 *  and install requests only resolve once the window is already reloading or
 *  the app is quitting. It reads main's pushed state rather than the click, so
 *  a restart the person cancels in the running-tasks dialog closes nothing. */
export function restartUnderway(state: Pick<UpdateCoordinatorState, 'applying'> | null | undefined): boolean {
  return !!state?.applying;
}

const base = { disabled: false, dismissible: false } as const;

export function deriveUpdateBanner(
  state: UpdateCoordinatorState | null | undefined,
  options: UpdateBannerOptions = {},
  t: Translate = english,
): UpdateBanner | null {
  if (!state) return null;
  const { shell, ui, server, action } = state;

  // The boot overlay owns an OTA apply, so only shell progress shows here.
  if (shell.status === 'downloading' && !shell.manual) {
    const automatic = shell.mode === 'auto' && ['boot', 'periodic'].includes(shell.snapshot?.trigger ?? '');
    if (options.quietDownloads && automatic) return null;
    const pct = shell.progress?.percent;
    const title = pct != null ? t('updateBanner.downloadingPercent', { percent: Math.round(pct) }) : t('updateBanner.downloading');
    return { kind: 'shell-auto', tone: 'progress', title, actionLabel: null, action: null, disabled: true, dismissible: false, version: shell.version };
  }
  if (shell.status === 'applying') {
    return { kind: 'shell-auto', tone: 'progress', title: t('updateBanner.installing'), actionLabel: null, action: null, disabled: true, dismissible: false, version: shell.version };
  }

  switch (action) {
    case 'relaunch':
      // An aborted install re-arms with its reason; say so.
      if (shell.errorCode) {
        const title = shell.errorCode === 'install-authorization-declined'
          ? t('updateBanner.appUpdateFailed')
          : t('updateBanner.restartFailed');
        return {
          kind: 'shell-auto', tone: 'error', title, actionLabel: t('updateBanner.tryAgain'), action, ...base, version: shell.version,
          hint: abortedInstallHint(shell.errorCode, shell.errorMessage, t),
        };
      }
      // Only auto mode enables `autoInstallOnAppQuit`; in manual mode the pill
      // is the only way to install.
      return {
        kind: 'shell-auto', tone: 'ready', title: t('updateBanner.ready'), actionLabel: t('updateBanner.restartNow'), action, ...base, version: shell.version,
        hint: shell.mode === 'auto' ? t('updateBanner.readyAutoHint', withVersion(shell.version)) : undefined,
      };
    case 'download':
      return { kind: 'shell-auto', tone: 'ready', title: t('updateBanner.newVersion', withVersion(undefined)), actionLabel: t('updateBanner.download'), action, ...base, version: shell.version };
    case 'retry':
      return { kind: 'shell-auto', tone: 'error', title: t('updateBanner.otaFailed', withVersion(undefined)), actionLabel: t('updateBanner.retry'), action, ...base, version: shell.version };
    case 'open-download-page':
      if (shell.manual) {
        // Dismissal hides only the notice, not what is pending behind it.
        if (options.dismissedManualVersion && options.dismissedManualVersion === shell.version) {
          return otaBanner(ui, server, t) ?? shellFailureBehindNotice(state, t);
        }
        return {
          kind: 'shell-manual',
          tone: 'ready',
          title: t('updateBanner.newVersion', withVersion(shell.version)),
          actionLabel: t('updateBanner.download'),
          action,
          disabled: false,
          dismissible: true,
          version: shell.version,
          debInstaller: !!options.debInstaller,
        };
      }
      // A terminal auto-update failure: the installer is the way forward.
      return { kind: 'shell-auto', tone: 'error', title: t('updateBanner.otaFailed', withVersion(undefined)), actionLabel: t('updateBanner.download'), action, ...base, version: shell.version };
    case 'reload':
      return otaBanner(ui, server, t);
    default:
      return server.critical && !state.applying ? otaBanner(ui, server, t) : null;
  }
}

/** A failed auto-update behind a dismissed notice still shows. */
function shellFailureBehindNotice(state: UpdateCoordinatorState, t: Translate): UpdateBanner | null {
  const { shell } = state;
  if (shell.phase !== 'failed' || state.silentShellFailure) return null;
  const version = shell.snapshot?.targetVersion;
  return shell.recoverable
    ? { kind: 'shell-auto', tone: 'error', title: t('updateBanner.otaFailed', withVersion(undefined)), actionLabel: t('updateBanner.retry'), action: 'retry', ...base, version }
    : { kind: 'shell-auto', tone: 'error', title: t('updateBanner.otaFailed', withVersion(undefined)), actionLabel: t('updateBanner.download'), action: 'open-download-page', ...base, version };
}

function otaBanner(ui: UpdateCoordinatorState['ui'], server: UpdateCoordinatorState['server'], t: Translate): UpdateBanner | null {
  if (server.critical) {
    // main's message can carry uv's stderr; it stays in the logs.
    return { kind: 'ota-error', tone: 'error', title: t('updateBanner.otaFailed', withVersion(server.version)), hint: t('updateBanner.serverRecoveryFailed'), actionLabel: null, action: null, disabled: true, dismissible: false };
  }
  const version = server.retryable ? serverLabel(server) : ui.version ?? serverLabel(server);
  if (server.retryable || (ui.status === 'failed' && ui.error !== 'rolled-back')) {
    return { kind: 'ota-error', tone: 'error', title: t('updateBanner.otaFailed', withVersion(version)), actionLabel: t('updateBanner.tryAgain'), action: 'reload', ...base, version };
  }
  // A rolled-back bundle has nothing to retry, but a pending server update does.
  if (ui.error === 'rolled-back') return server.status === 'ready' ? otaReadyBanner(serverLabel(server), t) : null;
  if (ui.status !== 'ready' && server.status !== 'ready') return null;
  return otaReadyBanner(version, t);
}

function otaReadyBanner(version: string | undefined, t: Translate): UpdateBanner {
  return {
    kind: 'ota-ready',
    tone: 'ready',
    title: t('updateBanner.ready'),
    actionLabel: t('updateBanner.restartNow'),
    action: 'reload',
    ...base,
    version,
    hint: t('updateBanner.otaHint', withVersion(version)),
  };
}
