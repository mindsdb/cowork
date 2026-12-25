// A batch of the server's log applied to the editor's copy of the doc (the
// server's own way: cowork-server tests/doc_edits.py, `applied`). Blocks and
// tabs a batch leaves alone stay the same objects.
import { hasField, runSteps } from './steps';
import { diffText } from './textEdit';

/** @typedef {import('../docModel').Doc} Doc */

/** @returns {Doc} */
export function applyBatch(doc, batch) {
  const out = batch.edits.reduce(applyLogged, doc);
  return { ...out, rev: batch.rev, ...(batch.at ? { updated_at: batch.at } : {}) };
}

/** `doc` with one edit of a batch applied. */
export function applyLogged(doc, edit) {
  const out = { ...doc, rev: edit.rev };
  if (edit.doc) {
    out.title = edit.doc.title;
    if (edit.doc.theme) out.theme = edit.doc.theme;
    else delete out.theme;
    const have = new Map(doc.tabs.map((t) => [t.id, t]));
    // A tab named for the first time starts empty; its blocks are in the edit's `tabs`.
    out.tabs = edit.doc.tabs.map((t) => ({ blocks: [], ...have.get(t.id), ...t }));
  }
  out.tabs = out.tabs.map((t) => (edit.tabs[t.id] ? withChanges(t, edit.tabs[t.id], edit) : t));
  return out;
}

function withChanges(tab, made, edit) {
  const after = runSteps(tab, made.steps);
  const blocks = new Map(after.blocks.map((b) => [b.id, b]));
  const change = (id, props) => blocks.set(id, { ...blocks.get(id), ...props });
  for (const { table, row, col, value } of made.cells) {
    const { rows } = blocks.get(table);
    change(table, { rows: rows.map((r) => (r.id === row ? { ...r, cells: { ...r.cells, [col]: value } } : r)) });
  }
  for (const { id, set, drop } of made.set) {
    const next = { ...blocks.get(id), ...set };
    for (const name of drop) delete next[name];
    blocks.set(id, next);
  }
  for (const id of made.touched) change(id, { v: edit.rev, by: edit.by });
  return { ...after, blocks: (made.order || after.blocks.map((b) => b.id)).map((id) => blocks.get(id)) };
}

const TEXT_FIELDS = ['text', 'title', 'code'];

/**
 * What became of the blocks and their text from `before` to `after`, as steps by
 * tab: enough to carry a waiting edit from the one doc to the other when nobody
 * says what happened between them.
 */
export function diffDocs(before, after) {
  const steps = {};
  for (const tab of after.tabs) {
    const old = before.tabs.find((t) => t.id === tab.id);
    if (!old || old.blocks === tab.blocks) continue;
    const found = diffBlocks(old.blocks, tab.blocks);
    if (found.length) steps[tab.id] = found;
  }
  return steps;
}

function diffBlocks(before, after) {
  const now = new Set(after.map((b) => b.id));
  const was = new Map(before.map((b) => [b.id, b]));
  const steps = [];
  let last = null;
  for (const b of before) {
    if (now.has(b.id)) last = b.id;
    else steps.push({ rm: b.id, after: last });
  }
  last = null;
  for (const b of after) {
    if (!was.has(b.id)) steps.push({ add: b.id, block: b, after: last });
    last = b.id;
  }
  for (const b of after) {
    const old = was.get(b.id);
    if (!old || old === b) continue;
    for (const field of TEXT_FIELDS) {
      if (!hasField(old, field) || !hasField(b, field)) continue;
      const ops = diffText(old[field] || '', b[field] || '');
      if (ops.length) steps.push({ edit: b.id, field, ops });
    }
  }
  return steps;
}
