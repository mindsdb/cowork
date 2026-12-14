import { invertedEffects } from '@codemirror/commands';
import {
  Annotation, Prec, StateEffect, StateField, Transaction, type ChangeDesc, type EditorState, type Extension,
  type Range, type TransactionSpec,
} from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType } from '@codemirror/view';
import { LIBRARY_MAX_FILE_BYTES } from '../../../../shared/factory-contract';
import { isWebAddress, selectionInCode } from '../../components/markdown/markdownCommands';
import { extractClipboardFiles } from '../../lib/useFileDrop';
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
  /* The refusal of a paste inside code, which uploads nothing. */
  inCode: string;
  /* The block under a stored image's link: its clipboard name and its size in bytes. */
  pasted(name: string, size: number): string;
}

/*
 * The pastes of one edit that are still on their way, oldest first. Their
 * images upload one paste at a time, in the order they were pasted, so two
 * pastes at one place link in that order. A save that must carry their
 * links, and anything that replaces the editor's text, runs after() them.
 */
export class PendingPastes {
  private readonly running = new Set<Promise<void>>();

  /* Runs `paste` once every paste before it has ended, at once when none is
     on its way, and holds it here until it ends. */
  add(paste: () => Promise<void>): void {
    const before = [...this.running].at(-1);
    const run = before ? before.then(paste, paste) : paste();
    this.running.add(run);
    const forget = () => { this.running.delete(run); };
    run.then(forget, forget);
  }

  /* Whether a paste is on its way. */
  pending(): boolean {
    return this.running.size > 0;
  }

  /* Runs `next` once no paste is on its way: at once when none is, else
     after the last one ends, a paste that starts meanwhile included. */
  after<T>(next: () => T | PromiseLike<T>): Promise<T> {
    if (this.running.size === 0) return Promise.resolve(next());
    return Promise.allSettled([...this.running]).then(() => this.after(next));
  }
}

export interface PageImagePasteOptions {
  /* Stores one image. A rejection reads as a failure with no reason. */
  upload: (file: File) => Promise<PageImageUploadResult>;
  /* The words, read at each paste, so a paste after a change of language
     shows the new ones. */
  phrases: () => PageImagePhrases;
  /* Holds each paste of the edit until its last link is in the text. */
  pastes: PendingPastes;
  /* Called with the whole text when a link goes in after the editor's view
     closed, as when the page closes during an upload: the text the view
     closed with, with the link. The view's change listener runs no more by
     then, and the page's closing save waits for the pastes, so it sends
     this text. */
  closedText: (text: string) => void;
}

/* A size in bytes as the editor names it: whole kilobytes under one
   megabyte, at least 1, and megabytes with at most one decimal once the
   kilobytes round to 1024, both counted in 1024s. */
export interface ImageSize {
  unit: 'kilobytes' | 'megabytes';
  /* The amount in that unit, in the locale's digits. */
  value: string;
}

const KILOBYTE = 1024;
const MEGABYTE = 1024 * 1024;

/* `rounding` is `up` for a refused image's size, so a size over the limit
   never reads as the limit itself. */
export function imageSize(bytes: number, locale: string, rounding: 'nearest' | 'up' = 'nearest'): ImageSize {
  const round = rounding === 'up' ? Math.ceil : Math.round;
  const kilobytes = Math.max(1, round(bytes / KILOBYTE));
  const format = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format;
  if (kilobytes < 1024) return { unit: 'kilobytes', value: format(kilobytes) };
  return { unit: 'megabytes', value: format(round(bytes * 10 / MEGABYTE) / 10) };
}

/* The alt text of an image's Markdown link: its clipboard name without the
   extension, with each backslash, square bracket, backtick, angle bracket
   and inline mark that pairs up (`*`, `_`, `~`, `$`) escaped, so the name
   can't end the alt text, escape what follows, or open a code span, a tag
   or emphasis that runs into the next link. Each line break reads as a
   space, since a link's text holds no blank line. A name with nothing left
   is "image". */
export function imageAltText(name: string): string {
  const stem = name.replace(/\.[^.]*$/, '');
  if (stem.trim() === '') return 'image';
  return stem.replace(/\r\n|[\r\n\u2028\u2029]/g, ' ').replace(/[\\[\]`<>*_~$]/g, '\\$&');
}

/* Whether the clipboard holds text the editor's own paste keeps beside its
   images, so the paste goes to the editor's handlers: `text/plain` with a
   line that names neither a file nor the `src` of an <img> in the HTML, or
   `text/html` with text outside its <img> elements, as a spreadsheet's copy
   of its cells holds beside a picture of them. Finder's copy of a file adds
   the file's name as text, and Firefox's copy of an image adds the image's
   address, which its HTML's <img> also holds. Safari's copy of an image adds
   only the image's web address as text, with no HTML. A browser's image copy
   otherwise holds only an <img>. The HTML is parsed in a document that never joins the
   page, so nothing in it loads or runs. */
function clipboardHoldsText(data: DataTransfer, files: readonly File[]): boolean {
  const html = data.getData('text/html');
  const body = html.trim() === '' ? null : new DOMParser().parseFromString(html, 'text/html').body;
  const names = new Set(files.map(file => file.name));
  for (const img of body?.querySelectorAll('img') ?? []) {
    const src = img.getAttribute('src')?.trim();
    if (src) names.add(src);
  }
  const lines = data.getData('text/plain').split(/\r\n|[\r\n]/).map(line => line.trim()).filter(line => line !== '');
  if (!body && files.length === 1 && lines.length === 1 && isWebAddress(lines[0])) return false;
  if (lines.some(line => !names.has(line))) return true;
  if (!body) return false;
  for (const hidden of body.querySelectorAll('script, style, template')) hidden.remove();
  return (body.textContent ?? '').trim() !== '';
}

/* What the editor draws for a paste. `saving`: one mark per paste while any
   of its images is on its way, at the place its next link goes, with `linked`
   once a link is right before that place, so the next one starts on a line
   of its own. `refused`: a red line under the line of the paste, which
   `held` keeps through the user's changes for a while (see
   REFUSAL_HOLD_MS). `pasted`: the block under a stored image's link, which
   `from` and `to` hold. */
type ImageMark =
  | { kind: 'saving'; paste: number; at: number; linked: boolean; text: string }
  | { kind: 'refused'; id: number; at: number; text: string; held: boolean }
  | { kind: 'pasted'; from: number; to: number; text: string };

/* A mark's place after `changes`: the saving and refused marks stay before
   text inserted at them, and a stored image's block keeps to its link's
   text, so it goes when that text goes, even when a change writes other
   text in exactly its place. */
function mapMark(mark: ImageMark, changes: ChangeDesc): ImageMark | null {
  if (mark.kind !== 'pasted') return { ...mark, at: changes.mapPos(mark.at, -1) };
  let deleted = false;
  changes.iterChangedRanges((fromA, toA) => { deleted ||= fromA <= mark.from && toA >= mark.to; });
  const from = changes.mapPos(mark.from, 1);
  const to = changes.mapPos(mark.to, -1);
  return !deleted && from < to ? { ...mark, from, to } : null;
}

/* Whether `changes` take away text on both sides of `pos`, or text that
   starts or ends at it, as a whole-text swap does. */
function replacesAround(changes: ChangeDesc, pos: number): boolean {
  let replaced = false;
  changes.iterChangedRanges((fromA, toA) => { replaced ||= fromA < toA && fromA <= pos && pos <= toA; });
  return replaced;
}

/* A stored image's link at [from, to) and its block's words. */
interface LinkRange {
  from: number;
  to: number;
  text: string;
}

function mapLink(link: LinkRange, changes: ChangeDesc): LinkRange | undefined {
  const mapped = mapMark({ kind: 'pasted', ...link }, changes);
  return mapped?.kind === 'pasted' ? { from: mapped.from, to: mapped.to, text: mapped.text } : undefined;
}

/* A paste begins: its saving mark, if any image of it uploads, and a refused
   mark for each image it refused at once. */
const pasteStarted = StateEffect.define<readonly ImageMark[]>({
  map: (marks, changes) => marks.flatMap(mark => mapMark(mark, changes) ?? []),
});
/* One image of the paste was refused after the paste: its red line `id`. */
const imageRefused = StateEffect.define<{ paste: number; id: number; text: string }>();
/* The red line `id` has shown long enough for the next change to clear it. */
const refusalReleased = StateEffect.define<number>();
/* One image's link went in at [from, to), in the transaction's new text. */
const imageLinked = StateEffect.define<LinkRange & { paste: number }>({
  map: (value, changes) => {
    const mapped = mapLink(value, changes);
    return mapped && { ...mapped, paste: value.paste };
  },
});
/* A stored image's link is back at [from, to), as undo or redo brings it. */
const linkRestored = StateEffect.define<LinkRange>({ map: mapLink });
/* Every image of the paste is done. */
const pasteEnded = StateEffect.define<number>();
/* Marks the transaction that writes a link, which keeps the refused lines. */
const ownLink = Annotation.define<true>();

/* How long a refusal that arrives after its paste shows before a change
   clears it, so a user who kept typing during the upload sees it. */
export const REFUSAL_HOLD_MS = 5000;

let nextRefusal = 0;

function refusedMark(at: number, text: string, held: boolean): ImageMark {
  return { kind: 'refused', id: nextRefusal++, at, text, held };
}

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
         link's text. A change of the user's clears the refused lines that
         aren't held. A link's own change keeps them, and a paste waiting at
         the place the link goes in moves past it, so its own links follow
         on a line of their own. A change with no user event, such as a
         merge's replaceText, swaps the whole text in one change and so
         takes every link's text away. A block it takes away goes to its
         link's text in the new text, which the link's uuid4 file name
         keeps unique, and goes for good when the new text lacks it. Such a
         change ends a refused line, held or not, whose place it replaces,
         since the line it sat under is gone. */
      const own = tr.annotation(ownLink) === true;
      const noUserEvent = tr.annotation(Transaction.userEvent) === undefined;
      let newText: string | undefined;
      next = next.flatMap((mark): ImageMark[] => {
        if (mark.kind === 'refused' && !own && !mark.held) return [];
        if (mark.kind === 'refused' && noUserEvent && replacesAround(tr.changes, mark.at)) return [];
        if (mark.kind === 'saving' && own) {
          const after = tr.changes.mapPos(mark.at, 1);
          return [{ ...mark, at: after, linked: mark.linked || after !== tr.changes.mapPos(mark.at, -1) }];
        }
        const mapped = mapMark(mark, tr.changes);
        if (mapped) return [mapped];
        if (mark.kind !== 'pasted' || !noUserEvent) return [];
        const link = tr.startState.doc.sliceString(mark.from, mark.to);
        newText ??= tr.newDoc.sliceString(0);
        const from = newText.indexOf(link);
        return from < 0 ? [] : [{ ...mark, from, to: from + link.length }];
      });
    }
    for (const effect of tr.effects) {
      if (effect.is(pasteStarted)) next = [...next.filter(mark => mark.kind !== 'refused'), ...effect.value];
      else if (effect.is(imageRefused)) {
        const saving = savingMark(next, effect.value.paste);
        if (saving) next = [...next, { kind: 'refused', id: effect.value.id, at: saving.at, text: effect.value.text, held: true }];
      } else if (effect.is(refusalReleased)) {
        next = next.map(mark => (mark.kind === 'refused' && mark.id === effect.value ? { ...mark, held: false } : mark));
      } else if (effect.is(imageLinked)) {
        const { paste, from, to, text } = effect.value;
        next = [
          ...next.map(mark => (mark.kind === 'saving' && mark.paste === paste ? { ...mark, at: to, linked: true } : mark)),
          { kind: 'pasted', from, to, text },
        ];
      } else if (effect.is(linkRestored)) {
        next = [...next, { kind: 'pasted', ...effect.value }];
      } else if (effect.is(pasteEnded)) {
        next = next.filter(mark => mark.kind !== 'saving' || mark.paste !== effect.value);
      }
    }
    return next;
  },
});

/* Undo and redo bring a stored image's block back with its link's text: a
   change that removes a link's whole text, the undo of the link's paste
   among them, gives its inverse the block back. */
const restoreLinks = invertedEffects.of(tr => {
  if (!tr.docChanged) return [];
  return (tr.startState.field(imageMarks, false) ?? []).flatMap(mark => (
    mark.kind === 'pasted' && mapMark(mark, tr.changes) === null
      ? [linkRestored.of({ from: mark.from, to: mark.to, text: mark.text })] : []));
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

/* The saving mark sits inline at its place, before the caret there, and
   pastes waiting at one place show it once. The refused lines and the
   stored images' blocks sit under their line. */
function imageDecorations(state: EditorState) {
  const ranges: Range<Decoration>[] = [];
  const saving = new Set<number>();
  for (const mark of state.field(imageMarks)) {
    if (mark.kind === 'saving') {
      if (saving.has(mark.at)) continue;
      saving.add(mark.at);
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

/* One editor view's side of its pastes. Once the view closes, no image
   still waiting is sent, and a link on its way goes into the text the view
   closed with, which closedText() hands to the page. A closed view gets no
   dispatch. */
class PasteTarget {
  /* The editor's state once its view closed, with each link that went in since. */
  private closedState: EditorState | null = null;

  constructor(private readonly view: EditorView, private readonly closedText: (text: string) => void) {}

  get closed(): boolean {
    return this.closedState !== null;
  }

  get state(): EditorState {
    return this.closedState ?? this.view.state;
  }

  dispatch(spec: TransactionSpec): void {
    if (this.closedState === null) {
      this.view.dispatch(spec);
      return;
    }
    const tr = this.closedState.update(spec);
    this.closedState = tr.state;
    if (tr.docChanged) this.closedText(tr.state.sliceDoc());
  }

  destroy(): void {
    this.closedState = this.view.state;
  }
}

let nextPaste = 0;

/* Uploads one paste's images one at a time, in clipboard order, and writes
   each stored image's link where the paste was, each after the one before it
   on a line of its own. The caret at that place moves past each link. Every
   outcome lands in the editor, and a rejected upload reads as a failure, so
   the returned promise never rejects. */
async function uploadImages(
  target: PasteTarget, paste: number, files: readonly File[], phrases: PageImagePhrases, options: PageImagePasteOptions,
): Promise<void> {
  for (const file of files) {
    if (target.closed) break;
    let result: PageImageUploadResult;
    try {
      result = await options.upload(file);
    } catch {
      result = { ok: false, refusal: 'failed', reason: null };
    }
    if (!result.ok) {
      const id = nextRefusal++;
      target.dispatch({ effects: imageRefused.of({ paste, id, text: refusalText(result, file, phrases) }) });
      setTimeout(() => {
        if (!target.closed) target.dispatch({ effects: refusalReleased.of(id) });
      }, REFUSAL_HOLD_MS);
      continue;
    }
    const { state } = target;
    const saving = savingMark(state.field(imageMarks), paste);
    if (!saving) continue;
    const before = saving.linked ? state.lineBreak : '';
    const link = `![${imageAltText(file.name)}](${result.link})`;
    const changes = state.changes({ from: saving.at, insert: before + link });
    target.dispatch({
      changes,
      selection: state.selection.map(changes, 1),
      effects: imageLinked.of({
        paste, from: saving.at + before.length, to: saving.at + before.length + link.length,
        text: phrases.pasted(file.name, file.size),
      }),
      annotations: ownLink.of(true),
      userEvent: 'input.paste',
    });
  }
  target.dispatch({ effects: pasteEnded.of(paste) });
}

/* Starts a paste of image files at the selection. An image over
   LIBRARY_MAX_FILE_BYTES, which the sidecar refuses with 413, is refused
   here and never sent. A paste over a selection replaces it once an image of
   it is sent, as any other paste does, and a paste whose every image is
   refused changes no text. The rest uploads once the pastes before it end. */
function pasteImages(target: PasteTarget, files: readonly File[], options: PageImagePasteOptions): void {
  const phrases = options.phrases();
  const paste = nextPaste++;
  const { from, to } = target.state.selection.main;
  const sent = files.filter(file => file.size <= LIBRARY_MAX_FILE_BYTES);
  const marks: ImageMark[] = sent.length > 0
    ? [{ kind: 'saving', paste, at: from, linked: false, text: phrases.saving }]
    : [];
  for (const file of files) {
    if (file.size > LIBRARY_MAX_FILE_BYTES) marks.push(refusedMark(from, phrases.tooLarge(file.size), false));
  }
  const effects = pasteStarted.of(marks);
  target.dispatch(sent.length > 0 && from < to ? { changes: { from, to }, effects, userEvent: 'input.paste' } : { effects });
  if (sent.length > 0) options.pastes.add(() => uploadImages(target, paste, sent, phrases, options));
}

/* Takes a paste that carries only image files, in an editable editor,
   before the Markdown editor's own paste handler, even when the clipboard
   also holds the image's HTML, as a browser's image copy does. A paste that
   carries text beside its images, as a spreadsheet's cells do, or a file
   that is no image, as a Finder copy of a screenshot and a PDF does, goes
   on to the editor's handlers, as does any other paste. Each image
   uploads, shows "Saving image" where the paste was, and its Markdown link
   goes there once the Library stored it, with a block under the link's line
   that names the image. A refused image writes nothing and shows its reason
   in a red line, which the next paste clears, and the next change too, once
   a refusal that came after the paste has shown for REFUSAL_HOLD_MS. A
   paste into code uploads nothing and says so in a red line, since a link
   there would read as code. */
export function pageImagePaste(options: PageImagePasteOptions): Extension {
  const targets = ViewPlugin.define(view => new PasteTarget(view, options.closedText));
  return [
    imageMarks,
    restoreLinks,
    targets,
    EditorView.decorations.compute([imageMarks], imageDecorations),
    Prec.high(EditorView.domEventHandlers({
      paste(event, view) {
        const data = event.clipboardData;
        if (!data || view.state.readOnly) return false;
        const files = extractClipboardFiles(data);
        if (files.length === 0 || files.some(file => !file.type.startsWith('image/'))
          || clipboardHoldsText(data, files)) return false;
        const target = view.plugin(targets);
        if (!target) return false;
        event.preventDefault();
        if (selectionInCode(view.state)) {
          const at = view.state.selection.main.from;
          view.dispatch({ effects: pasteStarted.of([refusedMark(at, options.phrases().inCode, false)]) });
        } else {
          pasteImages(target, files, options);
        }
        return true;
      },
    })),
  ];
}
