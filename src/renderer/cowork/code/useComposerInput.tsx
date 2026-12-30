import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type RefObject } from 'react';
import type { EngineCommand } from './api';
import { useCodePaletteItems, type CodePaletteItem } from './CodeCommandPalette';
import { handleListKey } from './listKeys';

/**
 * What the new-task and reply boxes do alike: the "/" menu, and files that are
 * picked, pasted or dropped.
 */
export function useComposerInput({ prompt, setPrompt, textareaRef, commands, projectId, onChoose, attachFiles }: {
  prompt: string;
  setPrompt: (prompt: string) => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  commands: EngineCommand[];
  projectId?: string | null;
  onChoose: (item: CodePaletteItem) => void;
  attachFiles: (files: FileList | null) => void;
}) {
  const query = /^\/([^\s]*)$/.exec(prompt)?.[1] ?? null;
  const items = useCodePaletteItems({ commands, query, projectId });
  const [index, setIndex] = useState(0);
  const [indexQuery, setIndexQuery] = useState(query);
  if (indexQuery !== query) {
    setIndexQuery(query);
    setIndex(0);
  }
  // The menu's search field may hold the focus, and it goes away with the menu.
  const focusText = () => requestAnimationFrame(() => textareaRef.current?.focus());
  const palette = query == null ? null : {
    items,
    query,
    selectedIndex: Math.min(index, Math.max(0, items.length - 1)),
    onQueryChange: (next: string) => setPrompt(`/${next}`),
    onSelectedIndexChange: setIndex,
    onChoose,
    onDismiss: () => { setPrompt(''); focusText(); },
  };

  const [dragging, setDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // The "+" menu hands focus back to its own button when it closes, so after
  // the file dialog Enter would reopen the menu. Cancel is a native-only event.
  useEffect(() => {
    const input = fileInputRef.current;
    const refocus = () => textareaRef.current?.focus();
    input?.addEventListener('cancel', refocus);
    return () => input?.removeEventListener('cancel', refocus);
  }, [textareaRef]);

  return {
    palette,
    focusText,
    /** Whether the open "/" menu used the key. */
    onPaletteKey: (event: KeyboardEvent) => !!palette && handleListKey(event, {
      count: items.length,
      index: palette.selectedIndex,
      onIndexChange: setIndex,
      onChoose: (chosen) => onChoose(items[chosen]),
      onDismiss: palette.onDismiss,
    }),
    dragging,
    dropProps: {
      onDragEnter: (event: DragEvent) => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        setDragging(true);
      },
      onDragOver: (event: DragEvent) => {
        if (event.dataTransfer.types.includes('Files')) event.preventDefault();
      },
      onDragLeave: (event: DragEvent) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
      },
      onDrop: (event: DragEvent) => {
        event.preventDefault();
        setDragging(false);
        attachFiles(event.dataTransfer.files);
      },
    },
    onPaste: (event: ClipboardEvent) => {
      if (!event.clipboardData.files.length) return;
      event.preventDefault();
      attachFiles(event.clipboardData.files);
    },
    pickFiles: () => fileInputRef.current?.click(),
    fileInput: (
      <input
        ref={fileInputRef}
        className="code-file-input"
        type="file"
        multiple
        tabIndex={-1}
        onChange={(event) => {
          attachFiles(event.target.files);
          event.target.value = '';
          textareaRef.current?.focus();
        }}
      />
    ),
  };
}
