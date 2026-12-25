import { forwardRef } from 'react';

import { blockMenu } from './blockMenu';
import MarkdownEditor, { type MarkdownEditorHandle, type MarkdownEditorProps } from './MarkdownEditor';
import { livePreview } from './livePreview';

/* The Markdown editor with the Library's live preview and its block menu.
   It sits in a module of its own, which LazyLivePreviewEditor loads, so live
   preview's code, its widgets and the menu load with the editor, and only
   for an editor that shows them. Live preview only draws, so the menu, which
   writes the block the user picks, is an extension beside it. */
const LivePreviewEditor = /*@__PURE__*/ forwardRef<MarkdownEditorHandle, Omit<MarkdownEditorProps, 'livePreview'>>(
  function LivePreviewEditor(props, ref) {
    return <MarkdownEditor ref={ref} {...props} livePreview={livePreview} extensions={[...(props.extensions ?? []), blockMenu]} />;
  },
);

export default LivePreviewEditor;
