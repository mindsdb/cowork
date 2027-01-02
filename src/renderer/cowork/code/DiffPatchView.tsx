import { useEffect, useEffectEvent, useMemo, useState, type MouseEvent } from 'react';

import i18n, { useTranslation } from '../../lib/i18n';
import './review-file.css';

export interface DiffPatchLine {
  index: number;
  text: string;
  kind: 'header' | 'context' | 'addition' | 'deletion';
  oldLine: number | null;
  newLine: number | null;
}

export interface DiffLineSelection {
  start: DiffPatchLine;
  end: DiffPatchLine;
  label: string;
}

/* The `---` and `+++` file lines head a file's patch, before its first hunk
   or after a `diff ` line starts the next file. Inside a hunk they are a
   deleted or added line that begins `--` or `++`, such as a Markdown rule. */
export function parseDiffPatch(patch: string): DiffPatchLine[] {
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;
  // Lines each side of the current hunk still holds. Inside a hunk every
  // line is content, even a removed "-- comment" that reads as "---".
  let oldLeft = 0;
  let newLeft = 0;
  return patch.split('\n').map((text, index) => {
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(text);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[3]);
      oldLeft = hunk[2] === undefined ? 1 : Number(hunk[2]);
      newLeft = hunk[4] === undefined ? 1 : Number(hunk[4]);
      inHunk = true;
      return { index, text, kind: 'header', oldLine: null, newLine: null };
    }
    const exhausted = oldLeft <= 0 && newLeft <= 0;
    // A content line starts with a space, "+" or "-". Past the hunk's counts,
    // which a hand-made patch can get wrong, only a file header ends it.
    const content = /^[ +-]/.test(text) || (text === '' && !exhausted);
    const fileHeader = /^(?:---|\+\+\+)[ \t]/.test(text);
    if (!inHunk || text.startsWith('\\') || !content || (exhausted && fileHeader)) {
      if (!text.startsWith('\\')) inHunk = false;
      return { index, text, kind: 'header', oldLine: null, newLine: null };
    }
    if (text.startsWith('+')) {
      const line = { index, text, kind: 'addition' as const, oldLine: null, newLine };
      newLine += 1;
      newLeft -= 1;
      return line;
    }
    if (text.startsWith('-')) {
      const line = { index, text, kind: 'deletion' as const, oldLine, newLine: null };
      oldLine += 1;
      oldLeft -= 1;
      return line;
    }
    const line = { index, text, kind: 'context' as const, oldLine, newLine };
    oldLine += 1;
    newLine += 1;
    oldLeft -= 1;
    newLeft -= 1;
    return line;
  });
}

function selectionLabel(start: DiffPatchLine, end: DiffPatchLine): string {
  const first = start.newLine || start.oldLine;
  const last = end.newLine || end.oldLine;
  if (first == null || last == null) return 'selected lines';
  return first === last ? `line ${first}` : `lines ${Math.min(first, last)}–${Math.max(first, last)}`;
}

/* `label` stays English: it goes into the prompt sent to the agent. This is the on-screen version. */
export function selectionDisplayLabel({ start, end }: DiffLineSelection): string {
  const first = start.newLine || start.oldLine;
  const last = end.newLine || end.oldLine;
  if (first == null || last == null) return i18n.t('diffPatch.selectedLines', { ns: 'code' });
  return first === last
    ? i18n.t('diffPatch.line', { ns: 'code', line: first })
    : i18n.t('diffPatch.lines', { ns: 'code', start: Math.min(first, last), end: Math.max(first, last) });
}

export interface DiffPatchViewProps {
  patch: string;
  /** Picks lines from the line-number gutter. Without it the diff is read only,
   *  and the line numbers are plain text rather than buttons. */
  onSelectionChange?: (selection: DiffLineSelection | null) => void;
}

export function DiffPatchView({ patch, onSelectionChange }: DiffPatchViewProps) {
  const { t } = useTranslation('code');
  const lines = useMemo(() => parseDiffPatch(patch), [patch]);
  const [anchor, setAnchor] = useState<number | null>(null);
  const [focus, setFocus] = useState<number | null>(null);
  const [shownPatch, setShownPatch] = useState(patch);
  if (shownPatch !== patch) {
    setShownPatch(patch);
    setAnchor(null);
    setFocus(null);
  }
  const clearSelection = useEffectEvent(() => onSelectionChange?.(null));
  useEffect(() => { clearSelection(); }, [patch]);
  const select = (event: MouseEvent, line: DiffPatchLine) => {
    if (line.kind === 'header') return;
    const startIndex = event.shiftKey && anchor != null ? anchor : line.index;
    const nextAnchor = event.shiftKey && anchor != null ? anchor : line.index;
    const [low, high] = [startIndex, line.index].sort((a, b) => a - b);
    const selected = lines.filter((item) => item.index >= low && item.index <= high && item.kind !== 'header');
    const start = selected[0];
    const end = selected.at(-1);
    setAnchor(nextAnchor);
    setFocus(line.index);
    onSelectionChange?.(start && end ? { start, end, label: selectionLabel(start, end) } : null);
  };
  const [low, high] = anchor == null || focus == null ? [-1, -1] : [anchor, focus].sort((a, b) => a - b);
  return (
    <div className="code-diff-patch" role="table" aria-label={t('diffPatch.ariaLabel')}>
      {lines.map((line) => (
        <div key={line.index} className={`code-diff-line is-${line.kind}${line.index >= low && line.index <= high && line.kind !== 'header' ? ' is-selected' : ''}`} role="row">
          {line.kind === 'header' ? <span className="code-diff-line__spacer" /> : onSelectionChange ? (
            <button type="button" className="code-diff-line__number" onClick={(event) => select(event, line)} aria-label={t(line.kind === 'deletion' ? 'diffPatch.selectRemovedLine' : 'diffPatch.selectLine', { line: line.newLine || line.oldLine || 'diff' })}>
              <span>{line.oldLine ?? ''}</span><span>{line.newLine ?? ''}</span>
            </button>
          ) : (
            <span className="code-diff-line__number">
              <span>{line.oldLine ?? ''}</span><span>{line.newLine ?? ''}</span>
            </span>
          )}
          <code>{line.text || ' '}</code>
        </div>
      ))}
    </div>
  );
}
