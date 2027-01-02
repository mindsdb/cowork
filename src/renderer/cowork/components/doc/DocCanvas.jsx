// DocCanvas — one tab of a doc as an editable page.
//
// The blocks sit in one editable root, each text field a leaf of it, so a
// selection can run across blocks (editRoot.js, crossEdit.js); an edit over
// such a selection is doc ops. The canvas owns what crosses block
// boundaries: Enter splits, Backspace merges, Tab indents, arrows hop, a
// leading "# " or "- " converts, "/" opens the block menu, and a text
// selection raises the formatting bar with "Edit with agent". What each key
// does is decided in canvasOps; every change is a doc op (see docModel /
// cowork-server cowork/docs/ops.py). `changed` marks blocks that read
// differently now, on an earlier version being looked at. `onAddTab` adds a
// tab from the page head of a doc of one tab; `nameTitle` and `onNamed`, for
// a tab just added, select its title to be named. `onUploadImage(file)`
// keeps an image beside the doc and resolves its src: with it, an image can
// be pasted, dropped, or picked from the "/" menu. `onComment` (when the doc
// takes comments) offers "Comment" on selected words; `commented` marks the
// blocks with open comments and `highlighted` the ones a card in the Comments
// panel points to. `commenting` is comment mode: the pane passes the page as
// read-only, a click on a block opens a comment on that whole block, and words
// selected open one on that passage. `locked` holds the blocks the agent is
// editing on the person's request (agentLocks): read-only, a spinner in the
// gutter, and no edit from beside them (a merge, a selection across them)
// reaches them.
// In a doc edited together (TogetherContext) each op that takes a field's text
// carries `was`, the text it was made from, for others may have typed since.
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import PageHead from './PageHead';
import TextBlock from './TextBlock';
import Cursors from './Cursors';
import BlockGutter, { LockedGutter, blockMenuItems } from './BlockGutter';
import ChartBlock from './ChartBlock';
import TableBlock from './TableBlock';
import { CodeBlock, DividerBlock, ImageBlock, MetricsBlock, PendingBlock } from './blocks';
import SlashMenu, { slashOptionId } from './SlashMenu';
import FloatingToolbar from './FloatingToolbar';
import AskAgent from './AskAgent';
import { selectionPick, useCanvasSelection } from './useCanvasSelection';
import { useFocusAfterCommit } from './useFocusAfterCommit';
import { useSlashMenu } from './useSlashMenu';
import { applyInlineFormat, caretOffset, caretOnEdgeLine, caretState, hasFocus, splitAtCaret } from './caret';
import { EditRootContext, useEditableRoot } from './editRoot';
import { crossEditPlan, selectionSpan } from './crossEdit';
import { followCaret } from './coedit/followCaret';
import { touchesLocked } from './agentLocks';
import { blockCopy, selectionBlocks } from './docClipboard';
import {
  INSERTABLE, backspaceOps, blockLabel, deleteOps, enterOps, formatShortcut, indentOps, insertAboveOps, listNumbers,
  matchShortcut, oneLine, pasteOps, pastesAsBlocks, turnIntoSet,
} from './canvasOps';
import { blockPlainText, isListBlock, isTextBlock, makeBlock } from './docModel';
import { useTogether } from './coedit/TogetherContext';
import { useTranslation } from '../../../lib/i18n';

const NO_ITEMS = [];
const NO_BLOCKS = [];
const NO_CHANGES = new Set();

/** The box over picked blocks: what it is about and where it sits. */
/** @typedef {{ rect?: DOMRect, blockIds: string[], quote: string, mode: string }} AskTarget */

const IMAGE_TYPES = /^image\/(png|jpeg|gif|webp)$/;
/** The handle key of a callout's title; the block's id is its text's. */
const titleKey = (id) => `${id}:title`;

export default function DocCanvas({
  doc, tab, editable, apply, flash = {}, changed = NO_CHANGES, agentLive = false, onAskAgent, onSelectionChange,
  onAddTab, nameTitle = false, onNamed, onUploadImage, onComment, commented = NO_CHANGES, highlighted = NO_CHANGES,
  commenting = false, onCopyBlocks, locked = NO_CHANGES,
}) {
  const { t } = useTranslation('docs');
  const root = useRef(/** @type {HTMLDivElement | null} */ (null));
  const blocksRoot = useRef(/** @type {HTMLDivElement | null} */ (null));
  const picker = useRef(/** @type {HTMLInputElement | null} */ (null));
  const pickFor = useRef(/** @type {import('./docModel').DocBlock | null} */ (null));
  const handles = useRef(new Map());
  const refCallbacks = useRef(new Map());
  const slashId = useId();
  const [toolbar, setToolbar] = useCanvasSelection(root, onSelectionChange); // {rect, blockIds, quote, editable, mode, range}
  // The box over picked blocks: "Edit with agent" (mode 'edit' or 'write') or a comment (mode 'comment').
  const [askFor, setAskFor] = useState(/** @type {AskTarget | null} */ (null));
  const posting = useRef(false);
  // The slash menu closes a moment after its block loses the caret; none may fire once the page is gone.
  const blurTimers = useRef(new Set());
  useEffect(() => {
    const timers = blurTimers.current;
    return () => { timers.forEach(clearTimeout); timers.clear(); };
  }, []);
  // Without a handler there is nothing to send; drop the box so it does not come back stale.
  const askHandler = askFor?.mode === 'comment' ? onComment : onAskAgent;
  useEffect(() => { if (!askHandler) setAskFor(null); }, [askHandler]);
  // A box closing on its own (its field left empty) closes only itself: the
  // click that left it may have opened the next one.
  const closeAsk = (target) => setAskFor((a) => (a === target ? null : a));
  // Which block's options menu is open; the id outlives the close so the menu
  // keeps its items while it animates out.
  const [menu, setMenu] = useState({ id: null, open: false });
  const focusBlock = useFocusAfterCommit(handles);
  const blocks = tab?.blocks || NO_BLOCKS;
  const numbers = useMemo(() => listNumbers(blocks), [blocks]);
  const single = doc.tabs.length === 1;

  const shared = useTogether();
  const together = !!shared;
  /**
   * `ops` with what their fields showed. What was typed in those goes first, as an edit
   * of its own: a split or a change of kind the server refuses then takes no words with it.
   */
  const takeText = useCallback((ops) => (!together ? ops : ops.map((op) => {
    const fields = op.op === 'split' ? ['text'] : op.op === 'update' && typeof op.set !== 'function' ? ['text', 'title'].filter((f) => f in op.set) : [];
    const was = { ...op.was };
    for (const field of fields) {
      const h = handles.current.get(field === 'title' ? titleKey(op.id) : op.id);
      if (!h || field in was) continue;
      h.flush();
      was[field] = h.shown();
    }
    return fields.length ? { ...op, was } : op;
  })), [together]);
  // An edit of a locked block answers false: a field's commit is then refused
  // (EditableText keeps it while the caret is there and puts it back after).
  const run = useCallback(
    (ops) => (touchesLocked(ops, locked) ? false : apply(takeText(ops), { tab: tab?.id })),
    [apply, tab?.id, locked, takeText],
  );
  const handle = (id) => handles.current.get(id);
  const blockEl = (id) => root.current?.querySelector(`[data-block-id="${id}"]`);
  // Stable, so a chart is not redrawn on every move of the selection.
  const showBlock = useCallback((id) => {
    root.current?.querySelector(`[data-block-id="${id}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, []);
  /** A canvasOps answer: the editable's text now, then the ops, then the caret. */
  const perform = ({ ops, write, focus }) => {
    // Nothing of it happens: the fields keep what they show.
    if (touchesLocked(ops, locked)) return;
    const made = takeText(ops);
    /** @type {{ id: string, text: string }[]} */ ([]).concat(write || []).forEach((w) => handle(w.id)?.set(w.text));
    // A block these ops delete had its text read into them (a merge): what it
    // still holds must not be committed once it is gone.
    ops.filter((op) => op.op === 'delete').flatMap((op) => op.target).forEach((id) => {
      handle(id)?.discard();
      handle(titleKey(id))?.discard();
    });
    apply(made, { tab: tab?.id });
    if (focus) focusBlock(focus.id, focus.where);
  };
  /** An edit over a selection across blocks (editRoot): the selection goes, what was typed or pasted takes its place. */
  const onCross = ({ kind, text = '', range, files = [] }) => {
    // A selection that reaches a locked block changes nothing. It collapses to
    // an end outside every locked block, or goes: a composition (which cannot
    // be cancelled) must not run over it or start in it.
    const reached = [...locked].map(blockEl).filter((el) => el && range.intersectsNode(el));
    if (reached.length) {
      const sel = window.getSelection();
      const inLocked = (node) => reached.some((el) => el.contains(node));
      if (!inLocked(range.startContainer)) sel?.collapseToStart();
      else if (!inLocked(range.endContainer)) sel?.collapseToEnd();
      else sel?.removeAllRanges();
      return;
    }
    const images = kind === 'paste' && canImage ? files.filter((f) => IMAGE_TYPES.test(f.type)) : [];
    // Nothing on the clipboard this page can take: the selection stays.
    if (kind === 'paste' && !text && !images.length) return;
    const asBlocks = kind === 'paste' && pastesAsBlocks(text);
    const plan = crossEditPlan(blocksRoot.current, range, {
      text: kind !== 'paste' ? text : asBlocks ? '' : oneLine(text),
      split: kind === 'split' || asBlocks,
      together,
    });
    if (!plan) return;
    const to = plan.focus;
    // Each field the edit sets takes its new text now, and the caret goes to its field.
    const key = (id, field) => (field === 'title' ? titleKey(id) : id);
    perform({
      ops: asBlocks ? [...plan.ops, ...pasteOps({ id: plan.first }, text, false)] : plan.ops,
      write: plan.write.map((w) => ({ id: key(w.id, w.field), text: w.text })),
      focus: to && { id: key(to.id, to.field), where: to.where },
    });
    if (!to) window.getSelection()?.removeAllRanges();
    if (images.length) insertImages(images, { id: plan.first });
  };
  const editRoot = useEditableRoot(blocksRoot, { enabled: editable, onCross });
  const tabId = tab?.id;
  const tabBlocks = tab?.blocks;
  useEffect(() => shared?.add({
    moved: (change) => {
      const { leaf, range } = selectionSpan(blocksRoot.current);
      if (!range?.collapsed || leaf?.dataset.docLeaf !== 'text' || !hasFocus(leaf)) return;
      const to = followCaret(change, tabId, { id: leaf.dataset.block, offset: caretOffset(leaf) ?? 0 });
      if (to) focusBlock(to.id, to.offset);
    },
    // The caret can't stay in a block that closes: it would slip into the next one, and the keys with it.
    closing: (ids) => {
      const root = blocksRoot.current;
      // A chart's data is its table's: its cells close with that.
      const charts = (tabBlocks || []).filter((b) => ids.includes(b.source?.table)).map((b) => b.id);
      const held = [...ids, ...charts].map((id) => root?.querySelector(`[data-block-id="${CSS.escape(id)}"]`)).filter(Boolean);
      const within = (node) => held.some((el) => el.contains(node));
      const sel = window.getSelection();
      if (!within(sel?.focusNode) && !within(sel?.anchorNode) && !within(document.activeElement)) return;
      // A cell's field saves what it holds as it loses the focus.
      if (root.contains(document.activeElement)) /** @type {HTMLElement} */ (document.activeElement).blur();
      sel?.removeAllRanges();
    },
  }), [shared, tabId, tabBlocks, focusBlock]);
  /** "Copy as Markdown" over the selection the bar was raised for; the live one when it is still in the page. */
  const copySelection = () => {
    const range = selectionPick(blocksRoot.current)?.range ?? toolbar.range;
    const picked = selectionBlocks(blocksRoot.current, range, blocks);
    if (picked.length) onCopyBlocks(tab.id, picked);
  };
  const turnInto = (b, spec, text) => run([{ op: 'update', id: b.id, set: turnIntoSet(b, spec, text) }]);
  /** Put a block above `b` for its "/" line, the line cleared; a code block takes the caret. */
  const insertForLine = (b, type) => {
    const r = insertAboveOps(b, type);
    if (type !== 'code') { perform(r); return; }
    perform({ ...r, focus: null });
    const code = r.ops[0].blocks[0].id;
    requestAnimationFrame(() => blockEl(code)?.querySelector('textarea')?.focus());
  };

  // Images the person pastes, drops or picks: each kept beside the doc, then
  // put in after block `b` (in place of its "/" line, `forLine`), in order.
  const canImage = editable && !!onUploadImage;
  const insertImages = async (files, b, { forLine = false } = {}) => {
    const images = [...files].filter((f) => IMAGE_TYPES.test(f.type));
    if (!images.length || !canImage) return;
    let after = b?.id;
    if (forLine && b) {
      perform({ ops: b.text ? [{ op: 'update', id: b.id, set: { text: '' } }] : [], write: { id: b.id, text: '' } });
    }
    for (const file of images) {
      const src = await onUploadImage(file);
      if (!src) continue;
      const block = makeBlock('image', { src, alt: file.name.replace(/\.[^.]+$/, '') });
      run([{ op: 'insert', position: after ? (forLine ? { before: b.id } : { after }) : 'end', blocks: [block] }]);
      if (!forLine) after = block.id;
    }
  };

  const slashMenu = useSlashMenu({
    canAsk: !!onAskAgent,
    canImage,
    onChoose: (b, item) => {
      if (item.type === 'image') {
        pickFor.current = b;
        picker.current?.click();
      } else if (item.type === 'ask') {
        perform({ ops: b.text ? [{ op: 'update', id: b.id, set: { text: '' } }] : [], write: { id: b.id, text: '' } });
        setAskFor({ rect: handle(b.id)?.el()?.getBoundingClientRect(), blockIds: [b.id], quote: '', mode: 'write' });
      } else if (INSERTABLE.some((i) => i.type === item.type)) {
        insertForLine(b, item.type);
      } else {
        perform({
          ops: [{ op: 'update', id: b.id, set: turnIntoSet(b, item, '') }],
          write: { id: b.id, text: '' },
          focus: { id: b.id, where: 'start' },
        });
      }
    },
  });
  const { slash } = slashMenu;

  // A menu whose line has gone (Backspace on the "+" line) goes with it:
  // left open, nothing closed it but a scroll, and it took clicks on what lay under.
  useEffect(() => {
    if (slash && !blocks.some((b) => b.id === slash.blockId)) slashMenu.close();
  }, [slash, blocks, slashMenu]);

  // Scrolling the page closes the slash menu and the formatting bar: set up
  // when one opens (or the menu moves to another block), not on every render.
  const slashBlock = slash?.blockId;
  const toolbarOpen = !!toolbar;
  const closeSlash = slashMenu.close;
  useEffect(() => {
    if (!slashBlock && !toolbarOpen) return undefined;
    const scroller = root.current?.closest('.doc-scroll');
    if (!scroller) return undefined;
    const openedAt = Date.now();
    // Focusing a block can scroll it into view; that scroll is not the person's.
    const close = () => {
      if (Date.now() - openedAt < 300) return;
      closeSlash();
      setToolbar((t) => (t && t.mode === 'link' ? t : null));
    };
    scroller.addEventListener('scroll', close, { passive: true });
    return () => scroller.removeEventListener('scroll', close);
  }, [slashBlock, toolbarOpen, closeSlash, setToolbar]);

  // One ref callback per block for the canvas's life: a new one each render
  // had React detach and re-attach every block's handle on every render.
  const register = (id) => {
    if (!refCallbacks.current.has(id)) {
      refCallbacks.current.set(id, (h) => {
        if (h) handles.current.set(id, h);
        else handles.current.delete(id);
      });
    }
    return refCallbacks.current.get(id);
  };
  // A block that goes takes its callback with it: every block the agent
  // rewrites would otherwise leave one behind for the canvas's life.
  useEffect(() => {
    const ids = new Set(blocks.map((b) => b.id));
    for (const key of refCallbacks.current.keys()) if (!ids.has(key.replace(/:title$/, ''))) refCallbacks.current.delete(key);
  }, [blocks]);

  // Entering comment mode saves what was typed and takes the caret out of the page.
  useEffect(() => {
    if (!commenting) return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && root.current?.contains(active)) active.blur();
    handles.current.forEach((h) => h.flush());
    slashMenu.close();
    setMenu((m) => ({ ...m, open: false }));
    setAskFor((a) => (a && a.mode !== 'comment' ? null : a));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [commenting]);

  // In comment mode a click on a block is a comment on it (the click does
  // nothing else: a link is not followed, a chart's button not pressed), and
  // a click that ends a selection is a comment on the words selected.
  const commentOnClick = (e) => {
    const target = e.target instanceof Element ? e.target : null;
    // The comment box itself sits in the page.
    if (!target || target.closest('.doc-float')) return;
    // A selection across blocks ends in a click on the page, not on a block.
    const pick = selectionPick(root.current);
    const el = target.closest('[data-block-id]');
    if (!pick && !el) return;
    e.preventDefault();
    e.stopPropagation();
    setToolbar(null);
    setAskFor(pick
      ? { rect: pick.range.getBoundingClientRect(), blockIds: pick.blockIds, quote: pick.quote, mode: 'comment' }
      : { rect: el.getBoundingClientRect(), blockIds: [el.dataset.blockId], quote: '', mode: 'comment' });
  };
  const commentable = commenting && !!onComment;

  // Arrows hop over a locked block's text: it takes no caret.
  const textBlocks = blocks.filter((b) => isTextBlock(b) && !locked.has(b.id));
  const neighborText = (id, dir) => {
    const i = textBlocks.findIndex((b) => b.id === id);
    return textBlocks[i + dir] || null;
  };

  // ── Typing in a text block ──────────────────────────────────────────

  const onKeyDown = (b, i) => (e, api) => {
    const el = api.el;
    if (slashMenu.onKeyDown(e, b)) return;
    const format = formatShortcut(e);
    if (format) {
      e.preventDefault();
      if (format !== 'link') applyInlineFormat(format, el);
      else {
        const sel = window.getSelection();
        if (sel && !sel.isCollapsed) setToolbar((t) => t && { ...t, mode: 'link' });
      }
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); perform(enterOps(b, splitAtCaret(el), { together })); return; }
    if (e.key === 'Backspace' || e.key === 'Delete') {
      const st = caretState(el);
      const r = e.key === 'Backspace'
        ? st.atStart && backspaceOps(blocks, i, api.read(), { together })
        : st.atEnd && deleteOps(blocks, i, api.read(), { together });
      if (r) { e.preventDefault(); perform(r); }
      return;
    }
    if (e.key === 'Tab' && isListBlock(b)) {
      e.preventDefault();
      const ops = indentOps(b, e.shiftKey ? -1 : 1, api.read());
      if (ops) run(ops);
      return;
    }
    // With Shift the selection carries on into the next block: the browser's own.
    const hop = e.shiftKey ? 0 : e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
    if (hop && caretOnEdgeLine(el, hop < 0 ? 'top' : 'bottom')) {
      const to = neighborText(b.id, hop);
      if (to) { e.preventDefault(); api.flush(); handle(to.id)?.focus(hop < 0 ? 'end' : 'start'); }
    }
    // ArrowLeft at a to-do's start: the browser stops beside the box, so step to the block above.
    if (e.key === 'ArrowLeft' && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey && b.type === 'task' && caretState(el).atStart) {
      const to = neighborText(b.id, -1);
      if (to) { e.preventDefault(); api.flush(); handle(to.id)?.focus('end'); }
    }
  };

  const onInput = (b) => (e, api) => {
    const el = api.el;
    const plain = el.textContent || '';
    if (b.type === 'paragraph') {
      if (plain === '---' || plain === '***') { perform(insertAboveOps(b, 'divider')); return; }
      if (plain === '```') { insertForLine(b, 'code'); return; }
      const hit = matchShortcut(plain, api.read());
      if (hit && caretOffset(el) === hit.at) {
        slashMenu.close();
        perform({
          ops: [{ op: 'update', id: b.id, set: turnIntoSet(b, hit.spec, hit.text) }],
          write: { id: b.id, text: hit.text },
          focus: { id: b.id, where: 'start' },
        });
        return;
      }
    }
    slashMenu.onInput(b, plain, el);
  };

  const onPaste = (b) => (e, text) => {
    const ops = pasteOps(b, text, !(handle(b.id)?.read() || '').trim());
    if (!ops) return false;
    e.preventDefault();
    run(ops);
    return true;
  };

  const editProps = (b, i, canEdit) => ({
    ref: register(b.id),
    value: b.text || '',
    editable: canEdit,
    dataBlock: b.id,
    leaf: 'text',
    // A block someone else took away commits as it goes, when its handle is no longer here to say what it showed.
    onCommit: (text, was) => run([{ op: 'update', id: b.id, set: { text }, ...(together ? { was: { text: was } } : {}) }]),
    onKeyDown: onKeyDown(b, i),
    onInput: onInput(b),
    onPaste: onPaste(b),
    onPasteImages: canImage ? (files) => insertImages(files, b) : undefined,
    onBlur: () => {
      const timer = setTimeout(() => { blurTimers.current.delete(timer); slashMenu.closeFor(b.id); }, 120);
      blurTimers.current.add(timer);
    },
  });

  // ── The page ────────────────────────────────────────────────────────

  const askAgent = (request) => {
    const target = askFor;
    setAskFor(null);
    setToolbar(null);
    if (!target || !request.trim()) return;
    // What was typed in them is saved now: once they lock, a commit is refused.
    target.blockIds.forEach((id) => { handle(id)?.flush(); handle(titleKey(id))?.flush(); });
    // A send that fails has nothing more to do here: its blocks unlock (DocPane), the box is gone.
    Promise.resolve(onAskAgent?.({ blockIds: target.blockIds, quote: target.quote, request: request.trim(), tabId: tab.id, mode: target.mode }))
      .catch(() => {});
  };

  // The draft stays open until the comment posts. Posting failures appear
  // in the Comments panel. A second Enter while posting adds nothing.
  const comment = async (text) => {
    const target = askFor;
    if (!target || !text.trim() || posting.current) return;
    posting.current = true;
    try {
      const ok = await onComment?.({ tab: tab.id, blockIds: target.blockIds, quote: target.quote, text: text.trim() });
      if (ok) {
        setAskFor(null);
        setToolbar(null);
      }
    } finally {
      posting.current = false;
    }
  };

  const addBelow = (b) => {
    const nb = makeBlock('paragraph');
    run([{ op: 'insert', position: { after: b.id }, blocks: [nb] }]);
    focusBlock(nb.id, 'start', (h) => { const el = h.el(); if (el) slashMenu.openUnder(nb.id, el); });
  };

  const startWriting = () => {
    const last = blocks[blocks.length - 1];
    if (last && last.type === 'paragraph' && !last.text) {
      handle(last.id)?.focus('start');
      return;
    }
    const nb = makeBlock('paragraph');
    run([{ op: 'insert', position: 'end', blocks: [nb] }]);
    focusBlock(nb.id, 'start');
  };

  const title = single ? doc.title : tab.title;
  const commitTitle = (next) => {
    const t = next.trim();
    if (!t) return false; // a doc keeps a name: the old one comes back
    if (t !== title) run([single ? { op: 'rename_doc', title: t } : { op: 'rename_tab', tab: tab.id, title: t }]);
  };

  const renderBlock = (b, i) => {
    const canEdit = editable && !locked.has(b.id);
    if (isTextBlock(b)) {
      return (
        <TextBlock block={b} edit={editProps(b, i, canEdit)} titleRef={register(titleKey(b.id))} editable={canEdit} number={numbers[b.id]}
          lonely={blocks.length === 1} onOps={run} />
      );
    }
    const content = renderOther(b, canEdit);
    if (!content) return null;
    // Not text: the root's editing stops here, and a table's cells or a code
    // block's text are editables of their own again. A page that can't be edited
    // has the same elements, so a block keeps its state (a chart's data view, a
    // diagram's code) when comment mode starts and ends.
    return (
      <EditRootContext.Provider value={null}>
        <div className="doc-island" contentEditable={editable ? false : undefined}>{content}</div>
      </EditRootContext.Provider>
    );
  };

  const renderOther = (b, canEdit) => {
    switch (b.type) {
      case 'table': return <TableBlock block={b} editable={canEdit} onOps={run} />;
      case 'chart': return (
        <ChartBlock block={b} tab={tab} editable={canEdit} locked={locked} onOps={run} onShowTable={showBlock} />
      );
      case 'metrics': return <MetricsBlock block={b} editable={canEdit} onOps={run} />;
      case 'code': return <CodeBlock block={b} editable={canEdit} onOps={run} />;
      case 'image': return <ImageBlock block={b} editable={canEdit} onOps={run} />;
      case 'divider': return <DividerBlock />;
      case 'pending': return <PendingBlock block={b} live={agentLive} />;
      default: return null;
    }
  };

  const askTargets = new Set(askFor?.blockIds || []);
  // A selection across blocks takes a table, chart or code block whole: show it as selected.
  const spanned = toolbar && !toolbar.editable && toolbar.blockIds.length > 1 ? new Set(toolbar.blockIds) : NO_CHANGES;

  // A file dragged over the page: images land after the block they're dropped on.
  const dragHasImages = (e) => canImage && [...(e.dataTransfer?.items || [])].some((i) => i.kind === 'file' && IMAGE_TYPES.test(i.type));
  const onDragOver = (e) => { if (dragHasImages(e)) e.preventDefault(); };
  const onDrop = (e) => {
    const files = [...(e.dataTransfer?.files || [])].filter((f) => IMAGE_TYPES.test(f.type));
    if (!canImage || !files.length) return;
    e.preventDefault();
    const id = e.target instanceof Element ? e.target.closest('[data-block-id]')?.dataset.blockId : null;
    insertImages(files, blocks.find((b) => b.id === id) || blocks[blocks.length - 1]);
  };

  return (
    <div className={`doc-page ${commentable ? 'doc-page--commenting' : ''}`} ref={root} onDragOver={onDragOver} onDrop={onDrop}
      onCompositionStart={(e) => shared?.setComposing(selectionSpan(blocksRoot.current).leaf || e.target)} onCompositionEnd={() => shared?.setComposing(null)}
      onClickCapture={commentable ? commentOnClick : undefined}>
      {canImage && (
        <input ref={picker} type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden
          onChange={(e) => {
            const files = [...e.target.files];
            e.target.value = '';
            const b = pickFor.current;
            pickFor.current = null;
            if (b) insertImages(files, b, { forLine: true });
          }} />
      )}
      <PageHead
        title={title}
        editable={editable}
        onCommit={commitTitle}
        onEnter={() => {
          const first = blocks.find(isTextBlock);
          if (first) handle(first.id)?.focus('start');
          else startWriting();
        }}
        updatedAt={doc.updated_at}
        byAgent={blocks.some((b) => b.by === 'agent')}
        onAddTab={editable && single ? onAddTab : undefined}
        nameNow={editable && nameTitle}
        onNamed={onNamed}
      />

      <EditRootContext.Provider value={editRoot.context}>
        <div className="doc-blocks" ref={blocksRoot} contentEditable={editable || undefined} suppressContentEditableWarning
          {...(editable ? {
            // The root holds the focus, so it is what a screen reader reads: the
            // page's text box, and while the "/" menu is open, its active item.
            role: 'textbox', 'aria-multiline': 'true', 'aria-label': title,
            ...(slash ? {
              'aria-controls': slashId,
              'aria-activedescendant': slashMenu.items[slash.index] ? slashOptionId(slashId, slash.index) : undefined,
            } : {}),
          } : {})}
          {...editRoot.rootProps}>
          {blocks.map((b, i) => { const isLocked = locked.has(b.id); return (
            <div
              key={b.id}
              data-block-id={b.id}
              className={`doc-block doc-block--${b.type} ${flash[b.id] ? 'doc-block--flash' : ''} ${askTargets.has(b.id) || highlighted.has(b.id) || (spanned.has(b.id) && !isTextBlock(b)) ? 'doc-block--selected' : ''} ${changed.has(b.id) ? 'doc-block--changed' : ''} ${commented.has(b.id) ? 'doc-block--commented' : ''} ${isLocked ? 'doc-block--locked' : ''}`}
              aria-busy={isLocked || undefined}
            >
              {isLocked ? <LockedGutter /> : editable && (
                <BlockGutter
                  label={blockLabel(b)}
                  open={menu.open && menu.id === b.id}
                  onOpenChange={(o) => setMenu((m) => (o ? { id: b.id, open: true } : m.id === b.id ? { ...m, open: false } : m))}
                  onAdd={() => addBelow(b)}
                  items={menu.id === b.id ? blockMenuItems({
                    blocks,
                    index: i,
                    onOps: run,
                    readText: () => handle(b.id)?.read() ?? b.text,
                    turnInto: (spec, text) => turnInto(b, spec, text),
                    askAgent: onAskAgent && (() => setAskFor({
                      rect: blockEl(b.id)?.getBoundingClientRect(), blockIds: [b.id], quote: blockPlainText(b).slice(0, 600), mode: 'edit',
                    })),
                    copy: onCopyBlocks && (() => {
                      const picked = blockCopy(blocksRoot.current, b);
                      if (picked.length) onCopyBlocks(tab.id, picked);
                    }),
                  }) : NO_ITEMS}
                />
              )}
              {renderBlock(b, i)}
            </div>
          ); })}
        </div>
      </EditRootContext.Provider>
      {shared?.presence && <Cursors rootRef={blocksRoot} blocks={blocks} presence={shared.presence} />}

      {editable && (
        <div className="cursor-text" style={{ minHeight: 120 }} onMouseDown={(e) => { e.preventDefault(); startWriting(); }} aria-hidden="true">
          {/* A tab with nothing in it yet (one just added from the rail) said nothing at all. */}
          {!blocks.length && <p className="doc-empty-hint">{t('block.startWriting')}</p>}
        </div>
      )}

      {slash && (
        <SlashMenu
          id={slashId}
          items={slashMenu.items}
          query={slash.query}
          index={slash.index}
          // Measured from the block as it stands when placed: a rect kept from
          // the keystroke that opened the menu goes stale once the page reflows.
          rect={() => handle(slash.blockId)?.el()?.getBoundingClientRect() || slash.rect}
          onHover={slashMenu.hover}
          onPick={(it) => { const b = blocks.find((x) => x.id === slash.blockId); if (b) slashMenu.choose(b, it); }}
        />
      )}

      {toolbar && !askFor && toolbar.rect && !commenting && (
        <FloatingToolbar
          toolbar={toolbar}
          canFormat={editable && !!toolbar.editable && !toolbar.editable.dataset.plain && !toolbar.blockIds.some((id) => locked.has(id))}
          canAsk={!!onAskAgent}
          onLinkMode={() => setToolbar({ ...toolbar, mode: 'link' })}
          onClose={() => setToolbar(null)}
          onAsk={() => setAskFor({ rect: toolbar.rect, blockIds: toolbar.blockIds, quote: toolbar.quote, mode: 'edit' })}
          onComment={onComment && (() => setAskFor({ rect: toolbar.rect, blockIds: toolbar.blockIds, quote: toolbar.quote, mode: 'comment' }))}
          onCopy={onCopyBlocks && copySelection}
        />
      )}

      {askFor && askHandler && (
        <AskAgent key={`${askFor.mode}:${askFor.blockIds.join(',')}`} target={askFor}
          onSubmit={askFor.mode === 'comment' ? comment : askAgent} onCancel={() => closeAsk(askFor)} />
      )}
    </div>
  );
}
