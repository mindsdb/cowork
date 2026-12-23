import { lazy } from 'react';

/* The editor with the Library's live preview, loaded the first time it
   renders, as LazyMarkdownEditor loads the editor, so live preview's code
   stays out of the main chunk. Render it inside Suspense; a ref reaches the
   editor's handle once it has loaded. */
const LazyLivePreviewEditor = /*@__PURE__*/ lazy(() => import('./livePreviewEditor'));

export default LazyLivePreviewEditor;
