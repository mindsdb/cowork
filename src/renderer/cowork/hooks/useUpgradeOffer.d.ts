// Hand-written types for useUpgradeOffer.js. Only the members TypeScript
// callers use are declared; extend as they need more.

export interface UpgradeOffer {
  /** This session may buy or manage a plan (personal organization, billing surface). */
  eligible: boolean;
  /** The next plan up worth offering, or null. */
  tier: 'plus' | 'pro' | null;
  canOffer(tier: string | null | undefined): boolean;
  /** Records the click and opens the plan confirm for `tier`, naming where it started. */
  open(tier: string, placement: string): void;
}

export function useUpgradeOffer(): UpgradeOffer;
