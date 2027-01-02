import { authFetch, BASE } from '../../api';
import {
  CLAUDE_TRUST_TARGET_KINDS, CLAUDE_TRUST_TARGET_UNKNOWN, FACTORY_PROJECT_CLAUDE_TRUST_PATH,
  type ClaudeTrustAnswer, type ClaudeTrustAnswers, type ClaudeTrustTarget, type ClaudeTrustTargetKind,
} from '../../../../shared/factory-contract';
import type { ClaudeTrustReading, ClaudeTrustRootRefusal } from '../../../../shared/factory-launch';
import { MalformedBody, oneOf, record, text } from '../health/parseHelpers';

/* A Project's answers to whether its Claude Code agents may work in each of
   its folders, read and saved through the sidecar's claude-trust route, with
   each answer checked against the contract in src/shared/factory-contract.ts
   rather than trusted. Desktop main adds the window proof and the signed-in
   assertion that a save needs. */

/* Sent on the window after a save, with the Project's id as detail, so every
   reader of the Project's answers reads them again. */
export const CLAUDE_TRUST_CHANGED_EVENT = 'anton:claude-trust-changed';

/* The route of the Project's answers; with `sessionId`, the read lists only
   the folders that agent waits to trust and the question answers. */
function routeUrl(projectId: string, sessionId?: string): string {
  const path = FACTORY_PROJECT_CLAUDE_TRUST_PATH.replace('{project_id}', encodeURIComponent(projectId));
  const url = new URL(path, new URL(BASE, window.location.href));
  if (sessionId !== undefined) url.searchParams.set('session_id', sessionId);
  return url.href;
}

function flag(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new MalformedBody();
  return value;
}

function kindOf(value: unknown): ClaudeTrustTargetKind {
  return oneOf(CLAUDE_TRUST_TARGET_KINDS, value);
}

function parseTarget(value: unknown): ClaudeTrustTarget {
  const fields = record(value);
  const target: ClaudeTrustTarget = {
    kind: kindOf(fields.kind), target: text(fields.target), name: text(fields.name),
    folder: text(fields.folder), library: flag(fields.library),
  };
  /* Only the read with an agent's session sends `working`, and only on that
     agent's working folder. */
  return fields.working === undefined ? target : { ...target, working: flag(fields.working) };
}

function parseAnswer(value: unknown): ClaudeTrustAnswer {
  const fields = record(value);
  return { kind: kindOf(fields.kind), target: text(fields.target), trusted: flag(fields.trusted) };
}

export function parseClaudeTrustAnswers(body: unknown): ClaudeTrustAnswers {
  const fields = record(body);
  if (!Array.isArray(fields.targets) || !Array.isArray(fields.answers)) throw new MalformedBody();
  return {
    project_id: text(fields.project_id),
    targets: fields.targets.map(parseTarget),
    answers: fields.answers.map(parseAnswer),
  };
}

/* Why a read or a save failed. `refused` is the save's 422 for a target the
   Project no longer holds, as when a folder was removed after the question
   drew. `gone` is the route's 404 for a Project that no longer exists.
   `access` is a 401 or 403, which a window that isn't the signed-in Cowork
   window gets. `failed` is everything else: another status, a body the
   contract doesn't name, a network failure, and the read's 404 for an agent
   that no longer waits on its launch (CLAUDE_TRUST_SESSION_UNKNOWN), which
   Answer read again finds. */
export type ClaudeTrustFailure = 'refused' | 'gone' | 'access' | 'failed';

export class ClaudeTrustError extends Error {
  constructor(readonly failure: ClaudeTrustFailure) {
    super(failure);
  }
}

async function failureOf(response: Response): Promise<ClaudeTrustFailure> {
  if (response.status === 401 || response.status === 403) return 'access';
  if (response.status !== 404 && response.status !== 422) return 'failed';
  try {
    const { detail } = record(await response.json());
    if (response.status === 404) return detail === 'project_not_found' ? 'gone' : 'failed';
    return record(detail).code === CLAUDE_TRUST_TARGET_UNKNOWN ? 'refused' : 'failed';
  } catch {
    return 'failed';
  }
}

async function call(url: string, init: RequestInit): Promise<ClaudeTrustAnswers> {
  let response: Response;
  try {
    response = await authFetch(url, init);
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw new ClaudeTrustError('failed');
  }
  if (!response.ok) throw new ClaudeTrustError(await failureOf(response));
  try {
    return parseClaudeTrustAnswers(await response.json());
  } catch {
    throw new ClaudeTrustError('failed');
  }
}

/* The Project's folders and answers. With `sessionId`, the folders are
   only those that agent waits to trust and the question answers, in the
   order its spawn named them, as Answer's wait form lists them. */
export function readClaudeTrustAnswers({ projectId, sessionId, signal }: {
  projectId: string; sessionId?: string; signal: AbortSignal;
}): Promise<ClaudeTrustAnswers> {
  return call(routeUrl(projectId, sessionId), { method: 'GET', signal });
}

/* Save: each answer replaces its target's earlier one, and targets the body
   leaves out keep theirs. Every reader of the Project's answers reads them
   again once the save lands. */
export async function saveClaudeTrustAnswers({ projectId, answers }: {
  projectId: string; answers: readonly ClaudeTrustAnswer[];
}): Promise<ClaudeTrustAnswers> {
  const saved = await call(routeUrl(projectId), {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ answers }),
  });
  window.dispatchEvent(new CustomEvent(CLAUDE_TRUST_CHANGED_EVENT, { detail: projectId }));
  return saved;
}

export function claudeTrustFailure(error: unknown): ClaudeTrustFailure {
  return error instanceof ClaudeTrustError ? error.failure : 'failed';
}

/* What a folder's row says:
   - declined: the person answered Don't trust, so Claude Code agents start
     without the folder.
   - trusted: the person answered Trust.
   - claude_trusts: no answer, and the Claude Code config desktop main reads
     already trusts the folder. The question still asks, with Trust picked,
     since a tab with its own config, as a MindsHub one, may not trust it.
   - per_session: no lasting trust can be recorded for the folder
     (`refused`), so Claude Code asks about it in each session; for a folder
     inside a repository, until that repository is trusted. `inside` is the
     checkout's folder, as git names it, of a folder inside a repository,
     and null for every other refusal.
   - ask: no answer yet. */
export type ClaudeTrustState =
  | { readonly kind: 'declined' }
  | { readonly kind: 'trusted' }
  | { readonly kind: 'claude_trusts' }
  | { readonly kind: 'per_session'; readonly refused: ClaudeTrustRootRefusal; readonly inside: string | null }
  | { readonly kind: 'ask' };

/* `root`, when desktop main read one, is the folder Cowork records trust
   for in place of the target's own, as a linked worktree's main checkout. */
export interface ClaudeTrustRow {
  readonly target: ClaudeTrustTarget;
  readonly state: ClaudeTrustState;
  readonly root?: string;
}

/* The answer a row's Trust saves: Claude Code may work in its folder. */
export function trustAnswer(row: ClaudeTrustRow): ClaudeTrustAnswer {
  return { kind: row.target.kind, target: row.target.target, trusted: true };
}

export function targetKey(target: Pick<ClaudeTrustTarget, 'kind' | 'target'>): string {
  return `${target.kind}\u0000${target.target}`;
}

/* Whether the question asks for the folder's answer: it has none, and a
   lasting trust can be recorded for it. */
export function asksForAnswer(row: ClaudeTrustRow): boolean {
  return row.state.kind === 'ask' || row.state.kind === 'claude_trusts';
}

/* Each listed folder with what its row says. An answer outweighs desktop
   main's reading, and a folder with no reading (`readings` null, as from a
   config file desktop main couldn't read) is asked about. So is a folder
   git couldn't read in time, since a Trust takes effect once git answers at
   the spawn. */
export function claudeTrustRows(
  answers: ClaudeTrustAnswers, readings: readonly ClaudeTrustReading[] | null,
): ClaudeTrustRow[] {
  const answered = new Map(answers.answers.map((answer) => [targetKey(answer), answer.trusted]));
  return answers.targets.map((target, index): ClaudeTrustRow => {
    const reading = readings?.[index];
    const root = reading?.kind === 'trusted' || reading?.kind === 'not_trusted' ? reading.root : undefined;
    const row = (state: ClaudeTrustState): ClaudeTrustRow => (root === undefined ? { target, state } : { target, state, root });
    const trusted = answered.get(targetKey(target));
    if (trusted !== undefined) return row({ kind: trusted ? 'trusted' : 'declined' });
    if (reading?.kind === 'trusted') return row({ kind: 'claude_trusts' });
    if (reading?.kind === 'no_root' && reading.refused !== 'git_unknown') {
      return row({ kind: 'per_session', refused: reading.refused, inside: reading.refused === 'inside_repository' ? reading.inside : null });
    }
    return row({ kind: 'ask' });
  });
}

function withoutTrailingSeparators(folder: string): string {
  return folder.replace(/[\\/]+$/, '');
}

/* The name of the repository a folder sits inside, from the checkout's
   folder desktop main read (`inside`): the Project's repository whose
   folder that is, or else the folder's last part. Null when there is
   neither. */
export function insideRepositoryName(inside: string | null, rows: readonly ClaudeTrustRow[]): string | null {
  if (inside === null) return null;
  const checkout = withoutTrailingSeparators(inside);
  const holder = rows.find((row) => row.target.kind === 'repository' && withoutTrailingSeparators(row.target.folder) === checkout);
  return holder ? holder.target.name : checkout.split(/[\\/]/).pop() || null;
}

/* The folders the person dismissed the question with, by Project, so it
   opens again only for a folder that has no answer and wasn't listed then,
   such as a repository added since. Kept for the window's life, and read
   through useClaudeTrustDismissals. */
export type ClaudeTrustDismissals = ReadonlyMap<string, ReadonlySet<string>>;

let dismissals: ClaudeTrustDismissals = new Map();
const dismissalListeners = new Set<() => void>();

export function dismissClaudeTrustQuestion(projectId: string, rows: readonly ClaudeTrustRow[]): void {
  const asked = rows.filter(asksForAnswer).map((row) => targetKey(row.target));
  dismissals = new Map(dismissals).set(projectId, new Set(asked));
  dismissalListeners.forEach((listener) => listener());
}

export function subscribeClaudeTrustDismissals(listener: () => void): () => void {
  dismissalListeners.add(listener);
  return () => { dismissalListeners.delete(listener); };
}

export function claudeTrustDismissals(): ClaudeTrustDismissals {
  return dismissals;
}

/* Whether the question opens by itself: a folder it asks about has no
   answer, and the person hasn't dismissed the question while that folder
   was listed. */
export function claudeTrustQuestionDue(
  seen: ClaudeTrustDismissals, projectId: string, rows: readonly ClaudeTrustRow[],
): boolean {
  const dismissed = seen.get(projectId);
  return rows.some((row) => asksForAnswer(row) && !dismissed?.has(targetKey(row.target)));
}

export function resetClaudeTrustDismissalsForTests(): void {
  dismissals = new Map();
}
