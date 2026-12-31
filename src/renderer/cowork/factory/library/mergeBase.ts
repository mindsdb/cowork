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

const NOTHING_KNOWN: KnownVersions = { joined: new Set(), ownParents: new Map() };

/*
 * The version a draft and a newer version both build on, which the merge
 * reads as diff3's base. Each version names the version it was saved from in
 * `base_version`, so the versions form chains back to the page's first one.
 * The walk collects the draft's chain, from the draft's base back through
 * those links, then follows the newer version's chain, from the version it
 * was saved from, to the first version in the draft's chain.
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
  versions: readonly PageVersion[], draftBase: number, newer: PageVersion, known: KnownVersions = NOTHING_KNOWN,
): number | null {
  const byVersion = new Map(versions.map(version => [version.version, version]));
  const savedFrom = (version: number) => {
    const listed = byVersion.get(version);
    return (listed ? listed.base_version : known.ownParents.get(version)) ?? null;
  };
  const draftChain = new Set<number>();
  for (const held of [draftBase, ...known.joined]) {
    for (let at: number | null = held; at !== null && !draftChain.has(at); at = savedFrom(at)) draftChain.add(at);
  }
  /* The versions the newer chain passed, so a list whose links loop ends. */
  const passed = new Set<number>();
  for (let at = newer.base_version; at !== null && !passed.has(at); at = savedFrom(at)) {
    if (draftChain.has(at)) return at;
    passed.add(at);
  }
  return null;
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
