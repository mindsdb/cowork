import { createContext, useContext } from 'react';

/**
 * The org's name from the branding read (its display name in auth, the one
 * the console shows and renames), for readers below App. The token's
 * organization claim carries only Keycloak's name, which for someone else's
 * personal organization or a staff-created one is an id (claimOrgName).
 */
export const OrgBrandingNameContext = createContext<string | null>(null);

/** The org's name from the branding read, or null before it lands. */
export function useOrgBrandingName() {
  return useContext(OrgBrandingNameContext);
}
