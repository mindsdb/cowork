import type { KnownPerson } from '../hooks/useOrgSharing';

export function ownerDisplayName<Fallback extends string | null = string>(person: KnownPerson | undefined, fallback?: Fallback): string | Fallback;
