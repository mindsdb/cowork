/*
 * A team Git skill source's own text of a Factory skill, for the reader when
 * the team's skill wins a Project. Cowork's Skills library doesn't hold a
 * team source's skills, so this reads Code mode's skill library, as Code's
 * skill modal does: the Project's catalogue (useSkillLibrary, keyed by the
 * SkillScopeContext account) names the source's item, and the item's
 * document (codingApi.skillDocument) holds its SKILL.md.
 */
import { useCallback, useEffect, useState } from 'react';

import { codingApi, type SkillLibraryItem } from '../../code/api';
import { parseSkillContent } from '../../code/skillContent';
import { useSkillLibrary } from '../../code/useSkillLibrary';

/* The team skill to read: a source's skill by its Factory name, as switched
   on for one Project. */
export interface TeamSkill {
  readonly sourceId: string;
  readonly slug: string;
  readonly projectId: string | null;
}

export type TeamSkillDocumentLoad =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly description: string; readonly instructions: string }
  /* The catalogue or the document couldn't be read, or the catalogue holds
     no such skill switched on for the Project. */
  | { readonly status: 'failed' };

export interface TeamSkillDocumentView {
  readonly load: TeamSkillDocumentLoad;
  /* Reads the catalogue and the document again. */
  readonly retry: () => void;
}

/* The source's item the team layer reads for `slug`: a skill switched on for
   the catalogue's Project whose folder carries the name. cowork-server's
   _team_candidate (cowork/coding/skill_layers.py) walks those paths in sorted
   order and takes the first whose SKILL.md claims the name, so this takes
   the first in the same order; it can differ only for a source that holds
   two such folders. */
export function teamSkillItem(items: readonly SkillLibraryItem[], sourceId: string, slug: string): SkillLibraryItem | null {
  const matches = items.filter((item) => (
    item.origin === 'team' && item.source_id === sourceId && item.kind === 'skill' && item.enabled && item.name === slug
  ));
  return matches.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))[0] ?? null;
}

/* One document read's outcome, for the item it read. */
interface DocumentRead {
  readonly itemId: string;
  readonly load: TeamSkillDocumentLoad;
}

/* Reads `team`'s text; null reads nothing and answers loading. */
export function useTeamSkillDocument(team: TeamSkill | null): TeamSkillDocumentView {
  const library = useSkillLibrary(team?.projectId ?? null, { enabled: team !== null });
  const item = team ? teamSkillItem(library.page.items, team.sourceId, team.slug) : null;
  const itemId = item?.id ?? null;
  const description = item?.description ?? '';
  const [reads, setReads] = useState(0);
  const [read, setRead] = useState<DocumentRead | null>(null);

  useEffect(() => {
    if (itemId === null) return undefined;
    let current = true;
    codingApi.skillDocument(itemId).then(
      (document) => {
        if (current) setRead({ itemId, load: { status: 'ready', description, instructions: parseSkillContent(document.content).body } });
      },
      () => { if (current) setRead({ itemId, load: { status: 'failed' } }); },
    );
    return () => { current = false; };
  }, [itemId, description, reads]);

  const { reload } = library;
  const retry = useCallback(() => {
    setRead(null);
    setReads((count) => count + 1);
    /* reload settles its own failure into the catalogue's error, so it never rejects. */
    void reload();
  }, [reload]);

  /* The catalogue keeps its last page through a failed refresh, so an item
     it still holds is read; without one, a catalogue that has settled
     failed or holds no such skill. */
  const load: TeamSkillDocumentLoad = team === null ? { status: 'loading' }
    : itemId === null ? (library.loading ? { status: 'loading' } : { status: 'failed' })
      : read?.itemId === itemId ? read.load : { status: 'loading' };
  return { load, retry };
}
