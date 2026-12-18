/*
 * The Skills page's team groups for one Project: one group for each team
 * source bound to the Project, with that source's team skills switched on
 * there. The library page (Code mode's skill library read) gives the
 * sources and the items, each item with the Projects it is switched on in.
 * The Project's own bindings (CodeProject.skill_sources) keep a source
 * whose clone is gone, which lists no items, on the page with its error.
 * Where the person's adapted copy of a team skill is the one a Code task in
 * the Project loads, the library lists that copy in the team skill's place,
 * under an `adapted:` id, with the team's item in its `supersedes`
 * (cowork-server's SkillLibraryService.catalog). The group keeps that team
 * skill, with the copy beside it.
 */
import type { ProjectSkillSource, SkillLibraryItem, SkillLibraryPage, SkillLibrarySource } from '../code/api';

/* One team skill of a group. */
export interface TeamSkillEntry {
  readonly item: SkillLibraryItem;
  /* The person's adapted copy that a Code task in the Project loads in the
     team skill's place, whose `path` is its name in their skills; null
     while the team's skill is the one in effect. */
  readonly adaptedCopy: SkillLibraryItem | null;
}

export interface TeamSkillGroup {
  readonly source: SkillLibrarySource;
  /* The source's team skills (kind `skill`) switched on for the Project,
     by name. Empty for a source whose clone is gone. */
  readonly entries: readonly TeamSkillEntry[];
}

function byName(a: TeamSkillEntry, b: TeamSkillEntry): number {
  return a.item.name.localeCompare(b.item.name);
}

/* Every team item the page lists: each one in effect, and each one an
   adapted copy holds in its `supersedes`, with that copy. */
function teamEntries(page: SkillLibraryPage): TeamSkillEntry[] {
  return page.items
    .flatMap((item): TeamSkillEntry[] => [
      { item, adaptedCopy: null },
      ...(item.supersedes ?? []).map((held) => ({ item: held, adaptedCopy: item })),
    ])
    .filter(({ item }) => item.origin === 'team');
}

/* Whether the Project switches on any of the source's items. A binding
   with no paths left is no binding: the Project settings drop it. */
function bound(bindings: readonly ProjectSkillSource[], sourceId: string): boolean {
  return bindings.some((binding) => binding.source_id === sourceId && binding.enabled_paths.length > 0);
}

/* The groups in the library page's source order. A source shows when it
   gives the Project at least one team skill, or when the Project binds it
   and its clone can't be read. `bindings` is null while the Project's own
   read hasn't answered, or when it failed; the items alone then decide. */
export function teamSkillGroups(
  page: SkillLibraryPage, bindings: readonly ProjectSkillSource[] | null, projectId: string,
): TeamSkillGroup[] {
  const team = teamEntries(page);
  return page.sources.flatMap((source) => {
    const entries = team
      .filter(({ item }) => (
        item.source_id === source.id && item.kind === 'skill' && item.enabled_project_ids.includes(projectId)
      ))
      .sort(byName);
    if (entries.length > 0) return [{ source, entries }];
    return source.error && bindings !== null && bound(bindings, source.id) ? [{ source, entries }] : [];
  });
}

/* Whether a team skill matches the page's search: its name, its
   description or its source's name. `query` is already lowercased. */
export function teamSkillMatches(item: SkillLibraryItem, query: string): boolean {
  if (!query) return true;
  return [item.name, item.description, item.source_name].some((text) => text?.toLowerCase().includes(query));
}

/* The groups with only the rows that match `query`. While a search runs, a
   group with no matching row is left out, as an error-only group is. */
export function searchTeamSkillGroups(groups: readonly TeamSkillGroup[], query: string): TeamSkillGroup[] {
  if (!query) return [...groups];
  return groups.flatMap((group) => {
    const entries = group.entries.filter(({ item }) => teamSkillMatches(item, query));
    return entries.length > 0 ? [{ ...group, entries }] : [];
  });
}

/* The number of team skill rows the groups hold. */
export function teamSkillCount(groups: readonly TeamSkillGroup[]): number {
  return groups.reduce((count, group) => count + group.entries.length, 0);
}
