import { forwardRef } from 'react';

import MarkdownEditor, { type MarkdownEditorHandle, type MarkdownEditorProps } from './MarkdownEditor';
import { livePreview } from './livePreview';

/* The Markdown editor with the Library's live preview. It sits in a module
   of its own, which LazyLivePreviewEditor loads, so live preview's code and
   its widgets load with the editor, and only for an editor that shows them. */
const LivePreviewEditor = /*@__PURE__*/ forwardRef<MarkdownEditorHandle, Omit<MarkdownEditorProps, 'livePreview'>>(
  function LivePreviewEditor(props, ref) {
    return <MarkdownEditor ref={ref} {...props} livePreview={livePreview} />;
  },
);

export default LivePreviewEditor;
