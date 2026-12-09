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

export function extractClipboardFiles(clipboardData: DataTransfer | null | undefined): File[];

export const FileDropOverlay: NamedExoticComponent<{ active: boolean; label: string; busy?: boolean; error?: string }>;
