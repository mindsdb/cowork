import { createContext, useContext } from 'react';

// Usage state for the surfaces that show it (composer notice, Settings → Usage).
// App owns the single poll and provides `{ usage, providerType, refresh }`;
// consumers read it here instead of threading a prop through every view that
// mounts a Composer. Default null = nothing known, render nothing.
export interface HubUsageContextValue {
  /** The /hub/usage/ view. */
  usage: ({ isBillingOwner?: boolean } & Record<string, unknown>) | null;
  providerType?: string | null;
  /** `{ fresh: true }` skips the sidecar cache; a turn ending passes it. */
  refresh?: (opts?: { fresh?: boolean }) => unknown;
  /** A comparison on screen reports its models for the usage gauge; null clears them. */
  setCompareModels?: (ids: string[] | null) => void;
}

export const HubUsageContext = createContext<HubUsageContextValue | null>(null);

export function useHubUsageContext() {
  return useContext(HubUsageContext);
}
