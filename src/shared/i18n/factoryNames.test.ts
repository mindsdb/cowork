import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SUPPORTED_LOCALES } from './locales';

/* One name for each agent, approval and state across Factory: the words its
   naming table retired stay out of every Factory catalog and Settings'
   Factory section, in every locale,
   so a string that brings one back, English left in a translation included,
   fails here. */

const FACTORY_NAMESPACES = ['factory', 'factoryAgents', 'factoryInbox', 'factoryLibrary', 'factorySkills'] as const;

const RETIRED: readonly RegExp[] = [
  /\bRerun\b/,
  /\bStart again\b/i,
  /\bYour sign-off\b/,
  /\bStart work picks\b/,
  /\bStart work[’']s\b/,
  /\bpicked by Start work\b/,
  /\b(your|the) go\b/i,
  /\bRight panel\b/i,
  /\bSide panel\b/i,
  /\bShow details\b/i,
  /\bSplit to the right\b/i,
];

type Catalog = { [key: string]: string | Catalog };

function catalog(locale: string, namespace: string): Catalog {
  return JSON.parse(readFileSync(join(__dirname, 'locales', locale, `${namespace}.json`), 'utf8')) as Catalog;
}

function strings(node: Catalog, prefix = ''): [string, string][] {
  return Object.entries(node).flatMap(([key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    return typeof value === 'string' ? [[path, value] as [string, string]] : strings(value, path);
  });
}

function value(node: Catalog, path: string): string {
  const found = path.split('.').reduce<string | Catalog | undefined>(
    (at, key) => (at && typeof at === 'object' ? at[key] : undefined), node);
  if (typeof found !== 'string') throw new Error(`no string at ${path}`);
  return found;
}

describe('Factory names', () => {
  it.each(SUPPORTED_LOCALES)('%s: no Factory string uses a retired word', locale => {
    const settings = catalog(locale, 'settings').factoryWork;
    if (typeof settings !== 'object') throw new Error('no settings:factoryWork');
    const scanned: [string, Catalog][] = [
      ...FACTORY_NAMESPACES.map(namespace => [`${namespace}:`, catalog(locale, namespace)] as [string, Catalog]),
      ['settings:factoryWork.', settings],
    ];
    const hits = scanned.flatMap(([prefix, node]) => strings(node)
      .filter(([, text]) => RETIRED.some(word => word.test(text)))
      .map(([key, text]) => `${prefix}${key} = ${text}`));
    expect(hits).toEqual([]);
  });

  it.each(SUPPORTED_LOCALES)('%s: each name differs from the name it could be taken for', locale => {
    const factory = catalog(locale, 'factory');
    const inbox = catalog(locale, 'factoryInbox');
    // The first agent's name, apart from the action that starts a work item.
    expect(value(inbox, 'agents.start_work')).not.toBe(value(factory, 'workspace.startWork'));
    expect(value(inbox, 'agents.start_work')).not.toBe(value(factory, 'startBox.title'));
    // Build's step, apart from the first agent.
    expect(value(inbox, 'steps.plan')).not.toBe(value(inbox, 'agents.start_work'));
    // An agent ends; a work item is done.
    expect(value(inbox, 'agentStates.done')).not.toBe(value(inbox, 'state.done'));
    expect(value(catalog(locale, 'factoryAgents'), 'state.ended')).not.toBe(value(inbox, 'state.done'));
  });
});
