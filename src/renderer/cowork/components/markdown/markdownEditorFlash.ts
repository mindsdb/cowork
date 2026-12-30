import { StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView } from '@codemirror/view';

/* The page visit owns the two-second timer. A source line and any block
   replacing it read the same marker, even when the parse finishes later. */
export const flashLine = /*@__PURE__*/ StateEffect.define<number | null>();
export const lineMarker = /*@__PURE__*/ StateField.define<{ line: number; from: number } | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (!effect.is(flashLine)) continue;
      const line = effect.value;
      if (line === null || !Number.isInteger(line) || line < 1 || line > tr.newDoc.lines) return null;
      return { line, from: tr.newDoc.line(line).from };
    }
    return tr.docChanged ? null : value;
  },
  provide: field => EditorView.decorations.from(field, marker => {
    if (!marker) return Decoration.none;
    const mark = Decoration.line({ class: 'library-reader-flash', attributes: { 'data-line': String(marker.line) } });
    return Decoration.set([mark.range(marker.from)]);
  }),
});
