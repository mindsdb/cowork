import { splitLines } from '../../components/markdown/markdownEditorText';
import type { PageVersion } from './pages';
import type { MergeClash } from './threeWayMerge';

/*
 * The version a draft and a newer version both build on, which Merge reads
 * as diff3's base. Each version names the version it was saved from in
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
 * A base_version of null ends a chain, and so does a version the list
 * doesn't hold. Null when the two chains meet at no version in the list.
 */
export function mergeBase(versions: readonly PageVersion[], draftBase: number, newer: PageVersion): number | null {
  const byVersion = new Map(versions.map(version => [version.version, version]));
  const savedFrom = (version: number) => byVersion.get(version)?.base_version ?? null;
  const draftChain = new Set<number>();
  for (let at: number | null = draftBase; at !== null && !draftChain.has(at); at = savedFrom(at)) draftChain.add(at);
  /* The versions the newer chain passed, so a list whose links loop ends. */
  const passed = new Set<number>();
  for (let at = newer.base_version; at !== null && !passed.has(at); at = savedFrom(at)) {
    if (draftChain.has(at)) return at;
    passed.add(at);
  }
  return null;
}

/*
 * The clash Merge stops on when mergeBase() finds no version the draft and
 * the newer version both build on: every line of each text. With no common
 * base, any line the newer version lacks may be one the user saved, so no
 * line can join the draft on its own. The clash view shows the two texts
 * side by side, and the draft stays as it is.
 */
export function wholeTextClash(draft: string, theirs: string): MergeClash {
  return { draft: { from: 1, to: splitLines(draft).length }, theirs: { from: 1, to: splitLines(theirs).length } };
}
