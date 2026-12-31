import { syntaxTree } from '@codemirror/language';
import {
  Annotation, Prec, StateEffect, StateField, Transaction, type ChangeDesc, type EditorState, type Extension, type Line,
  type Range, type Text, type TransactionSpec,
} from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType } from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';
import { joinsVersion } from '../../components/markdown/editorJoin';
import { inCodeAt, selectionInCode } from '../../components/markdown/markdownCommands';
import { dragHasFiles } from '../../lib/useFileDrop';
import {
  droppedImageFiles, imageLink, imageRefusalText, overImageLimit, pastedImageFiles, pastesOnlyImages, type ImageAction, type ImagePhrases,
  type PageImageUploadResult, type TransferImages,
} from './imageIntake';
import type { SourceRange } from './renderedSource';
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

/* Where a paste's place sits against a block that its link must stay out
   of: right `above` the block's first line or right `below` its last line,
   or `null` away from any such block. A drop on the edge of a block that a
   decoration draws in place of whole lines, such as live preview's table or
   diagram, sets it (dropPlace), and so does a version that joins the text
   (outsideBlock). Such a decoration hides whatever is drawn at its edges, so
   a mark at an edge draws on a line of its own above or below the block. */
type BlockEdge = 'above' | 'below' | null;

/* What the editor draws for a paste. `saving`: one mark per paste while any
   of its images is on its way, at the place its next link goes, with `linked`
   once a link is right before that place, so the next one starts on a line
   of its own. `edge` holds the block edge the place sits at, which decides
   where the mark draws, until the paste's first link goes in. `spaced` holds
   whether that first link stands apart from the text on either side by a
   blank line (blankLinesAround), as a drop at a drawn block's edge or on a
   blank line does (dropPlace), and a paste whose place a joining version
   took (joinMark). `refused`: a red line under the line of the paste, or
   above the block at its `edge`, which `held` keeps through the user's
   changes for a while (see REFUSAL_HOLD_MS). `pasted`: the block under a
   stored image's link, whose `address` stands at `range`. Once the address
   leaves the text, `range` is null and the block doesn't show, until an
   undo, a redo or a change with no user event brings the address back. */
type ImageMark =
  | { kind: 'saving'; paste: number; at: number; linked: boolean; edge: BlockEdge; spaced: boolean; text: string }
  | { kind: 'refused'; id: number; at: number; edge: BlockEdge; text: string; held: boolean }
  | { kind: 'pasted'; address: string; range: SourceRange | null; text: string };
type PlacedMark = Exclude<ImageMark, { kind: 'pasted' }>;

/* A saving or refused mark after `changes`, before any text inserted at it. */
function mapMark(mark: PlacedMark, changes: ChangeDesc): PlacedMark {
  return { ...mark, at: changes.mapPos(mark.at, -1) };
}

/* A stored image's address after `changes`. Null when a change takes the
   whole address, even one that writes other text in exactly its place. */
function mapAddress(range: SourceRange, changes: ChangeDesc): SourceRange | null {
  let deleted = false;
  changes.iterChangedRanges((fromA, toA) => { deleted ||= fromA <= range.from && toA >= range.to; });
  return deleted ? null : { from: changes.mapPos(range.from, 1), to: changes.mapPos(range.to, -1) };
}

/* Where `doc` holds a stored image's address, which its uuid4 file name keeps
   unique, or null. */
function findAddress(doc: Text, address: string): SourceRange | null {
  const from = doc.sliceString(0).indexOf(address);
  return from < 0 ? null : { from, to: from + address.length };
}

/* Whether a link at `at` stands on an empty line, or in the text of a
   paragraph, a heading, a list item or a table cell. In code, front matter
   or HTML it would show as written, and before a line's own mark, such as a
   heading's `#` or a table row's `|`, it would end that block. */
function inText(state: EditorState, at: number): boolean {
  let text = state.doc.lineAt(at).text.trim() === '';
  syntaxTree(state).iterate({
    from: at,
    to: at,
    enter: ({ name, type, from }) => {
      if (type.is('LeafBlock')) text = /^(?:Paragraph|Task|SetextHeading\d)$/.test(name) || (/^ATXHeading\d$/.test(name) && from < at);
      else if (name === 'TableCell') text = true;
    },
  });
  return text && !inCodeAt(state, at);
}

/* The place nearest `at` where a link can stand on lines of its own: `at`
   itself outside any block, above the block that starts at `at`, or below
   the block that holds it. Front matter must stay first in the text, so its
   place is below. */
function outsideBlock(state: EditorState, at: number): { at: number; edge: BlockEdge } {
  const { doc } = state;
  const line = doc.lineAt(at);
  let block: SyntaxNode | null = syntaxTree(state).resolveInner(line.to, -1);
  while (block && !block.type.is('LeafBlock')) block = block.parent;
  if (!block) return { at, edge: null };
  if (at === line.from && block.from >= at && block.name !== 'Frontmatter') return { at, edge: 'above' };
  return { at: doc.lineAt(block.to).to, edge: 'below' };
}

/* The line of the new text that holds what `tr` keeps of `line`: the text
   kept nearest before `at`, else after it, or the new words of a line that
   the version rewrote in place. Null when the version took the line away or
   wrote several new lines for it, and for an empty line, which has no text
   to keep. */
function keptLine(tr: Transaction, line: Line, at: number): Line | null {
  if (line.text.trim() === '') return null;
  const from = tr.changes.mapPos(line.from, 1);
  const to = tr.changes.mapPos(line.to, -1);
  if (from < to && to <= tr.newDoc.lineAt(from).to) return tr.newDoc.lineAt(from);
  let kept: number | null = null;
  tr.changes.iterGaps((fromA, fromB, length) => {
    const start = Math.max(fromA, line.from);
    if (start < Math.min(fromA + length, line.to) && (kept === null || start < at)) kept = fromB + start - fromA;
  });
  return kept === null ? null : tr.newDoc.lineAt(kept);
}

/* A saving or refused mark once another writer's version joins the text in
   `tr`. The mark keeps its place in its line while the line keeps text and a
   link there still reads as an image, even when the version writes the
   line's words over several lines of one block. Otherwise its link would
   break or join what the version wrote there, so the mark goes outside that
   block, and its next link stands apart by a blank line:
   - The version took the line away, or wrote other lines in its place.
   - The line was empty, and the version wrote on it or right beside it.
   - The line became code, a table row, a heading or a list item, and the
     mark's place isn't in its text.
   A mark that already stands apart goes outside its block again, as when the
   version adds rows to the table above it. */
function joinMark(mark: PlacedMark, tr: Transaction): PlacedMark {
  const line = tr.startState.doc.lineAt(mark.at);
  const mapped = tr.changes.mapPos(mark.at, -1);
  const touched = tr.changes.touchesRange(line.from - 1, line.to + 1) !== false;
  const home = touched ? keptLine(tr, line, mark.at) : tr.newDoc.lineAt(mapped);
  let at: number;
  if (home) {
    /* A place in a line that the version added over this one, or in another
       block, is no longer in this line's words, so the mark moves to the line. */
    const inItsWords = tr.changes.mapPos(line.from, 1) <= mapped
      && outsideBlock(tr.state, tr.newDoc.lineAt(mapped).to).at === outsideBlock(tr.state, home.to).at;
    at = inItsWords ? mapped : Math.min(Math.max(mapped, home.from), home.to);
    const besideBlock = mark.edge !== null && touched;
    if (!besideBlock && (inText(tr.state, at) || !inText(tr.startState, mark.at))) return { ...mark, at };
  } else {
    /* An empty line that the version wrote only below keeps the mark. Else
       the mark goes after all that the version wrote in the line's place. */
    const onlyBelow = tr.newDoc.lineAt(mapped).text.trim() === '' && !tr.changes.touchesRange(line.from - 1);
    at = onlyBelow ? mapped : tr.changes.mapPos(line.to, 1);
  }
  const place = outsideBlock(tr.state, at);
  return mark.kind === 'saving' ? { ...mark, ...place, linked: false, spaced: true } : { ...mark, ...place };
}

/* Whether `changes` take away text on both sides of `pos`, or text that
   starts or ends at it, as a whole-text swap does. */
function replacesAround(changes: ChangeDesc, pos: number): boolean {
  let replaced = false;
  changes.iterChangedRanges((fromA, toA) => { replaced ||= fromA < toA && fromA <= pos && pos <= toA; });
  return replaced;
}

/* A paste begins: its saving mark, if any image of it uploads, and a refused
   mark for each image it refused at once. */
const pasteStarted = StateEffect.define<readonly PlacedMark[]>({
  map: (marks, changes) => marks.map(mark => mapMark(mark, changes)),
});
/* One image of the paste was refused after the paste: its red line `id`. */
const imageRefused = StateEffect.define<{ paste: number; id: number; text: string }>();
/* The red line `id` has shown long enough for the next change to clear it. */
const refusalReleased = StateEffect.define<number>();
/* One image's link to `address` went in. `text` holds its block's words. The
   effect names no position, since the editor can move the link from between
   a carriage return and its line feed as it goes in. */
const imageLinked = StateEffect.define<{ paste: number; address: string; text: string }>();
/* Every image of the paste is done. */
const pasteEnded = StateEffect.define<number>();
/* Marks the transaction that writes a link, which keeps the refused lines. */
const ownLink = Annotation.define<true>();

/* How long a refusal that arrives after its paste shows before a change
   clears it, so a user who kept typing during the upload sees it. */
export const REFUSAL_HOLD_MS = 5000;

let nextRefusal = 0;

function refusedMark(at: number, edge: BlockEdge, text: string, held: boolean): PlacedMark {
  return { kind: 'refused', id: nextRefusal++, at, edge, text, held };
}

function savingMark(marks: readonly ImageMark[], paste: number) {
  return marks.find((mark): mark is Extract<ImageMark, { kind: 'saving' }> => mark.kind === 'saving' && mark.paste === paste);
}

/* Whether a paste or a drop still has a link to write between `from` and
   `to`, such as on the line where the block menu would open: a block written
   there would share its first or last line with the link and break. */
export function awaitsImageLink(state: EditorState, from: number, to: number): boolean {
  return (state.field(imageMarks, false) ?? []).some(mark => mark.kind === 'saving' && mark.at >= from && mark.at <= to);
}

const imageMarks = StateField.define<readonly ImageMark[]>({
  create: () => [],
  update(marks, tr) {
    let next = marks;
    if (tr.docChanged) {
      /* Text typed at a mark goes after it, so a link lands before what the
         user typed after the paste. A stored image's block goes with its
         link's address. A change of the user's clears the refused lines that
         aren't held. A link's own change keeps them, and a paste waiting at
         the place the link goes in moves past it, so its own links follow
         on a line of their own. A spaced paste stays unlinked there, so its
         first link stands apart from the link before it by a blank line
         too. An undo or a redo can bring a stored image's address back, and
         its block comes back with it. A change with no user event, such as a
         merge's replaceText, can swap the whole text in one change, which
         takes every address away, so each block goes to its address in the
         new text. Such a change ends a refused line, held or not, whose
         place it replaces, since the line it sat under is gone. Another
         writer's version that joins the text keeps every refused line
         instead: the user made no change, and its small changes say where
         each mark goes (joinMark). */
      const own = tr.annotation(ownLink) === true;
      const joins = tr.annotation(joinsVersion) === true;
      const noUserEvent = tr.annotation(Transaction.userEvent) === undefined;
      const bringsBack = noUserEvent || tr.isUserEvent('undo') || tr.isUserEvent('redo');
      next = next.flatMap((mark): ImageMark[] => {
        if (mark.kind === 'pasted') {
          const kept = mark.range && mapAddress(mark.range, tr.changes);
          return [{ ...mark, range: kept ?? (bringsBack ? findAddress(tr.newDoc, mark.address) : null) }];
        }
        if (joins) return [joinMark(mark, tr)];
        if (mark.kind === 'refused' && !own && !mark.held) return [];
        if (mark.kind === 'refused' && noUserEvent && replacesAround(tr.changes, mark.at)) return [];
        const mapped = mapMark(mark, tr.changes);
        if (mapped.kind !== 'saving' || !own) return [mapped];
        const after = tr.changes.mapPos(mark.at, 1);
        return [{ ...mapped, at: after, linked: mapped.linked || (!mapped.spaced && after !== mapped.at) }];
      });
    }
    for (const effect of tr.effects) {
      if (effect.is(pasteStarted)) next = [...next.filter(mark => mark.kind !== 'refused'), ...effect.value];
      else if (effect.is(imageRefused)) {
        const saving = savingMark(next, effect.value.paste);
        if (saving) {
          next = [...next, { kind: 'refused', id: effect.value.id, at: saving.at, edge: saving.edge, text: effect.value.text, held: true }];
        }
      } else if (effect.is(refusalReleased)) {
        next = next.map(mark => (mark.kind === 'refused' && mark.id === effect.value ? { ...mark, held: false } : mark));
      } else if (effect.is(imageLinked)) {
        const { paste, address, text } = effect.value;
        const range = findAddress(tr.newDoc, address);
        next = [
          /* The link ends one character after its address, at its `)`. */
          ...next.map(mark => (range && mark.kind === 'saving' && mark.paste === paste
            ? { ...mark, at: range.to + 1, linked: true, edge: null, spaced: false } : mark)),
          { kind: 'pasted', address, range, text },
        ];
      } else if (effect.is(pasteEnded)) {
        next = next.filter(mark => mark.kind !== 'saving' || mark.paste !== effect.value);
      }
    }
    return next;
  },
});

class SavingWidget extends WidgetType {
  constructor(readonly text: string, readonly block: boolean) { super(); }
  eq(other: SavingWidget) { return other.text === this.text && other.block === this.block; }
  toDOM() {
    const element = document.createElement(this.block ? 'div' : 'span');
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

/* CodeMirror's lowest side, which draws a widget above every other one
   before the same line. */
const FIRST_SIDE = -10_000;

/* `widget` on a line of its own above or below the line at `at`. One below
   the line is drawn before the next line, where it shows in the same place.
   Drawn after its own line, it would lose text: CodeMirror counts the line
   break there as the widget's, and when the user types or composes at the
   line's end, it reads the browser's edit back without that break, so the
   next line joins this one. Only the text's last line, which has no break
   after it, draws its widget after itself. A widget before a line draws
   outside a block drawn in the line's place, so one at a drawn block's edge
   shows beside the block. FIRST_SIDE keeps one that belongs below a line
   above any that belongs to the next. */
function besideLine(state: EditorState, at: number, side: 'above' | 'below', widget: WidgetType): Range<Decoration> {
  const { doc } = state;
  const line = doc.lineAt(at);
  if (side === 'above') return Decoration.widget({ widget, block: true, side: -1 }).range(line.from);
  return line.number < doc.lines
    ? Decoration.widget({ widget, block: true, side: FIRST_SIDE }).range(doc.line(line.number + 1).from)
    : Decoration.widget({ widget, block: true, side: 1 }).range(line.to);
}

/* The saving mark sits inline at its place, before the caret there, and
   pastes waiting at one place show it once. The refused lines and the
   stored images' blocks sit under their line. A mark at a drawn block's
   edge sits on a line of its own on the block's side of it. */
function imageDecorations(state: EditorState) {
  const ranges: Range<Decoration>[] = [];
  const saving = new Set<number>();
  for (const mark of state.field(imageMarks)) {
    if (mark.kind === 'saving') {
      if (saving.has(mark.at)) continue;
      saving.add(mark.at);
      ranges.push(mark.edge === null
        ? Decoration.widget({ widget: new SavingWidget(mark.text, false), side: -1 }).range(mark.at)
        : besideLine(state, mark.at, mark.edge, new SavingWidget(mark.text, true)));
    } else if (mark.kind === 'refused') {
      ranges.push(besideLine(state, mark.at, mark.edge === 'above' ? 'above' : 'below', new LineWidget('refused', mark.text)));
    } else if (mark.range) {
      ranges.push(besideLine(state, mark.range.from, 'below', new LineWidget('pasted', mark.text)));
    }
  }
  return Decoration.set(ranges, true);
}

/* The line breaks that set text inserted at `at` apart from the text on
   each side by a blank line, so a link dropped beside a drawn block or on a
   blank line stands alone: it never joins the block, a table row above it or a paragraph
   next to it. A side that already ends at a blank line, or at the text's
   start or end, takes none. */
function blankLinesAround(state: EditorState, at: number): { before: string; after: string } {
  const { doc, lineBreak } = state;
  const line = doc.lineAt(at);
  const blank = (number: number) => doc.line(number).text.trim() === '';
  let before = '';
  if (at > line.from) before = lineBreak.repeat(2);
  else if (line.number > 1 && !blank(line.number - 1)) before = lineBreak;
  let after = '';
  if (at < line.to) after = lineBreak.repeat(2);
  else if (line.number < doc.lines && !blank(line.number + 1)) after = lineBreak;
  return { before, after };
}

/* The indent that keeps a line put at `at`'s line inside the list item it
   sits in: the content column of the innermost item that holds the last
   text line at or above it, when that item's list goes on past the line.
   Without it, a link dropped on the blank line between two items would
   end the list there. Empty outside a list, and right above its first item. */
function listItemIndent(state: EditorState, at: number): string {
  const { doc } = state;
  const line = doc.lineAt(at);
  let above = line;
  while (above.text.trim() === '' && above.number > 1) above = doc.line(above.number - 1);
  if (above.text.trim() === '') return '';
  for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(above.to, -1); node; node = node.parent) {
    if (node.name !== 'ListItem' || !node.parent || node.parent.to <= line.to || node.parent.from >= at) continue;
    const mark = node.getChild('ListMark');
    if (!mark) return '';
    const first = doc.lineAt(node.from);
    const after = /^[ \t]*/.exec(doc.sliceString(mark.to, first.to))?.[0].length ?? 0;
    return ' '.repeat(mark.to - first.from + Math.max(after, 1));
  }
  return '';
}

/* Whether the word that ends at `at` holds a web address outside a link's
   parentheses. The page's reader takes what follows a bare address, up to
   the next space, as part of it, even after a period or a bracket, so a link
   written at `at` would show no image. */
function endsInAddress(state: EditorState, at: number): boolean {
  return /(?<!\]\()(?:https?:\/\/|www\.)\S*$/i.test(state.sliceDoc(state.doc.lineAt(at).from, at));
}

/* What goes before and after a paste's next link: a line break after the
   paste's link before it, a blank line on each side of a spaced first link,
   a space before any other first link right after a web address, and nothing
   for the rest. A link that starts a line of its own inside a list takes the
   item's indent, so it joins the item. */
function linkSpacing(state: EditorState, saving: Extract<ImageMark, { kind: 'saving' }>): { before: string; after: string } {
  if (saving.linked) return { before: state.lineBreak + listItemIndent(state, saving.at), after: '' };
  if (!saving.spaced) return { before: endsInAddress(state, saving.at) ? ' ' : '', after: '' };
  const { before, after } = blankLinesAround(state, saving.at);
  const startsLine = before !== '' || saving.at === state.doc.lineAt(saving.at).from;
  return { before: startsLine ? before + listItemIndent(state, saving.at) : before, after };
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
    const { before, after } = linkSpacing(state, saving);
    const link = imageLink(file.name, result.link);
    const changes = state.changes({ from: saving.at, insert: before + link + after });
    target.dispatch({
      changes,
      selection: state.selection.map(changes, 1),
      effects: imageLinked.of({ paste, address: result.link, text: phrases.stored(file.name, file.size) }),
      annotations: ownLink.of(true),
      userEvent: 'input.paste',
    });
  }
  target.dispatch({ effects: pasteEnded.of(paste) });
}

/* Where a paste or a drop puts its images: the text it replaces, which a
   drop leaves empty, whether that place is inside code, the drawn block
   edge it sits at, and whether its first link stands apart from the text on
   either side by a blank line. Only a drop sets the edge and the spacing
   (dropPlace). */
interface ImagePlace {
  from: number;
  to: number;
  inCode: boolean;
  edge: BlockEdge;
  spaced: boolean;
}

const EMPTY_IMAGE = '![]()';

/* The text a paste replaces: the selection, or the whole of an empty image,
   `![]()`, that holds the caret, as the block menu's Image row leaves it.
   The pasted image's link is an image of its own, which inside those
   parentheses would be no address. */
function pastedOver(state: EditorState): { from: number; to: number } {
  const { from, to, empty } = state.selection.main;
  if (!empty) return { from, to };
  const line = state.doc.lineAt(from);
  const caret = from - line.from;
  const start = line.text.lastIndexOf(EMPTY_IMAGE, caret);
  const end = start + EMPTY_IMAGE.length;
  if (start < 0 || caret <= start || caret >= end) return { from, to };
  return { from: line.from + start, to: line.from + end };
}

/* Starts a paste or a drop of image files at `place`. An image over
   LIBRARY_MAX_FILE_BYTES, which the sidecar refuses with 413, is refused
   here and never sent, and the files beside the images that are no image
   are refused in one line. A paste over a selection or inside an empty
   image replaces it once an image of it is sent, as any other paste does,
   and a paste whose every image is refused changes no text. The rest
   uploads once the pastes and drops before it end. */
function pasteImages(
  target: PasteTarget, found: Extract<TransferImages, { kind: 'images' }>, place: ImagePlace, phrases: ImagePhrases,
  options: PageImagePasteOptions,
): void {
  const paste = nextPaste++;
  const { from, to } = place;
  const sent = found.images.filter(file => !overImageLimit(file));
  const marks: PlacedMark[] = sent.length > 0
    ? [{ kind: 'saving', paste, at: from, linked: false, edge: place.edge, spaced: place.spaced, text: phrases.saving }]
    : [];
  for (const file of found.images) {
    if (overImageLimit(file)) marks.push(refusedMark(from, place.edge, phrases.tooLarge(file.size), false));
  }
  if (found.others.length > 0) marks.push(refusedMark(from, place.edge, phrases.unsupported, false));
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
   own before or after the block, with a blank line on each side of them
   (blankLinesAround), since a line right under a table reads as one of its
   rows, and a line touching a paragraph joins it. Front matter must stay
   first in the text, so a drop on its upper half goes after it. A drop on a
   blank line, such as the gap live preview draws between two blocks, takes
   the same blank lines, since that line is often the only one between a
   table or a paragraph and the next block. */
function dropPlace(view: EditorView, at: number): ImagePlace {
  const block = drawnBlockAt(view, at);
  if (!block) {
    const spaced = view.state.doc.lineAt(at).text.trim() === '';
    return { from: at, to: at, inCode: inCodeAt(view.state, at), edge: null, spaced };
  }
  const frontmatter = block.from === 0 && syntaxTree(view.state).topNode.firstChild?.name === 'Frontmatter';
  const above = at === block.from && !frontmatter;
  const pos = above ? block.from : block.to;
  return { from: pos, to: pos, inCode: inCodeAt(view.state, pos), edge: above ? 'above' : 'below', spaced: true };
}

/* Takes a paste's or a drop's images at `place`. Images inside code are
   refused, since a link there would read as code, and upload nothing. */
function takeImages(
  target: PasteTarget, found: Extract<TransferImages, { kind: 'images' }>, place: ImagePlace, phrases: ImagePhrases,
  options: PageImagePasteOptions,
): void {
  if (place.inCode) target.dispatch({ effects: pasteStarted.of([refusedMark(place.from, place.edge, phrases.inCode, false)]) });
  else pasteImages(target, found, place, phrases, options);
}

/* Takes a paste or a drop of files in an editable editor, before the
   Markdown editor's own handlers, as pastedImageFiles() and
   droppedImageFiles() read them: a paste that carries files, even when the
   clipboard also holds an image's HTML, as a browser's image copy does, or
   a drop of files. A paste that carries text beside its
   files, as a spreadsheet's cells do, goes on to the editor's handlers, as
   does any paste or drop with no file, such as a drag of the editor's own
   text. A paste goes where the selection is, or in place of the empty image
   around the caret (pastedOver), and a drop where it lands. Each
   image uploads, shows "Saving image" in its place, and its Markdown link
   goes there once the Library stored it, with a block under the link's line
   that names the image. A paste that carries any file that is no image,
   as a Finder copy can, goes on to the editor's paste, which writes the
   files' names. A drop with no image goes on to the editor's drop, which
   inserts a text file's text; a drop that holds an image refuses the files
   beside it that are no image. A drop on a block that live preview draws
   goes on lines of its own before or after the block, and a drop on a
   blank line goes on lines of its own between blank lines (dropPlace). A refused image or file writes nothing and shows its reason in a red line, which the next paste
   or drop clears, and the next change too, once a refusal that came after
   the paste has shown for REFUSAL_HOLD_MS. An image into code uploads
   nothing and says so in a red line. A drop takes the drop's own words,
   since it is no paste. A drop of files stops at the editor, so the
   window's guard and any file drop zone around the editor never see it. */
export function pageImagePaste(options: PageImagePasteOptions): Extension {
  const targets = ViewPlugin.define(view => new PasteTarget(view, options.closedText));
  return [
    imageMarks,
    targets,
    EditorView.decorations.compute([imageMarks], imageDecorations),
    Prec.high(EditorView.domEventHandlers({
      paste(event, view) {
        if (view.state.readOnly) return false;
        const found = pastedImageFiles(event.clipboardData);
        const target = view.plugin(targets);
        if (!pastesOnlyImages(found) || !target) return false;
        event.preventDefault();
        takeImages(target, found, { ...pastedOver(view.state), inCode: selectionInCode(view.state), edge: null, spaced: false }, options.phrases('paste'), options);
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
