import { lazy } from 'react';

/* The editor, loaded the first time it renders, so CodeMirror's Markdown and
   HTML languages stay out of the main chunk. Render it inside Suspense; a ref
   reaches the editor's handle once it has loaded. */
const LazyMarkdownEditor = /*@__PURE__*/ lazy(() => import('./MarkdownEditor'));

export default LazyMarkdownEditor;
