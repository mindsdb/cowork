import { execFileSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { defaultPreferences, groups, libraryKinds, pageGroup, type PageKind } from './pages';

const expectedTabs = {
  findings: 'findings', security: 'findings', architecture: 'findings',
  plan: 'plans', design: 'plans',
  answer: 'answers', explainer: 'answers', how_to: 'answers',
  readme: 'projectNotes', context: 'projectNotes', state: 'projectNotes', log: 'projectNotes',
  learned: 'projectNotes', bill_of_materials: 'projectNotes',
  source: 'sources', image: 'images', user_story: undefined, resume: undefined,
} satisfies Record<PageKind, keyof typeof libraryKinds | undefined>;

it('puts each Library kind in its designated tab and hides the User story and the resume card', () => {
  for (const kind of Object.keys(expectedTabs) as PageKind[]) {
    expect(pageGroup(kind)).toBe(expectedTabs[kind]);
  }
});

// The paired contract test supplies the sidecar that will serve these pages:
// FACTORY_SIDECAR_CHECKOUT names a cowork-server checkout.
const sidecar = process.env.FACTORY_SIDECAR_CHECKOUT;
it.skipIf(!sidecar)('matches the paired sidecar’s page kinds, Library tabs and saved filter defaults', () => {
  const schema = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c',
    'import json; from cowork.factory.library_contracts import LibraryPreferences, PageListItem; ' +
    'print(json.dumps({"kinds": PageListItem.model_json_schema()["properties"]["kind"]["enum"], ' +
    '"tabs": LibraryPreferences.model_json_schema()["properties"]["kind_tab"]["enum"], ' +
    '"preferences": LibraryPreferences().model_dump()}))',
  ], { encoding: 'utf8', timeout: 25_000 });
  const listedAndHidden = [...Object.values(libraryKinds).flat(), 'user_story', 'resume'];
  const contract = JSON.parse(schema);
  expect(listedAndHidden.sort()).toEqual(contract.kinds.sort());
  expect(['all', ...groups].sort()).toEqual(contract.tabs.sort());
  expect(defaultPreferences).toEqual(contract.preferences);
}, 30_000);
