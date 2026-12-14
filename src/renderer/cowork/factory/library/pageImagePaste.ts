import { Annotation, Prec, StateEffect, StateField, type EditorState, type Extension, type Range } from '@codemirror/state';
import { Decoration, EditorView, WidgetType } from '@codemirror/view';
import { LIBRARY_MAX_FILE_BYTES } from '../../../../shared/factory-contract';
import { extractClipboardFiles } from '../../lib/useFileDrop';
import { formatMegabytes } from './sourcePages';
import './page-image-paste.css';

/* What the page made of one pasted image. `ok`: the Library stored it, and
   `link` is the link the page writes to it, relative to the page's folder.
   `too_large`: it is over LIBRARY_MAX_FILE_BYTES. `unsupported`: it is no
   PNG, JPEG, GIF or WebP. `failed`: any other failure, which `reason` names
   in the user's words, or null when nothing named it. */
export type PageImageUploadResult =
  | { ok: true; link: string }
  | { ok: false; refusal: 'too_large' | 'unsupported' }
  | { ok: false; refusal: 'failed'; reason: string | null };

/* The words the editor shows around a pasted image, in the user's language. */
export interface PageImagePhrases {
  /* Shows where the image goes while it uploads. */
  saving: string;
  /* The refusal of an image over LIBRARY_MAX_FILE_BYTES, which names its size in bytes. */
  tooLarge(size: number): string;
  /* The refusal of an image the Library can't store as a PNG, JPEG, GIF or WebP. */
  unsupported: string;
  /* Any other failure, with its reason, or null when nothing named one. */
  failed(reason: string | null): string;
  /* The block under a stored image's link: its clipboard name and its size in bytes. */
  pasted(name: string, size: number): string;
}

export interface PageImagePasteOptions {
  /* Stores one image. A rejection reads as a failure with no reason. */
  upload: (file: File) => Promise<PageImageUploadResult>;
  /* The words, read at each paste, so a paste after a change of language
     shows the new ones. */
  phrases: () => PageImagePhrases;
}

/* A size in bytes as the editor names it: kilobytes under one megabyte,
   megabytes from one, both counted in 1024s. */
export interface ImageSize {
  unit: 'kilobytes' | 'megabytes';
  /* The amount in that unit, with at most one decimal, in the locale's digits. */
  value: string;
}

const KILOBYTE = 1024;
const MEGABYTE = 1024 * 1024;

export function imageSize(bytes: number, locale: string): ImageSize {
  const megabytes = bytes >= MEGABYTE;
  return { unit: megabytes ? 'megabytes' : 'kilobytes', value: formatMegabytes(bytes, megabytes ? MEGABYTE : KILOBYTE, locale) };
}

/* The alt text of an image's Markdown link: its clipboard name without the
   extension, with each backslash and square bracket escaped, so the name
   can't end the alt text or escape what follows, and each line break as a
   space, since a link's text holds no blank line. A name with nothing left
   is "image". */
export function imageAltText(name: string): string {
  const stem = name.replace(/\.[^.]*$/, '');
  if (stem.trim() === '') return 'image';
  return stem.replace(/\r\n|[\r\n\u2028\u2029]/g, ' ').replace(/[\\[\]]/g, '\\$&');
}

/* What the editor draws for a paste. `saving`: one mark per paste while any
   of its images is on its way, at the place its next link goes, with `linked`
   once a link of the paste is in the text, so the next one starts on a line
   of its own. `refused`: a red line under the line of the paste. `pasted`:
   the block under a stored image's link, which `from` and `to` hold. */
type ImageMark =
  | { kind: 'saving'; paste: number; at: number; linked: boolean; text: string }
  | { kind: 'refused'; at: number; text: string }
  | { kind: 'pasted'; from: number; to: number; text: string };

/* A paste begins: its saving mark, if any image of it uploads, and a refused
   mark for each image over the limit. */
const pasteStarted = StateEffect.define<readonly ImageMark[]>();
/* One image of the paste was refused. */
const imageRefused = StateEffect.define<{ paste: number; text: string }>();
/* One image's link went in at [from, to), in the transaction's new text. */
const imageLinked = StateEffect.define<{ paste: number; from: number; to: number; text: string }>();
/* Every image of the paste is done. */
const pasteEnded = StateEffect.define<number>();
/* Marks the transaction that writes a link, which keeps the refused lines. */
const ownLink = Annotation.define<true>();

function savingMark(marks: readonly ImageMark[], paste: number) {
  return marks.find((mark): mark is Extract<ImageMark, { kind: 'saving' }> => mark.kind === 'saving' && mark.paste === paste);
}

const imageMarks = StateField.define<readonly ImageMark[]>({
  create: () => [],
  update(marks, tr) {
    let next = marks;
    if (tr.docChanged) {
      /* Text typed at a mark goes after it, so a link lands before what the
         user typed after the paste. A stored image's block goes with its
         link's text. Any change but a link's own clears the refused lines. */
      const own = tr.annotation(ownLink) === true;
      next = next.flatMap((mark): ImageMark[] => {
        if (mark.kind === 'refused') return own ? [{ ...mark, at: tr.changes.mapPos(mark.at, -1) }] : [];
        if (mark.kind === 'saving') return [{ ...mark, at: tr.changes.mapPos(mark.at, -1) }];
        const from = tr.changes.mapPos(mark.from, 1);
        const to = tr.changes.mapPos(mark.to, -1);
        return from < to ? [{ ...mark, from, to }] : [];
      });
    }
    for (const effect of tr.effects) {
      if (effect.is(pasteStarted)) next = [...next.filter(mark => mark.kind !== 'refused'), ...effect.value];
      else if (effect.is(imageRefused)) {
        const saving = savingMark(next, effect.value.paste);
        if (saving) next = [...next, { kind: 'refused', at: saving.at, text: effect.value.text }];
      } else if (effect.is(imageLinked)) {
        const { paste, from, to, text } = effect.value;
        next = [
          ...next.map(mark => (mark.kind === 'saving' && mark.paste === paste ? { ...mark, at: to, linked: true } : mark)),
          { kind: 'pasted', from, to, text },
        ];
      } else if (effect.is(pasteEnded)) {
        next = next.filter(mark => mark.kind !== 'saving' || mark.paste !== effect.value);
      }
    }
    return next;
  },
});

class SavingWidget extends WidgetType {
  constructor(readonly text: string) { super(); }
  eq(other: SavingWidget) { return other.text === this.text; }
  toDOM() {
    const element = document.createElement('span');
    element.className = 'cm-page-image-saving';
    element.setAttribute('role', 'status');
    element.textContent = this.text;
    return element;
  }
}

class LineWidget extends WidgetType {
  constructor(readonly kind: 'refused' | 'pasted', readonly text: string) { super(); }
  eq(other: LineWidget) { return other.kind === this.kind && other.text === this.text; }
  toDOM() {
    const element = document.createElement('div');
    element.className = this.kind === 'refused' ? 'cm-page-image-refused' : 'cm-page-image-pasted';
    if (this.kind === 'refused') element.setAttribute('role', 'alert');
    element.textContent = this.text;
    return element;
  }
}

/* The saving mark sits inline at its place, before the caret there. The
   refused lines and the stored images' blocks sit under their line. */
function imageDecorations(state: EditorState) {
  const ranges: Range<Decoration>[] = [];
  for (const mark of state.field(imageMarks)) {
    if (mark.kind === 'saving') {
      ranges.push(Decoration.widget({ widget: new SavingWidget(mark.text), side: -1 }).range(mark.at));
    } else {
      const lineEnd = state.doc.lineAt(mark.kind === 'pasted' ? mark.from : mark.at).to;
      ranges.push(Decoration.widget({ widget: new LineWidget(mark.kind, mark.text), block: true, side: 1 }).range(lineEnd));
    }
  }
  return Decoration.set(ranges, true);
}

/* The red line of a refused image. */
function refusalText(
  result: Exclude<PageImageUploadResult, { ok: true }>, file: File, phrases: PageImagePhrases,
): string {
  switch (result.refusal) {
    case 'too_large': return phrases.tooLarge(file.size);
    case 'unsupported': return phrases.unsupported;
    case 'failed': return phrases.failed(result.reason);
  }
}

let nextPaste = 0;

/* Uploads the paste's images one at a time, in clipboard order, and writes
   each stored image's link where the paste was, each after the one before it
   on a line of its own. Every outcome lands in the editor, and a rejected
   upload reads as a failure, so the returned promise never rejects. */
async function pasteImages(view: EditorView, files: readonly File[], options: PageImagePasteOptions): Promise<void> {
  /* The sidecar refuses a file over LIBRARY_MAX_FILE_BYTES with 413, so a
     larger one is refused here and never sent. */
  const phrases = options.phrases();
  const paste = nextPaste++;
  const sent = files.filter(file => file.size <= LIBRARY_MAX_FILE_BYTES);
  const marks: ImageMark[] = sent.length > 0
    ? [{ kind: 'saving', paste, at: view.state.selection.main.head, linked: false, text: phrases.saving }]
    : [];
  for (const file of files) {
    if (file.size > LIBRARY_MAX_FILE_BYTES) {
      marks.push({ kind: 'refused', at: view.state.selection.main.head, text: phrases.tooLarge(file.size) });
    }
  }
  view.dispatch({ effects: pasteStarted.of(marks) });
  for (const file of sent) {
    let result: PageImageUploadResult;
    try {
      result = await options.upload(file);
    } catch {
      result = { ok: false, refusal: 'failed', reason: null };
    }
    if (!result.ok) {
      view.dispatch({ effects: imageRefused.of({ paste, text: refusalText(result, file, phrases) }) });
      continue;
    }
    const saving = savingMark(view.state.field(imageMarks), paste);
    if (!saving) continue;
    const before = saving.linked ? view.state.lineBreak : '';
    const link = `![${imageAltText(file.name)}](${result.link})`;
    view.dispatch({
      changes: { from: saving.at, insert: before + link },
      effects: imageLinked.of({
        paste, from: saving.at + before.length, to: saving.at + before.length + link.length,
        text: phrases.pasted(file.name, file.size),
      }),
      annotations: ownLink.of(true),
      userEvent: 'input.paste',
    });
  }
  view.dispatch({ effects: pasteEnded.of(paste) });
}

/* Takes a paste that carries one or more image files, in an editable
   editor, before the Markdown editor's own paste handler, even when the
   clipboard also holds the image's HTML, as a browser's image copy does.
   Each image uploads, shows "Saving image" where the paste was, and its
   Markdown link goes there once the Library stored it, with a block under
   the link's line that names the image. A refused image writes nothing and
   shows its reason in a red line, which the next change to the text or the
   next paste clears. Any other paste goes on to the editor's handlers. */
export function pageImagePaste(options: PageImagePasteOptions): Extension {
  return [
    imageMarks,
    EditorView.decorations.compute([imageMarks], imageDecorations),
    Prec.high(EditorView.domEventHandlers({
      paste(event, view) {
        if (view.state.readOnly) return false;
        const images = extractClipboardFiles(event.clipboardData).filter(file => file.type.startsWith('image/'));
        if (images.length === 0) return false;
        event.preventDefault();
        void pasteImages(view, images, options);
        return true;
      },
    })),
  ];
}
