import type { DragEvent, NamedExoticComponent } from 'react';

export interface FileDropHandlers {
  onDragEnter: (event: DragEvent) => void;
  onDragOver: (event: DragEvent) => void;
  onDragLeave: (event: DragEvent) => void;
  onDrop: (event: DragEvent) => void;
}

/** Drag OS files onto a zone: spread `dropHandlers` on it. Directories are skipped. */
export function useFileDrop(options?: { onFiles?: (files: File[]) => void; disabled?: boolean }): {
  isDragging: boolean;
  dropHandlers: FileDropHandlers;
};

/** A paste's clipboard files, or a drop's: directories skipped, deduped by name and size. */
export function extractClipboardFiles(clipboardData: DataTransfer | null | undefined): File[];

/** Whether a drag carries files (its `types` include `Files`), not text or an element. */
export function dragHasFiles(event: { dataTransfer?: DataTransfer | null } | null | undefined): boolean;

export const FileDropOverlay: NamedExoticComponent<{ active: boolean; label: string; busy?: boolean; error?: string }>;
