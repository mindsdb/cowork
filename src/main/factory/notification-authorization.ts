import { join } from 'path';

/* What macOS says about Cowork's notifications, as the Inbox notice needs it.
   `denied` shows the notice. `allowed` covers authorized and provisional.
   `unknown` covers never-prompted (macOS asks on the first post), other
   platforms, a missing addon and a failed read: each shows no notice, and a
   later refused delivery still raises it through the `failed` event. */
export type NotificationAuthorization = 'denied' | 'allowed' | 'unknown';

/* The addon's answers, as scripts/notification-settings.mm spells them.
   notification-authorization.test.ts reads the .mm and checks this list. */
export const ADDON_STATUSES = ['authorized', 'provisional', 'denied', 'notDetermined', 'unknown'] as const;
type AddonStatus = typeof ADDON_STATUSES[number];

interface NotificationSettingsAddon {
  authorizationStatus(): Promise<AddonStatus>;
}

export function authorizationFromStatus(status: string): NotificationAuthorization {
  switch (status) {
    case 'denied': return 'denied';
    case 'authorized':
    case 'provisional': return 'allowed';
    default: return 'unknown';
  }
}

export type LoadAddon = () => NotificationSettingsAddon;

/* scripts/build-notification-settings.mjs writes the addon beside this file. */
const loadBuiltAddon: LoadAddon = () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require(join(__dirname, 'notification-settings.node')) as NotificationSettingsAddon;

/* Reads the authorization without asking for it and without posting. */
export function createNotificationAuthorizationReader(
  platform: NodeJS.Platform = process.platform,
  load: LoadAddon = loadBuiltAddon,
): () => Promise<NotificationAuthorization> {
  if (platform !== 'darwin') return async () => 'unknown';
  let addon: NotificationSettingsAddon | null | undefined;
  return async () => {
    if (addon === undefined) {
      try { addon = load(); } catch (error) {
        console.warn('[factory-notifications] notification settings addon unavailable:', error);
        addon = null;
      }
    }
    if (!addon) return 'unknown';
    try {
      return authorizationFromStatus(await addon.authorizationStatus());
    } catch (error) {
      console.warn('[factory-notifications] notification settings read failed:', error);
      return 'unknown';
    }
  };
}
