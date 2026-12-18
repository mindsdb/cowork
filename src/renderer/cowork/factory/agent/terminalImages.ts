/*
 * How an agent's Terminal takes an image the user pastes or drops: it stores
 * the image in the project's Library (imageIntake.ts) and pastes the image's
 * path into the agent's prompt, where Claude Code and Codex attach it.
 *
 * - A paste, on macOS only: Cmd+V reaches the window's paste there
 *   (terminalKeyAction), and a paste whose files are all images by their
 *   type (pastesOnlyImages) stops before xterm sees it. Otherwise xterm would
 *   send an empty bracketed paste, which makes Claude Code read the
 *   clipboard itself and attach a second copy. Any other paste, text or a
 *   Finder copy of a PDF, goes on to xterm as before, and Windows and Linux
 *   keep their paste as it is. A paste lands in the pane that holds focus,
 *   so in a split only the focused pane takes it.
 * - A drop, on every platform: a drop with an image stores its images and
 *   refuses the files beside them as unsupported, a drop of files with no
 *   image refuses them, and a drag of text goes on as before. A drop moves
 *   focus into the Terminal, so in a split its pane passes the path on.
 *
 * Each image over LIBRARY_MAX_FILE_BYTES is refused at once. The rest upload
 * one at a time, in order, while the Terminal's line says "Saving image…".
 * After each upload the Terminal checks again that its view is still open,
 * that the agent still runs and takes input, and that the program has
 * bracketed paste on (`term.modes.bracketedPasteMode`), as Claude Code and
 * Codex have at their prompt. With the agent stopped the line says so; with
 * its input closed or bracketed paste off, as in a shell, a startup screen
 * or a permission prompt, nothing is typed and the line says the agent isn't
 * at its prompt. A path with a control character is refused. Otherwise the
 * path goes in shell-quoted, in single quotes, with a space after it so the
 * next image's path stays apart, through xterm's own paste, which brackets
 * it. Nothing ever sends Enter or a line break: the user submits.
 *
 * The paste is marked as Cowork's (TerminalDraft.expectPaste), so the
 * submitted line holds the path as a pasted span and never as typed words.
 */
import type { Terminal } from '@xterm/xterm';
import { sharedTranslator } from '../../../lib/i18n';
import { dragHasFiles } from '../../lib/useFileDrop';
import {
  droppedImageFiles, imageRefusalText, imageWords, overImageLimit, pastedImageFiles, pastesOnlyImages, storeProjectImage,
} from '../library/imageIntake';

/* What the Terminal's image line shows: an upload on its way, or why an
   image wasn't added. */
export interface TerminalImageLine {
  readonly kind: 'saving' | 'refused';
  readonly text: string;
}

/* Whether the agent takes input now: `open`; `stopped` once its process
   ended; `closed` while its Terminal sends none of the user's keys, read-only
   or with keys off. */
export type TerminalInputState = 'open' | 'stopped' | 'closed';

/* What the intake reads from its Terminal at each paste, drop and upload. */
export interface TerminalImageTarget {
  /* The project whose Library stores the images, or null while the page
     doesn't know it; the Terminal then takes no image. */
  projectId(): string | null;
  input(): TerminalInputState;
  /* Marks the next data xterm sends as Cowork's paste of `text`
     (TerminalDraft.expectPaste), and forgets the mark after it. */
  expectPaste(text: string): void;
  forgetPaste(): void;
  /* Shows the line, or clears it. */
  show(line: TerminalImageLine | null): void;
}

/* C0, DEL and C1, which a path pasted into the prompt must not carry. */
// eslint-disable-next-line no-control-regex -- the control characters are the point
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f-\u009f]/;

/* Whether `path` holds a character a path typed into the agent's prompt
   must not carry (CONTROL_CHARACTER). */
export function holdsControlCharacter(path: string): boolean {
  return CONTROL_CHARACTER.test(path);
}

const agentWords = sharedTranslator('factoryAgents');

/* `path` as one shell word in single quotes, each `'` in it as `'\''`. */
export function shellQuoted(path: string): string {
  return "'" + path.replaceAll("'", "'\\''") + "'";
}

/* Why the path of a stored image can't go in now, or null when it can. */
function typingRefusal(term: Terminal, target: TerminalImageTarget, path: string): string | null {
  const input = target.input();
  if (input === 'stopped') return imageWords().agentGone;
  if (input === 'closed' || !term.modes.bracketedPasteMode) return imageWords().notAtPrompt;
  if (holdsControlCharacter(path)) return agentWords('terminalImage.pathRefused');
  return null;
}

/* Watches the Terminal's container for pastes (with `mac`) and drops of
   images, and returns its cleanup. */
export function watchTerminalImages(term: Terminal, root: HTMLElement, target: TerminalImageTarget, mac: boolean): () => void {
  let disposed = false;
  let line: TerminalImageLine | null = null;
  /* Each paste or drop uploads after the ones before it, so paths go in
     in the order the images came. */
  let turn: Promise<void> = Promise.resolve();
  const show = (next: TerminalImageLine | null) => {
    line = next;
    target.show(next);
  };
  const refuse = (reasons: readonly string[]) => show(reasons.length > 0 ? { kind: 'refused', text: reasons.join(' ') } : null);

  /* Types the stored image's path, or answers why it didn't. */
  const typePath = (path: string): string | null => {
    const refused = typingRefusal(term, target, path);
    if (refused !== null) return refused;
    const text = shellQuoted(path) + ' ';
    target.expectPaste(text);
    try {
      term.paste(text);
    } finally {
      target.forgetPaste();
    }
    return null;
  };

  const take = (projectId: string, images: readonly File[], others: readonly File[]) => {
    const words = imageWords();
    const reasons: string[] = others.length > 0 ? [words.unsupported] : [];
    const sent = images.filter((file) => {
      if (!overImageLimit(file)) return true;
      reasons.push(words.tooLarge(file.size));
      return false;
    });
    /* An agent that can't take the path now gets no upload either. */
    const now = sent.length > 0 ? typingRefusal(term, target, '') : null;
    if (sent.length === 0 || now !== null) {
      refuse(now === null ? reasons : [...reasons, now]);
      return;
    }
    show({ kind: 'saving', text: words.saving });
    const upload = async () => {
      for (const file of sent) {
        const result = await storeProjectImage(projectId, file);
        if (disposed) return;
        if (!result.ok) {
          reasons.push(imageRefusalText(result, file, words));
          continue;
        }
        const refused = typePath(result.absolutePath);
        if (refused !== null) {
          reasons.push(refused);
          break;
        }
      }
      refuse(reasons);
    };
    turn = turn.then(upload, upload);
  };

  const onPaste = (event: ClipboardEvent) => {
    const projectId = target.projectId();
    if (!mac || projectId === null) return;
    const found = pastedImageFiles(event.clipboardData);
    if (!pastesOnlyImages(found)) return;
    event.preventDefault();
    event.stopPropagation();
    take(projectId, found.images, []);
  };
  const onDragOver = (event: DragEvent) => {
    if (target.projectId() === null || !dragHasFiles(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  };
  const onDrop = (event: DragEvent) => {
    const projectId = target.projectId();
    if (projectId === null) return;
    const found = droppedImageFiles(event.dataTransfer);
    if (found.kind === 'none') return;
    event.preventDefault();
    event.stopPropagation();
    term.focus();
    if (found.kind === 'notImages') refuse([imageWords().unsupported]);
    else take(projectId, found.images, found.others);
  };
  /* The user's next key clears a refusal; an upload's line stays. */
  const keys = term.onKey(() => {
    if (line?.kind === 'refused') show(null);
  });
  root.addEventListener('paste', onPaste, true);
  root.addEventListener('dragover', onDragOver, true);
  root.addEventListener('drop', onDrop, true);
  return () => {
    disposed = true;
    keys.dispose();
    root.removeEventListener('paste', onPaste, true);
    root.removeEventListener('dragover', onDragOver, true);
    root.removeEventListener('drop', onDrop, true);
  };
}
