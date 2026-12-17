import { useLayoutEffect, useRef, useState, type ClipboardEvent, type DragEvent, type RefObject } from 'react';
import { dragHasFiles } from '../../lib/useFileDrop';
import {
  droppedImageFiles, imageLink, imageRefusalText, imageWords, overImageLimit, pastedImageFiles, storeProjectImage, type TransferImages,
} from '../library/imageIntake';
import { PendingPastes, REFUSAL_HOLD_MS } from '../library/pageImagePaste';

/*
 * Images the user pastes or drops into the Start box's text. Each image is
 * stored in the box's project Library folder (storeProjectImage), and its
 * Markdown link goes on a line of its own where the caret was at the paste
 * or the drop. The server's work item title skips lines that hold only image
 * links, and the link resolves from the work item's note page.
 */

/* Whether a paste's files are all images by their type, the only paste the
   box takes, by the same rule as a Library page's editor (pastesOnlyImages
   in pageImagePaste.ts). A Finder copy of any other file, alone or beside an
   image, goes on to the text field's own paste, which writes the files'
   names. */
export function pastesOnlyImages(found: TransferImages): found is Extract<TransferImages, { kind: 'images' }> {
  return found.kind === 'images' && found.others.length === 0
    && found.images.every(file => file.type.startsWith('image/'));
}

/* Where `pos` in `before` sits in `after`, when one edit made `after` of
   `before`. The edit is the text between the longest common start and end of
   the two. A place before or at the edit's start stays, so a link lands
   before what the user typed at its place, and a place after the edit moves
   with the text after it. A place inside text the edit replaced is gone:
   null. */
export function mapThroughEdit(pos: number, before: string, after: string): number | null {
  const shorter = Math.min(before.length, after.length);
  let start = 0;
  while (start < shorter && before[start] === after[start]) start++;
  let end = 0;
  while (end < shorter - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
  if (pos <= start) return pos;
  if (pos >= before.length - end) return pos + after.length - before.length;
  return null;
}

/* A link written into `text` at `at` on a line of its own: a line break goes
   before it unless a line starts at `at`, and after it unless a line ends
   there. */
export interface PlacedLink {
  text: string;
  /* The place right after the link, where the next link of the same paste goes. */
  end: number;
  /* How many characters went in at `at`. */
  added: number;
}

export function placeLink(text: string, at: number, link: string): PlacedLink {
  const before = at > 0 && text[at - 1] !== '\n' ? '\n' : '';
  const after = at < text.length && text[at] !== '\n' ? '\n' : '';
  return {
    text: text.slice(0, at) + before + link + after + text.slice(at),
    end: at + before.length + link.length,
    added: before.length + link.length + after.length,
  };
}

/* The links of `links` that `text` still holds. */
export function linkedImages(text: string, links: readonly string[] | undefined): string[] {
  return (links ?? []).filter(link => text.includes(link));
}

/* `text` without the links of `links`. A line that held nothing else goes
   with them, and any other line keeps the rest of its text. */
export function withoutImageLinks(text: string, links: readonly string[]): string {
  const lines = text.split('\n').flatMap(line => {
    let rest = line;
    for (const link of links) rest = rest.split(link).join('');
    return rest !== line && rest.trim() === '' ? [] : [rest];
  });
  return lines.join('\n');
}

/* What the box holds as an upload returns. `sent`: Start sent its request,
   so nothing more goes into the text. */
export interface ImageTarget {
  projectId: string | null;
  text: string;
  sent: boolean;
}

export interface StartImageOptions {
  /* The box's text field, whose caret places a paste and a drop. */
  field: RefObject<HTMLTextAreaElement | null>;
  /* The box as it is now, read at the paste and again as each upload returns. */
  target: () => ImageTarget;
  /* A paste over a selection takes the selected text away once an image of
     it uploads, as any paste does. `replacesText`: the selection was the
     whole text. */
  onReplace: (text: string, replacesText: boolean) => void;
  /* A stored image's link went into the text, which is now `text`. */
  onLink: (text: string, link: string) => void;
}

/* A refused image's line. `held`: it came after its paste, so it stays
   through the user's edits until REFUSAL_HOLD_MS after `shown`, as a Library
   page's editor keeps such a line, and a user who kept typing during the
   upload still sees it. */
interface Refusal {
  id: number;
  text: string;
  held: boolean;
  shown: number;
}

export interface StartImages {
  /* An image is on its way, so Start waits. */
  saving: boolean;
  refusals: readonly { id: number; text: string }[];
  onPaste: (event: ClipboardEvent<HTMLTextAreaElement>) => void;
  onDragOver: (event: DragEvent<HTMLTextAreaElement>) => void;
  onDrop: (event: DragEvent<HTMLTextAreaElement>) => void;
  /* The user edited the text from `before` to `after`: each waiting link's
     place moves with the edit, and the refusals that aren't held clear. */
  edited: (before: string, after: string) => void;
  /* The box changed project, sent its request, or cleared its draft: no
     upload still on its way writes its link, and the refusals clear. */
  dropUploads: () => void;
}

let nextRefusal = 0;

/* Takes the Start box's image pastes and drops. Uploads run one paste or
   drop at a time, in the order they came (PendingPastes), so two at one
   place link in that order. As each upload returns, its link goes in only
   while the box is mounted, on the same project, unsent, and not cleared
   since the paste. A paste's place follows the user's edits; once an edit
   replaced the text around it, the link goes at the caret. */
export function useStartImages(options: StartImageOptions): StartImages {
  const latest = useRef(options);
  useLayoutEffect(() => { latest.current = options; });
  const [pending, setPending] = useState(0);
  const [refusals, setRefusals] = useState<readonly Refusal[]>([]);
  /* Counts the drops of every upload on its way: an upload from an earlier
     count writes nothing. */
  const epoch = useRef(0);
  const mounted = useRef(true);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  /* The uploads of the current count, which a drop of them replaces, so a
     paste after a change of project never waits for one it dropped. */
  const pastes = useRef(new PendingPastes());
  /* The place each paste's next link goes, by paste, or null once an edit
     took that place away. */
  const places = useRef(new Map<number, number | null>());
  /* The caret a link moved, which goes back on the field once React wrote
     the new text, as writing a field's value puts the caret at its end. */
  const caret = useRef<{ start: number; end: number } | null>(null);
  useLayoutEffect(() => {
    const field = options.field.current;
    const moved = caret.current;
    caret.current = null;
    if (field && moved && document.activeElement === field) field.setSelectionRange(moved.start, moved.end);
  });
  const nextPaste = useRef(0);

  function refuse(texts: readonly string[], held: boolean) {
    const shown = Date.now();
    setRefusals(current => [...current, ...texts.map(text => ({ id: nextRefusal++, text, held, shown }))]);
  }

  function live(since: number, projectId: string): boolean {
    const target = latest.current.target();
    return mounted.current && since === epoch.current && target.projectId === projectId && !target.sent;
  }

  /* Writes the stored image's link at the paste's place, or at the caret
     once that place is gone, and moves the places and the caret after it. */
  function writeLink(paste: number, link: string) {
    const { text } = latest.current.target();
    const field = latest.current.field.current;
    const place = places.current.get(paste);
    const at = place !== null && place !== undefined && place <= text.length ? place : Math.min(field?.selectionStart ?? text.length, text.length);
    const placed = placeLink(text, at, link);
    for (const [other, pos] of places.current) {
      if (pos !== null && pos >= at) places.current.set(other, pos + placed.added);
    }
    places.current.set(paste, placed.end);
    if (field && document.activeElement === field) {
      const shift = (pos: number) => (pos >= at ? pos + placed.added : pos);
      caret.current = { start: shift(field.selectionStart), end: shift(field.selectionEnd) };
    }
    latest.current.onLink(placed.text, link);
  }

  async function upload(paste: number, since: number, projectId: string, files: readonly File[]): Promise<void> {
    try {
      for (const file of files) {
        if (!live(since, projectId)) return;
        const result = await storeProjectImage(projectId, file);
        if (!live(since, projectId)) return;
        if (result.ok) writeLink(paste, imageLink(file.name, result.link));
        else refuse([imageRefusalText(result, file, imageWords())], true);
      }
    } finally {
      places.current.delete(paste);
      if (since === epoch.current && mounted.current) setPending(count => count - 1);
    }
  }

  /* Starts a paste's or a drop's images at [from, to). An image over the
     Library's limit is refused here and never sent, and files beside the
     images that are no image are refused in one line. */
  function take(found: Extract<TransferImages, { kind: 'images' }>, from: number, to: number, projectId: string) {
    const words = imageWords();
    const sent = found.images.filter(file => !overImageLimit(file));
    const refused = found.images.filter(overImageLimit).map(file => words.tooLarge(file.size));
    if (found.others.length > 0) refused.push(words.unsupported);
    if (sent.length > 0 && from < to) {
      const { text } = latest.current.target();
      latest.current.onReplace(text.slice(0, from) + text.slice(to), from === 0 && to === text.length);
    }
    refuse(refused, false);
    if (sent.length === 0) return;
    const paste = nextPaste.current++;
    const since = epoch.current;
    places.current.set(paste, from);
    setPending(count => count + 1);
    pastes.current.add(() => upload(paste, since, projectId, sent));
  }

  /* The project an image is stored in: the box's, while it takes images. */
  function takingProject(): string | null {
    const target = latest.current.target();
    return target.sent ? null : target.projectId;
  }

  return {
    saving: pending > 0,
    refusals,
    onPaste(event) {
      const projectId = takingProject();
      if (!projectId) return;
      const found = pastedImageFiles(event.clipboardData);
      if (!pastesOnlyImages(found)) return;
      event.preventDefault();
      setRefusals([]);
      const field = event.currentTarget;
      take(found, field.selectionStart, field.selectionEnd, projectId);
    },
    onDragOver(event) {
      if (!takingProject() || !dragHasFiles(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
    },
    onDrop(event) {
      const projectId = takingProject();
      if (!projectId) return;
      const found = droppedImageFiles(event.dataTransfer);
      if (found.kind === 'none') return;
      event.preventDefault();
      event.stopPropagation();
      setRefusals([]);
      if (found.kind === 'notImages') refuse([imageWords().unsupported], false);
      else {
        const at = event.currentTarget.selectionStart;
        take(found, at, at, projectId);
      }
    },
    edited(before, after) {
      for (const [paste, pos] of places.current) {
        places.current.set(paste, pos === null ? null : mapThroughEdit(pos, before, after));
      }
      const now = Date.now();
      setRefusals(current => {
        const kept = current.filter(refusal => refusal.held && now - refusal.shown < REFUSAL_HOLD_MS);
        return kept.length === current.length ? current : kept;
      });
    },
    dropUploads() {
      epoch.current++;
      pastes.current = new PendingPastes();
      places.current.clear();
      setPending(0);
      setRefusals([]);
    },
  };
}
