/*
 * The ENG-5314 boards' scenario, for the fixtures that draw a skill's layer:
 * the projects auth and billing. The team source factory-skills is switched
 * on for auth and gives it kickoff-ticket. The user's own feature replaces
 * the built-in everywhere, and their own kickoff-ticket is limited to
 * billing. The organization manages security, and every other Factory skill
 * is Built-in. A second team source, engineering-standards, holds three
 * standards: auth has its coding standards and writing register on, and the
 * user has coding standards of their own. The winners and the Project ids are
 * skillLayerFixtures'. The routes answer the skill layer read, the source
 * update read, the user's standards, and Code's skill library and its
 * refresh, as a desktop sidecar on this build's Factory API would. All data
 * is synthetic.
 */
import {
  FACTORY_SKILL_LAYERS_PATH, FACTORY_SKILL_DEPENDENCIES_PATH, FACTORY_STANDARDS_PATH, skillSourceUpdatePath,
  type FactorySkillLayers, type FactorySkillPreview, type FlowAgent, type WorkKind, type SkillLayerAnswer, type SkillLayerState, type SkillLayerWinner, type SkillSourceUpdate,
  type Standard, type StandardKind,
} from '../../shared/factory-contract';
import type { SkillLibraryDocument, SkillLibraryItem, SkillLibraryPage, SkillLibrarySource } from '../cowork/code/api';
import { FACTORY_API_MARKERS, FACTORY_VERSION_PATH } from '../cowork/factory/factoryVersion';
import {
  AGENT_SKILLS, AUTH_PROJECT_ID, BILLING_PROJECT_ID, BUILT_IN, FACTORY_SKILL_SLUGS, KIND_SKILLS, MANAGED, TEAM, YOURS,
} from '../cowork/factory/skills/skillLayerFixtures';

export { AUTH_PROJECT_ID, BILLING_PROJECT_ID };

export const AUTH = { id: AUTH_PROJECT_ID, name: 'auth' } as const;
export const BILLING = { id: BILLING_PROJECT_ID, name: 'billing' } as const;

/* Every Factory skill on its built-in, with `winners` in their place. */
function answer(project: { id: string; name: string } | null, winners: Readonly<Record<string, SkillLayerState>>): SkillLayerAnswer {
  return {
    project_id: project?.id ?? null, project_name: project?.name ?? null, error: null,
    skills: Object.fromEntries(FACTORY_SKILL_SLUGS.map((slug) => [slug, winners[slug] ?? BUILT_IN])),
  };
}

const APPLIED = '3f2a91c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6';
const FETCHED = '8c04d7e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7';

/* factory-skills after the check on open found an update. */
export const FACTORY_SKILLS_SOURCE: SkillLibrarySource = {
  id: 'src_3f9a1c2e', name: 'factory-skills', kind: 'git', repository: 'https://github.com/northwind/factory-skills', branch: 'main',
  current_revision: APPLIED, available_revision: FETCHED, update_available: true, last_checked_at: '2026-12-13T09:00:00Z',
  item_count: 4, enabled_project_count: 1, diff: ' kickoff-ticket/SKILL.md | 5 +++--', error: null,
};

/* engineering-standards, on its fetched revision. */
const STANDARDS_SOURCE: SkillLibrarySource = {
  id: 'src_5e8d2b7a', name: 'engineering-standards', kind: 'git', repository: 'https://github.com/northwind/engineering-standards',
  branch: 'main', current_revision: 'a36aac54d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6', available_revision: 'a36aac54d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6',
  update_available: false, last_checked_at: '2026-12-13T09:00:00Z', item_count: 3, enabled_project_count: 1, diff: '', error: null,
};

/* A team skill from factory-skills, as auth's kickoff-ticket wins, at
   skillLayerFixtures' TEAM version. */
const FROM_FACTORY_SKILLS: SkillLayerWinner = {
  state: 'resolved', layer: 'team', source_id: FACTORY_SKILLS_SOURCE.id, source_name: FACTORY_SKILLS_SOURCE.name,
  version: TEAM.version, replaced: TEAM.replaced,
};

/* A new Project gets the user's own feature and the organization's security. */
const EVERYWHERE = { feature: YOURS, security: MANAGED };

export const SCENARIO_LAYERS: FactorySkillLayers = {
  kinds: KIND_SKILLS,
  agents: AGENT_SKILLS,
  default: answer(null, EVERYWHERE),
  projects: [
    answer(AUTH, { ...EVERYWHERE, 'kickoff-ticket': FROM_FACTORY_SKILLS }),
    answer(BILLING, { ...EVERYWHERE, 'kickoff-ticket': YOURS }),
  ],
};

/* The read's answer for one Project, or with null for every Project. */
function layersFor(projectId: string | null): FactorySkillLayers {
  if (projectId === null) return SCENARIO_LAYERS;
  return { ...SCENARIO_LAYERS, projects: SCENARIO_LAYERS.projects.filter((project) => project.project_id === projectId) };
}

function teamItem(
  name: string, description: string, enabledIn: readonly string[],
  kind: SkillLibraryItem['kind'] = 'skill', path = `${name}/SKILL.md`,
): SkillLibraryItem {
  return {
    id: `${FACTORY_SKILLS_SOURCE.id}:${path}`, kind, name, description, origin: 'team',
    source_id: FACTORY_SKILLS_SOURCE.id, source_name: FACTORY_SKILLS_SOURCE.name, path,
    enabled: enabledIn.length > 0, enabled_project_ids: [...enabledIn],
  };
}

const KICKOFF_DESCRIPTION = 'Build a planned work item in its own worktree, commit as it goes, open the PR, and report what changed.';
export const KICKOFF_ITEM = teamItem('kickoff-ticket', KICKOFF_DESCRIPTION, [AUTH_PROJECT_ID]);
const RELEASE_NOTES_ITEM = teamItem('release-notes', 'Draft the release notes from the merged PRs since the last tag.', []);
/* The source's instructions file and a CI workflow (ENG-5717): Factory's Team
   sources lists the first with its kind, and leaves the workflow out. */
const AGENTS_ITEM = teamItem('AGENTS.md', '', [AUTH_PROJECT_ID], 'instructions', 'AGENTS.md');
const LINT_ITEM = teamItem('lint', '', [], 'workflow', '.github/workflows/lint.yml');

function standardItem(standard: StandardKind, name: string, enabledIn: readonly string[]): SkillLibraryItem {
  const path = `standards/${name}`;
  return {
    id: `${STANDARDS_SOURCE.id}:${path}`, kind: 'standard', standard, name, description: '', origin: 'team',
    source_id: STANDARDS_SOURCE.id, source_name: STANDARDS_SOURCE.name, path,
    enabled: enabledIn.length > 0, enabled_project_ids: [...enabledIn],
  };
}

/* On in auth, but the user's own coding standards are used in its place. */
const CODING_ITEM = standardItem('coding', 'coding-standards.md', [AUTH_PROJECT_ID]);
/* On in auth, and used: the user has no writing register. */
const WRITING_ITEM = standardItem('writing', 'writing-register.md', [AUTH_PROJECT_ID]);
const REVIEW_ITEM = standardItem('review', 'review-rules.md', []);

/* The user's own standard: an imported file's text, or none. */
function ownStandard(kind: StandardKind, file: { name: string; text: string } | null): Standard {
  const text = file?.text ?? '';
  return {
    kind, text, bytes: new TextEncoder().encode(text).length, source: file ? 'imported' : null, source_name: file?.name ?? null,
    version: file ? 1 : null, updated_at: file ? '2026-12-12T09:00:00Z' : null, over_cap_on_disk: false, unreadable_on_disk: false,
  };
}

const OWN_STANDARDS: readonly Standard[] = [
  ownStandard('coding', { name: '_coding-standards.md', text: '# Coding standards\n\nReuse an existing helper before you write one.\n' }),
  ownStandard('writing', null),
  ownStandard('review', null),
];

/* auth's saved switches: kickoff-ticket and AGENTS.md on, release-notes off,
   and two of the three standards on, so each source's own switch shows mixed. */
export const AUTH_SKILL_SOURCES = [
  { source_id: FACTORY_SKILLS_SOURCE.id, enabled_paths: [KICKOFF_ITEM.path, AGENTS_ITEM.path] },
  { source_id: STANDARDS_SOURCE.id, enabled_paths: [CODING_ITEM.path, WRITING_ITEM.path] },
];

export const LIBRARY: SkillLibraryPage = {
  sources: [FACTORY_SKILLS_SOURCE, STANDARDS_SOURCE],
  items: [KICKOFF_ITEM, RELEASE_NOTES_ITEM, AGENTS_ITEM, LINT_ITEM, CODING_ITEM, WRITING_ITEM, REVIEW_ITEM],
};

const KICKOFF_DOCUMENT: SkillLibraryDocument = {
  item: KICKOFF_ITEM, files: [KICKOFF_ITEM.path], selected_path: KICKOFF_ITEM.path,
  content: `---\nname: kickoff-ticket\ndescription: ${KICKOFF_DESCRIPTION}\n---\n## Steps\n\nPicks, Plan, Code, Your sign-off.\n`,
};

const PATCH = [
  'diff --git a/kickoff-ticket/SKILL.md b/kickoff-ticket/SKILL.md',
  'index 3f2a91c..8c04d7e 100644',
  '--- a/kickoff-ticket/SKILL.md',
  '+++ b/kickoff-ticket/SKILL.md',
  '@@ -14,4 +14,5 @@ ## Before you open a PR',
  ' 1. Rebase on the base branch and resolve any conflicts.',
  '-2. Run the unit tests for the files you changed.',
  '-3. Open the PR as a draft.',
  '+2. Run the auth tests with `make test-auth` and fix every failure.',
  '+3. Run the unit tests for the files you changed.',
  '+4. Open the PR as a draft, with the test summary in its body.',
  ' Never push to the base branch.',
  '',
].join('\n');

const SOURCE_UPDATE: SkillSourceUpdate = {
  source_id: FACTORY_SKILLS_SOURCE.id, name: FACTORY_SKILLS_SOURCE.name,
  applied_revision: APPLIED, available_revision: FETCHED, patch: PATCH, truncated: false,
};

/* The body a scenario route answers `url` with, or undefined for a path the
   scenario doesn't serve. The check on open answers the source as it stands,
   so the update stays available. */
export function skillLayerRoute(url: URL): unknown {
  const path = url.pathname;
  if (path === FACTORY_SKILL_DEPENDENCIES_PATH) {
    const projectId = url.searchParams.get('project_id');
    const scope = SCENARIO_LAYERS.projects.find(project => project.project_id === projectId) ?? SCENARIO_LAYERS.default;
    const kind = url.searchParams.get('work_kind') as WorkKind | null;
    const agent = url.searchParams.get('flow_agent') as FlowAgent;
    const roots = [...new Set([...(kind ? [KIND_SKILLS[kind]] : []), AGENT_SKILLS[agent]])];
    return { roots, skills: roots.flatMap(name => {
      const winner = scope.skills[name];
      return winner?.state === 'resolved'
        ? [{ name, layer: winner.layer, source_name: winner.source_name ?? '', version: winner.version, replaced: winner.replaced, requires: [] }] : [];
    }), warnings: [], refusal: null } satisfies FactorySkillPreview;
  }
  if (path.endsWith(FACTORY_VERSION_PATH)) return { factory_api_version: '0123456789ab', factory_api_markers: FACTORY_API_MARKERS };
  if (path.endsWith(FACTORY_SKILL_LAYERS_PATH)) return layersFor(url.searchParams.get('project_id'));
  if (path.endsWith(skillSourceUpdatePath(FACTORY_SKILLS_SOURCE.id))) return SOURCE_UPDATE;
  if (path.endsWith(`/coding/skills/sources/${FACTORY_SKILLS_SOURCE.id}/refresh`)) return FACTORY_SKILLS_SOURCE;
  if (path.endsWith(`/coding/skills/sources/${STANDARDS_SOURCE.id}/refresh`)) return STANDARDS_SOURCE;
  if (path.endsWith(FACTORY_STANDARDS_PATH)) return OWN_STANDARDS;
  if (path.endsWith('/coding/skills/library/content') && url.searchParams.get('itemId') === KICKOFF_ITEM.id) return KICKOFF_DOCUMENT;
  if (path.endsWith('/coding/skills/library')) return LIBRARY;
  return undefined;
}
