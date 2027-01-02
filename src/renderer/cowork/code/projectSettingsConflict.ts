import type { CodingRequestError } from './api';

/* The X-MindsHub-Error-Code of the 409 that PATCH /projects/{id} answers when
   the save's expected_settings_revision no longer matches the project's
   (cowork-server's StaleProjectSettings). The Project's other 409s, such as
   one that switches on two team skills of one name, carry no such code, and
   their detail says what to fix. */
export const STALE_SETTINGS_CODE = 'settings_changed';

/* True only for the refusal of a save whose project changed since the draft
   was read. */
export function isStaleSettingsRefusal(reason: unknown): boolean {
  return reason instanceof Error
    && (reason as CodingRequestError).status === 409
    && (reason as CodingRequestError).code === STALE_SETTINGS_CODE;
}
