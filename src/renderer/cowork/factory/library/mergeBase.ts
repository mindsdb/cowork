import { splitLines } from '../../components/markdown/markdownEditorText';
import type { PageVersion } from './pages';
import type { MergeClash } from './threeWayMerge';

/* What the window knows about its own saves and joins that the version list
   may not hold yet. */
export interface KnownVersions {
  /* The versions this window has already merged into the draft. */
  joined: ReadonlySet<number>;
  /* Each version this window saved, and the version it was saved from, or
     null where the window can't tell. */
  ownParents: ReadonlyMap<number, number | null>;
}

/* The chains of the draft and of the newer version, each from its newest
   version back to its oldest: every version that the draft holds, and `newer`
   with the ones it was built on. */
interface VersionChains {
  draft: ReadonlySet<number>;
  newer: ReadonlySet<number>;
}

function versionChains(
  versions: readonly PageVersion[], draftBase: number, newer: PageVersion, known: KnownVersions,
): VersionChains {
  const byVersion = new Map(versions.map(version => [version.version, version]));
  const chainFrom = (starts: readonly (number | null)[]) => {
    const chain = new Set<number>();
    for (const start of starts) {
      for (let at = start; at !== null && !chain.has(at);) {
        chain.add(at);
        const listed = byVersion.get(at);
        at = (listed ? listed.base_version : known.ownParents.get(at)) ?? null;
      }
    }
    return chain;
  };
  return { draft: chainFrom([draftBase, ...known.joined]), newer: new Set([newer.version, ...chainFrom([newer.base_version])]) };
}

/*
 * The version a draft and a newer version both build on, which the merge
 * reads as diff3's base. Each version names the version it was saved from in
 * `base_version`, so the versions form chains back to the page's first one.
 * The walk collects the draft's chain, from the draft's base back through
 * those links, then follows the newer version's chain, from that version
 * itself, to the first version in the draft's chain. So a version the draft
 * holds already is its own base, and merging it again changes nothing.
 *
 * That version is the draft's base when the newer version builds on it. It
 * is an older one when the newer version was saved from a version before the
 * draft's base, such as an agent that read the page before the user's own
 * save landed. diff3 from the draft's base would then read the lines the user
 * saved, which the newer version never held, as lines it removed, and drop
 * them from the draft.
 *
 * A version this window joined counts as part of the draft's chain, with the
 * versions it builds on, since the draft holds its changes. A save has one
 * parent, so no link says that: after the window's save raced version 6 and
 * joined it, a version 8 saved from 6 builds on 6, not on the older version
 * that the save and 6 share.
 *
 * A base_version of null ends a chain. So does a version the list doesn't
 * hold, unless this window saved it and knows from which version, as right
 * after a save whose answer came before the next list. Null when the two
 * chains meet nowhere.
 */
export function mergeBase(
  versions: readonly PageVersion[], draftBase: number, newer: PageVersion, known: KnownVersions,
): number | null {
  const chains = versionChains(versions, draftBase, newer, known);
  return [...chains.newer].find(version => chains.draft.has(version)) ?? null;
}

/*
 * Whether the draft holds a save of the user's that the newer version wasn't
 * built on, so that version lacks its words. The newest one in the draft's
 * chain decides, since it holds the ones before it. The version list names the
 * saves from before the window opened too, and `ownParents` those it may not
 * hold yet.
 */
export function lacksSave(
  versions: readonly PageVersion[], draftBase: number, newer: PageVersion, known: KnownVersions,
): boolean {
  const chains = versionChains(versions, draftBase, newer, known);
  const saves = new Set(known.ownParents.keys());
  for (const { version, actor } of versions) if (actor.kind === 'user') saves.add(version);
  const held = [...chains.draft].filter(version => saves.has(version));
  return held.length > 0 && !chains.newer.has(Math.max(...held));
}

/*
 * The clash that stands for the whole page when mergeBase() finds no version
 * the draft and the newer version both build on: every line of each text,
 * with an empty base. With no common base, any line the newer version lacks
 * may be one the user saved, so no line can join the draft on its own. The
 * draft stays as it is.
 */
export function wholeTextClash(draft: string, theirs: string): MergeClash {
  return {
    draft: { from: 1, to: splitLines(draft).length },
    theirs: { from: 1, to: splitLines(theirs).length },
    base: '',
  };
}
