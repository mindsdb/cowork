/*
 * What agents learned about each repository, as the sidecar serves it to the
 * Memories page, and the one change the page makes to it: removing a fact.
 * cowork-server serves both routes under its Factory router. A server without
 * them answers the read with a 404, which means it keeps no repository facts.
 */
import { FACTORY_REPOSITORY_FACT_REMOVE_PATH, FACTORY_REPOSITORY_MEMORY_PATH } from '../../../shared/factory-contract';
import { authFetch, BASE } from '../api';
import { underBase } from '../factory/contractRoute';
import { readFactoryRoute } from '../factory/factoryRead';
import { MalformedBody, oneOf, record, text } from '../factory/health/parseHelpers';

/* Relative to BASE, as readFactoryRoute takes them. */
export const REPOSITORY_MEMORY_PATH = underBase(FACTORY_REPOSITORY_MEMORY_PATH);
export const REPOSITORY_FACT_REMOVE_PATH = underBase(FACTORY_REPOSITORY_FACT_REMOVE_PATH);

/** How a fact reached the repository's lessons: from a rule card, saved by
    the agent on its own, or written into the file outside Cowork. */
export const FACT_SAVED_BY = ['card', 'automatically', 'outside'] as const;
export type FactSavedBy = typeof FACT_SAVED_BY[number];

export interface RepositoryFactSource {
  agent: string | null;
  work_item_id: string | null;
  work_item_title: string | null;
  session_id: string | null;
  /** An ISO time; null for a fact written into the file outside Cowork, which has no record of when. */
  at: string | null;
  command: string | null;
  saved_by: FactSavedBy;
}

export interface RepositoryFact {
  /** A sha256 of the fact, which the remove route names it by. */
  id: string;
  text: string;
  source: RepositoryFactSource;
}

export interface RepositoryMemory {
  /** Such as "github.com/mindsdb/cowork-server". */
  key: string;
  /** Such as "cowork-server". */
  name: string;
  version: number | null;
  facts: RepositoryFact[];
}

function textOrNull(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== 'string') throw new MalformedBody();
  return value;
}

function list(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new MalformedBody();
  return value;
}

function parseFact(value: unknown): RepositoryFact {
  const fact = record(value);
  const source = record(fact.source);
  return {
    id: text(fact.id),
    text: text(fact.text),
    source: {
      agent: textOrNull(source.agent),
      work_item_id: textOrNull(source.work_item_id),
      work_item_title: textOrNull(source.work_item_title),
      session_id: textOrNull(source.session_id),
      at: textOrNull(source.at),
      command: textOrNull(source.command),
      saved_by: oneOf(FACT_SAVED_BY, source.saved_by),
    },
  };
}

/** The read route's body, or MalformedBody when it doesn't match the contract. */
export function parseRepositoryMemory(body: unknown): RepositoryMemory[] {
  return list(record(body).repositories).map(value => {
    const repository = record(value);
    const { version } = repository;
    if (version !== null && !Number.isInteger(version)) throw new MalformedBody();
    return {
      key: text(repository.key),
      name: text(repository.name),
      version: version as number | null,
      facts: list(repository.facts).map(parseFact),
    };
  });
}

/** Every repository the sidecar keeps facts for; none from a sidecar without the route. */
export async function fetchRepositoryMemory(signal: AbortSignal): Promise<RepositoryMemory[]> {
  const result = await readFactoryRoute(REPOSITORY_MEMORY_PATH, signal);
  if (result.kind === 'missing') return [];
  return parseRepositoryMemory(result.body);
}

/** Removes one fact from a repository's lessons and returns the file's new version. */
export async function removeRepositoryFact(key: string, factId: string): Promise<number> {
  const response = await authFetch(BASE + REPOSITORY_FACT_REMOVE_PATH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key, fact_id: factId }),
  });
  if (!response.ok) throw new Error(String(response.status));
  const { version } = record(await response.json());
  if (!Number.isInteger(version)) throw new MalformedBody();
  return version as number;
}
