import type { Element, Root } from 'hast';
import rehypeSanitize from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import { unified } from 'unified';
import { VFile } from 'vfile';

import type { NeedsYourWordOptions } from './needsYourWord';
import { normalizeMathDelimiters, readerPlugins, remarkHtmlComments, sanitizeSchema } from './readerPipeline';

/* The reader's tree up to the point where it assigns source lines, passage
   labels and heading ids. The notes renderer adds KaTeX after this step. */
export function readerProcessor(options?: NeedsYourWordOptions) {
  return unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkMath, { singleDollarTextMath: false })
    .use(remarkHtmlComments)
    .use(remarkRehype, { allowDangerousHtml: true })
    .use(rehypeSanitize, sanitizeSchema)
    .use(readerPlugins(options));
}

export interface PagePassage {
  label: string;
  heading?: string;
}

/* Read only on a copy or a heading visit. The outline's abbreviated labels
   and a widget's fragment of the page cannot supply document-wide ids. */
export function pagePassages(text: string, options?: NeedsYourWordOptions): ReadonlyMap<number, PagePassage> {
  const file = new VFile({ value: normalizeMathDelimiters(text, { keepLines: true }) });
  const processor = readerProcessor(options);
  const tree = processor.runSync(processor.parse(file), file);
  const passages = new Map<number, PagePassage>();
  function walk(parent: Root | Element) {
    for (const node of parent.children) {
      if (node.type !== 'element') continue;
      const { dataLine, dataHeadingLabel, id } = node.properties;
      if (typeof dataLine === 'number') {
        if (typeof dataHeadingLabel === 'string' && typeof id === 'string') {
          passages.set(dataLine, { label: dataHeadingLabel, heading: id });
        } else if (!passages.has(dataLine)) {
          passages.set(dataLine, { label: String((node.data as { passageLabel?: string } | undefined)?.passageLabel ?? '') });
        }
      }
      walk(node);
    }
  }
  walk(tree);
  return passages;
}
