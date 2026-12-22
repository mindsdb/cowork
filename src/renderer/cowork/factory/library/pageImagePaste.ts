import { invertedEffects } from '@codemirror/commands';
import { syntaxTree } from '@codemirror/language';
import {
  Annotation, Prec, StateEffect, StateField, Transaction, type ChangeDesc, type EditorState, type Extension,
  type Range, type TransactionSpec,
} from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType } from '@codemirror/view';
import { inCodeAt, selectionInCode } from '../../components/markdown/markdownCommands';
import { dragHasFiles } from '../../lib/useFileDrop';
import {
  droppedImageFiles, imageLink, imageRefusalText, overImageLimit, pastedImageFiles, pastesOnlyImages, type ImageAction, type ImagePhrases,
  type PageImageUploadResult, type TransferImages,
} from './imageIntake';
import './page-image-paste.css';

/*
 * The pastes and drops of one edit that are still on their way, oldest
 * first. Their images upload one paste or drop at a time, in the order they
 * came, so two at one place link in that order. A save that must carry
 * their links, and anything that replaces the editor's text, runs after()
 * them.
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
  /* The words of a paste or of a drop, read at each one, so one after a
     change of language shows the new ones. */
  phrases: (action: ImageAction) => ImagePhrases;
  /* Holds each paste of the edit until its last link is in the text. */
  pastes: PendingPastes;
  /* Called with the whole text when a link goes in after the editor's view
     closed, as when the page closes during an upload: the text the view
     closed with, with the link. The view's change listener runs no more by
     then, and the page's closing save waits for the pastes, so it sends
     this text. */
  closedText: (text: string) => void;
}

/* What the editor draws for a paste. `saving`: one mark per paste while any
   of its images is on its way, at the place its next link goes, with `linked`
   once a link is right before that place, so the next one starts on a line
   of its own. `lead` and `trail` go before and after the paste's first link
   only, as a drop on a drawn block's edge sets them (dropPlace). `refused`: a red line under the line of the paste, which
   `held` keeps through the user's changes for a while (see
   REFUSAL_HOLD_MS). `pasted`: the block under a stored image's link, which
   `from` and `to` hold. */
type ImageMark =
  | { kind: 'saving'; paste: number; at: number; linked: boolean; lead: string; trail: string; text: string }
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

/* Uploads one paste's or drop's images one at a time, in the transfer's
   order, and writes each stored image's link where the paste was, each after the one before it
   on a line of its own. The caret at that place moves past each link. Every
   outcome lands in the editor, and a rejected upload reads as a failure, so
   the returned promise never rejects. */
async function uploadImages(
  target: PasteTarget, paste: number, files: readonly File[], phrases: ImagePhrases, options: PageImagePasteOptions,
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
      target.dispatch({ effects: imageRefused.of({ paste, id, text: imageRefusalText(result, file, phrases) }) });
      setTimeout(() => {
        if (!target.closed) target.dispatch({ effects: refusalReleased.of(id) });
      }, REFUSAL_HOLD_MS);
      continue;
    }
    const { state } = target;
    const saving = savingMark(state.field(imageMarks), paste);
    if (!saving) continue;
    const before = saving.linked ? state.lineBreak : saving.lead;
    const after = saving.linked ? '' : saving.trail;
    const link = imageLink(file.name, result.link);
    const changes = state.changes({ from: saving.at, insert: before + link + after });
    target.dispatch({
      changes,
      selection: state.selection.map(changes, 1),
      effects: imageLinked.of({
        paste, from: saving.at + before.length, to: saving.at + before.length + link.length,
        text: phrases.stored(file.name, file.size),
      }),
      annotations: ownLink.of(true),
      userEvent: 'input.paste',
    });
  }
  target.dispatch({ effects: pasteEnded.of(paste) });
}

/* Where a paste or a drop puts its images: the text it replaces, which a
   drop leaves empty, whether that place is inside code, and the text that
   goes before and after its first link, which only a drop on a drawn
   block's edge sets (dropPlace). */
interface ImagePlace {
  from: number;
  to: number;
  inCode: boolean;
  lead: string;
  trail: string;
}

/* Starts a paste or a drop of image files at `place`. An image over
   LIBRARY_MAX_FILE_BYTES, which the sidecar refuses with 413, is refused
   here and never sent, and the files beside the images that are no image
   are refused in one line. A paste over a selection replaces it once an
   image of it is sent, as any other paste does, and a paste whose every
   image is refused changes no text. The rest uploads once the pastes and
   drops before it end. */
function pasteImages(
  target: PasteTarget, found: Extract<TransferImages, { kind: 'images' }>, place: ImagePlace, phrases: ImagePhrases,
  options: PageImagePasteOptions,
): void {
  const paste = nextPaste++;
  const { from, to } = place;
  const sent = found.images.filter(file => !overImageLimit(file));
  const marks: ImageMark[] = sent.length > 0
    ? [{ kind: 'saving', paste, at: from, linked: false, lead: place.lead, trail: place.trail, text: phrases.saving }]
    : [];
  for (const file of found.images) {
    if (overImageLimit(file)) marks.push(refusedMark(from, phrases.tooLarge(file.size), false));
  }
  if (found.others.length > 0) marks.push(refusedMark(from, phrases.unsupported, false));
  const effects = pasteStarted.of(marks);
  target.dispatch(sent.length > 0 && from < to ? { changes: { from, to }, effects, userEvent: 'input.paste' } : { effects });
  if (sent.length > 0) options.pastes.add(() => uploadImages(target, paste, sent, phrases, options));
}

/* The range of a block that a decoration draws in place of whole lines, such
   as live preview's table, diagram or front matter, when `pos` is its first
   line's start or its last line's end. Null when no drawn block has an edge
   at `pos`, as when the block shows its source. */
function drawnBlockAt(view: EditorView, pos: number): { from: number; to: number } | null {
  const blocks: { from: number; to: number }[] = [];
  for (const source of view.state.facet(EditorView.decorations)) {
    const set = typeof source === 'function' ? source(view) : source;
    set.between(pos, pos, (from, to, decoration) => {
      if (decoration.spec.block === true && from < to && (pos === from || pos === to)) blocks.push({ from, to });
    });
  }
  return blocks[0] ?? null;
}

/* Where a drop at `at` puts its images. EditorView.posAtCoords reads a drop
   on a drawn block's upper half as the block's first line's start, and one
   on its lower half as its last line's end, where a link would join that
   line and break the block: a table's row would take a cell, and a fence's
   closing line would stop closing it. There the images go on lines of their
   own before or after the block, with a blank line between them and it,
   since a line right under a table reads as one of its rows. Front matter
   must stay first in the text, so a drop on its upper half goes after it. */
function dropPlace(view: EditorView, at: number): ImagePlace {
  const block = drawnBlockAt(view, at);
  if (!block) return { from: at, to: at, inCode: inCodeAt(view.state, at), lead: '', trail: '' };
  const blank = view.state.lineBreak.repeat(2);
  const frontmatter = block.from === 0 && syntaxTree(view.state).topNode.firstChild?.name === 'Frontmatter';
  if (at === block.from && !frontmatter) {
    return { from: block.from, to: block.from, inCode: inCodeAt(view.state, block.from), lead: '', trail: blank };
  }
  return { from: block.to, to: block.to, inCode: inCodeAt(view.state, block.to), lead: blank, trail: '' };
}

/* Takes a paste's or a drop's images at `place`. Images inside code are
   refused, since a link there would read as code, and upload nothing. */
function takeImages(
  target: PasteTarget, found: Extract<TransferImages, { kind: 'images' }>, place: ImagePlace, phrases: ImagePhrases,
  options: PageImagePasteOptions,
): void {
  if (place.inCode) target.dispatch({ effects: pasteStarted.of([refusedMark(place.from, phrases.inCode, false)]) });
  else pasteImages(target, found, place, phrases, options);
}

/* Takes a paste or a drop of files in an editable editor, before the
   Markdown editor's own handlers, as pastedImageFiles() and
   droppedImageFiles() read them: a paste that carries files, even when the
   clipboard also holds an image's HTML, as a browser's image copy does, or
   a drop of files. A paste that carries text beside its
   files, as a spreadsheet's cells do, goes on to the editor's handlers, as
   does any paste or drop with no file, such as a drag of the editor's own
   text. A paste goes where the selection is, and a drop where it lands. Each
   image uploads, shows "Saving image" in its place, and its Markdown link
   goes there once the Library stored it, with a block under the link's line
   that names the image. A paste that carries any file that is no image,
   as a Finder copy can, goes on to the editor's paste, which writes the
   files' names. A drop with no image goes on to the editor's drop, which
   inserts a text file's text; a drop that holds an image refuses the files
   beside it that are no image. A drop on a block that live preview draws
   goes on lines of its own before or after the block (dropPlace). A refused image or file writes nothing and shows its reason in a red line, which the next paste
   or drop clears, and the next change too, once a refusal that came after
   the paste has shown for REFUSAL_HOLD_MS. An image into code uploads
   nothing and says so in a red line. A drop takes the drop's own words,
   since it is no paste. A drop of files stops at the editor, so the
   window's guard and any file drop zone around the editor never see it. */
export function pageImagePaste(options: PageImagePasteOptions): Extension {
  const targets = ViewPlugin.define(view => new PasteTarget(view, options.closedText));
  return [
    imageMarks,
    restoreLinks,
    targets,
    EditorView.decorations.compute([imageMarks], imageDecorations),
    Prec.high(EditorView.domEventHandlers({
      paste(event, view) {
        if (view.state.readOnly) return false;
        const found = pastedImageFiles(event.clipboardData);
        const target = view.plugin(targets);
        if (!pastesOnlyImages(found) || !target) return false;
        event.preventDefault();
        const { from, to } = view.state.selection.main;
        takeImages(target, found, { from, to, inCode: selectionInCode(view.state), lead: '', trail: '' }, options.phrases('paste'), options);
        return true;
      },
      dragover(event, view) {
        if (view.state.readOnly || !dragHasFiles(event)) return false;
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
        return true;
      },
      drop(event, view) {
        if (view.state.readOnly) return false;
        const found = droppedImageFiles(event.dataTransfer);
        const target = view.plugin(targets);
        if (found.kind !== 'images' || !target) return false;
        event.preventDefault();
        event.stopPropagation();
        const at = view.posAtCoords({ x: event.clientX, y: event.clientY }) ?? view.state.selection.main.head;
        takeImages(target, found, dropPlace(view, at), options.phrases('drop'), options);
        return true;
      },
    })),
  ];
}
