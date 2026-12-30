import { liveBlocks, needsWordSection } from './blocks';
import { caretRules } from './caretRules';
import { userCaret } from './caretSpan';
import { inlineMarks } from './inlineMarks';
import { lineStyles } from './lineStyles';
import { passageControls } from './passageControls';
import { livePreviewTheme } from './theme';
import { previewLinks, widgetHost, type LivePreview } from './widgetHost';

/* Live preview: the Markdown editor draws its text the way the Library's
   reader shows it, with decorations and widgets only. Marks hide away from
   the user's caret, lines take the reader's sizes, and closed blocks draw as
   widgets that `host` renders. Nothing here changes the text: a click on a
   widget moves the caret into its source, and caretRules keeps a caret out
   of text that doesn't show, and both move the selection only. */
export const livePreview: LivePreview = (host, links) => ({
  base: [widgetHost.of(host), previewLinks.of(links), userCaret],
  drawing: [inlineMarks, lineStyles, needsWordSection, liveBlocks, caretRules, livePreviewTheme, links.readerPageId ? passageControls : []],
});
