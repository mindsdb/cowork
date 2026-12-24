// The options menu beside a block, decided without React: which options it
// offers, and what each does. BlockGutter draws it, with the icons.
import { CALLOUT_TONES, TURN_INTO } from './menuOps';
import { type DocBlock, isTextBlock, newId } from './blockIdentity';
import { sharedTranslator } from '../../../lib/i18n';

const tr = sharedTranslator('docs');

/**
 * The options for `blocks[i]`, each a `key` and `label` and what choosing it
 * does: `ops` to send, a TURN_INTO spec to `turnInto`, `ask` (offered only
 * with `canAsk`) to open "Edit with agent" on it, or `copy` (offered only with
 * `canCopy`) to copy it as Markdown. `{ divider: true }` between groups.
 */
export function blockMenu(blocks: DocBlock[], i: number, { canAsk = false, canCopy = false } = {}) {
  const b = blocks[i];
  const items = [];
  if (isTextBlock(b)) {
    items.push({ key: 'turn', label: tr('menu.turnInto'), submenu: TURN_INTO.map((t) => ({ key: t.key, label: tr(`insert.item.${t.key}`), turnInto: t })) });
  }
  if (b.type === 'callout') {
    items.push({
      key: 'tone', label: tr('menu.calloutColor'), submenu: CALLOUT_TONES.map((tone) => ({
        key: tone, label: tr(`tone.${tone}`), ops: [{ op: 'update', id: b.id, set: { tone } }],
      })),
    });
  }
  if (canAsk) items.push({ key: 'ask', label: tr('menu.editWithAgent'), ask: true });
  items.push({ divider: true });
  // A copy is a new block: the server's stamps (the rev it was last written
  // at, and by whom) are the original's, not its.
  const { v: _rev, by: _by, ...copy } = structuredClone(b);
  items.push({
    key: 'dup', label: tr('menu.duplicate'),
    ops: [{ op: 'insert', position: { after: b.id }, blocks: [{ ...copy, id: newId('b_') }] }],
  });
  if (canCopy) items.push({ key: 'copy', label: tr('export.copyMarkdown'), copy: true });
  if (i > 0) items.push({ key: 'up', label: tr('menu.moveUp'), ops: [{ op: 'move', ids: [b.id], position: { before: blocks[i - 1].id } }] });
  if (i < blocks.length - 1) {
    items.push({ key: 'down', label: tr('menu.moveDown'), ops: [{ op: 'move', ids: [b.id], position: { after: blocks[i + 1].id } }] });
  }
  items.push({ divider: true });
  items.push({ key: 'del', label: tr('menu.delete'), danger: true, ops: [{ op: 'delete', target: [b.id] }] });
  return items;
}
