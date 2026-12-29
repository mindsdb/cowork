import type { EditorState, Text } from '@codemirror/state';
import type { Tree } from '@lezer/common';

const pages = /*@__PURE__*/ new WeakMap<Tree, { doc: Text; definitions: readonly LinkDefinition[] }>();

/* A link definition of the page, `[label]: address "title"`. */
export interface LinkDefinition {
  /* Its label in brackets, as foldLabels writes it. */
  label: string;
  url: string;
  text: string;
}

/* The nodes a link definition can sit in. */
const DEFINITION_HOLDERS: ReadonlySet<string> = /*@__PURE__*/ new Set([
  'Document', 'Blockquote', 'BulletList', 'OrderedList', 'ListItem',
]);

/* `text` with its labels as Markdown compares them: any run of blanks and
   line breaks is one space, none stands beside a bracket, and case doesn't
   count. */
function foldLabels(text: string): string {
  return text.replace(/\s+/g, ' ').replace(/\[ | \]/g, edge => edge.trim()).toLowerCase().toUpperCase();
}

/* The page's link definitions, in text order. A footnote's `[^1]: …` can
   parse as one and is left out, since a widget draws no footnotes. */
export function linkDefinitions(state: EditorState, tree: Tree): readonly LinkDefinition[] {
  const cached = pages.get(tree);
  if (cached?.doc === state.doc) return cached.definitions;
  const definitions: LinkDefinition[] = [];
  tree.iterate({
    enter: (ref) => {
      if (ref.name !== 'LinkReference') return DEFINITION_HOLDERS.has(ref.name);
      const label = ref.node.getChild('LinkLabel');
      const url = ref.node.getChild('URL');
      if (!label || !url || state.sliceDoc(label.from, label.from + 2) === '[^') return false;
      const title = ref.node.getChild('LinkTitle');
      const written = [label, url, title].map(part => (part ? state.sliceDoc(part.from, part.to) : ''));
      definitions.push({ label: foldLabels(written[0]), url: written[1], text: `${written[0]}: ${written[1]} ${written[2]}`.trimEnd() });
      return false;
    },
  });
  pages.set(tree, { doc: state.doc, definitions });
  return definitions;
}

/* The definitions whose label `source` holds in brackets, one on each line. */
export function definitionsIn(source: string, definitions: readonly LinkDefinition[]): string {
  const folded = foldLabels(source);
  return definitions.filter(({ label }) => folded.includes(label)).map(({ text }) => text).join('\n');
}

/* Inline references share the blocks' definition list. The first match
   wins, including when the label differs in case or whitespace. */
export function referenceUrl(state: EditorState, tree: Tree, label: string): string | undefined {
  const key = foldLabels(label);
  return linkDefinitions(state, tree).find(entry => entry.label === key)?.url;
}
