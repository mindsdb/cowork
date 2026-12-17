/*
 * The Skills page's team groups for one Project: one group for each team
 * source bound to the Project, with that source's team skills switched on
 * there. The library page (Code mode's skill library read) gives the
 * sources and the items, each item with the Projects it is switched on in.
 * The Project's own bindings (CodeProject.skill_sources) keep a source
 * whose clone is gone, which lists no items, on the page with its error.
 */
import type { ProjectSkillSource, SkillLibraryItem, SkillLibraryPage, SkillLibrarySource } from '../code/api';

export interface TeamSkillGroup {
  readonly source: SkillLibrarySource;
  /* The source's team skills (kind `skill`) switched on for the Project,
     by name. Empty for a source whose clone is gone. */
  readonly items: readonly SkillLibraryItem[];
}

function byName(a: SkillLibraryItem, b: SkillLibraryItem): number {
  return a.name.localeCompare(b.name);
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
  return page.sources.flatMap((source) => {
    const items = page.items
      .filter((item) => (
        item.origin === 'team' && item.source_id === source.id && item.kind === 'skill'
        && item.enabled_project_ids.includes(projectId)
      ))
      .sort(byName);
    if (items.length > 0) return [{ source, items }];
    return source.error && bindings !== null && bound(bindings, source.id) ? [{ source, items }] : [];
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
    const items = group.items.filter((item) => teamSkillMatches(item, query));
    return items.length > 0 ? [{ ...group, items }] : [];
  });
}

/* The number of team skill rows the groups hold. */
export function teamSkillCount(groups: readonly TeamSkillGroup[]): number {
  return groups.reduce((count, group) => count + group.items.length, 0);
}
