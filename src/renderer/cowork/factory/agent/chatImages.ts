/*
 * How a hosted Claude Code or Codex agent's Chat box takes an image the user
 * pastes or drops: it stores the image in the project's Library
 * (imageIntake.ts) and adds the image's quoted path to the box's text
 * (shellQuoted in terminalImages.ts), with a space after it. Send then types
 * the text through desktop main's send queue, which writes each such path as
 * a paste (withImagePathsPasted in terminal-typing.ts), where Claude Code and
 * Codex attach it.
 *
 * A paste whose files are all images by their type (pastesOnlyImages) stops
 * before the box's own paste; any other paste goes on to it. A drop with an
 * image stores its images and refuses the files beside them as unsupported,
 * a drop of files with no image refuses them, and a drag of text goes on as
 * before. An image over LIBRARY_MAX_FILE_BYTES is refused at once. The rest
 * upload one at a time, in order, while the box's line says "Saving image…"
 * and Send waits. A path with a control character is refused, as the
 * Terminal refuses it.
 */
import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from 'react';
import { sharedTranslator } from '../../../lib/i18n';
import { dragHasFiles } from '../../lib/useFileDrop';
import {
  droppedImageFiles, imageRefusalText, imageWords, overImageLimit, pastedImageFiles, pastesOnlyImages, storeProjectImage,
} from '../library/imageIntake';
import { holdsControlCharacter, shellQuoted, type TerminalImageLine } from './terminalImages';

const agentWords = sharedTranslator('factoryAgents');

/* What the box's handlers and line read from the hook. */
export interface ChatImages {
  readonly onPasteCapture: (event: ClipboardEvent) => void;
  readonly onDragOverCapture: (event: DragEvent) => void;
  readonly onDropCapture: (event: DragEvent) => void;
  /* An upload on its way, or why an image wasn't added; null for none. */
  readonly line: TerminalImageLine | null;
  /* Whether an upload runs, so Send waits. */
  readonly saving: boolean;
}

/* `projectId` names the project whose Library stores the images, or null
   while the page doesn't know it, when the box takes no image. `insert`
   adds a path's text to the box. */
export function useChatImages(projectId: string | null, insert: (text: string) => void): ChatImages {
  const [line, setLine] = useState<TerminalImageLine | null>(null);
  const [saving, setSaving] = useState(false);
  /* Read at each upload's end, so the newest box gets the path. */
  const insertRef = useRef(insert);
  useEffect(() => { insertRef.current = insert; }, [insert]);
  /* Each paste or drop uploads after the ones before it, so paths go in
     in the order the images came. */
  const turn = useRef<Promise<void>>(Promise.resolve());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const refuse = (reasons: readonly string[]) => setLine(reasons.length > 0 ? { kind: 'refused', text: reasons.join(' ') } : null);

  const take = (project: string, images: readonly File[], others: readonly File[]) => {
    const words = imageWords();
    const reasons: string[] = others.length > 0 ? [words.unsupported] : [];
    const sent = images.filter((file) => {
      if (!overImageLimit(file)) return true;
      reasons.push(words.tooLarge(file.size));
      return false;
    });
    if (sent.length === 0) {
      refuse(reasons);
      return;
    }
    setLine({ kind: 'saving', text: words.saving });
    setSaving(true);
    const upload = async () => {
      for (const file of sent) {
        const result = await storeProjectImage(project, file);
        if (!mounted.current) return;
        if (!result.ok) reasons.push(imageRefusalText(result, file, words));
        else if (holdsControlCharacter(result.absolutePath)) reasons.push(agentWords('terminalImage.pathRefused'));
        else insertRef.current(shellQuoted(result.absolutePath) + ' ');
      }
      setSaving(false);
      refuse(reasons);
    };
    turn.current = turn.current.then(upload, upload);
  };

  return {
    line,
    saving,
    onPasteCapture(event) {
      if (projectId === null) return;
      const found = pastedImageFiles(event.clipboardData);
      if (!pastesOnlyImages(found)) return;
      event.preventDefault();
      event.stopPropagation();
      take(projectId, found.images, []);
    },
    onDragOverCapture(event) {
      if (projectId === null || !dragHasFiles(event.nativeEvent)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
    },
    onDropCapture(event) {
      if (projectId === null) return;
      const found = droppedImageFiles(event.dataTransfer);
      if (found.kind === 'none') return;
      event.preventDefault();
      event.stopPropagation();
      if (found.kind === 'notImages') refuse([imageWords().unsupported]);
      else take(projectId, found.images, found.others);
    },
  };
}
