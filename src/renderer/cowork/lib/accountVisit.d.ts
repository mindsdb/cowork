// Hand-written types for accountVisit.js, same pattern as consoleHandoff.d.ts.
// Every export of the module is declared; declare new ones here.

/**
 * Record that the token's account opened Cowork web in this browser. The first
 * call per account decides `first_visit` for this document. Never throws.
 */
export function noteAccountVisit(accessToken?: string, storage?: Storage | null, session?: Storage | null, now?: number): void;

/** The analytics merge marker's localStorage key. */
export const ANALYTICS_MERGED_SUB_KEY: 'cowork_identity_merged_sub';

/**
 * The arrival that was the account's first visit has been recorded: anything
 * later, in this document or a reload of this tab, is not a first visit.
 */
export function firstVisitRecorded(sub: string, session?: Storage | null): void;

/** true or false once decided for this account in this document, otherwise undefined. */
export function isFirstVisit(sub: string): boolean | undefined;

export function __resetAccountVisitForTests(): void;
