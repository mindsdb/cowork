// The handles in the page margin beside a block: add a block below it, and its
// options menu (turn into, colour, ask the agent, duplicate, move, delete),
// whose options blockMenu decides. A block the agent is editing has a spinner
// there instead (LockedGutter).
import { ArrowDown, ArrowUp, ClipboardCopy, Copy, GripVertical, LoaderCircle, Plus, Trash2 } from 'lucide-react';
import { Icon } from '../ui/Icon';
import { Menu } from '../ui';
import { BLOCK_ICONS, TONE_ICONS } from './blockIcons';
import { blockMenu } from './blockMenu';
import { useTranslation } from '../../../lib/i18n';

const ICONS = { ...BLOCK_ICONS, ...TONE_ICONS, dup: Copy, copy: ClipboardCopy, up: ArrowUp, down: ArrowDown, del: Trash2 };

/** blockMenu's options as the Menu draws them: each with its icon, choosing it through `act`. */
function drawn(options, act) {
  return options.map(({ ops, turnInto, ask, copy, submenu, ...item }) => ({
    ...item,
    ...(ICONS[item.key] ? { icon: <Icon of={ICONS[item.key]} size={14} /> } : {}),
    ...(submenu ? { submenu: drawn(submenu, act) } : {}),
    ...(ops || turnInto || ask || copy ? { onClick: () => act({ ops, turnInto, ask, copy }) } : {}),
  }));
}

/**
 * The options for `blocks[index]`. `readText` is its text as typed so far,
 * `turnInto(spec, text)` converts it, `askAgent` (when the agent can be
 * asked) opens "Edit with agent" on it, `copy` (when the page can copy)
 * copies it as Markdown.
 */
export function blockMenuItems({ blocks, index, onOps, readText, turnInto, askAgent, copy }) {
  return drawn(blockMenu(blocks, index, { canAsk: !!askAgent, canCopy: !!copy }), (chosen) => {
    if (chosen.ops) onOps(chosen.ops);
    else if (chosen.turnInto) turnInto(chosen.turnInto, readText());
    else if (chosen.copy) copy();
    else askAgent();
  });
}

/** `label` names the block for its buttons ("Heading 2 “Risks”"). */
export default function BlockGutter({ label, open, onOpenChange, onAdd, items }) {
  const { t } = useTranslation('docs');
  return (
    <div className="doc-gutter" data-open={open} contentEditable={false}>
      <button type="button" className="doc-gutter__btn" aria-label={t('block.addBelow', { block: label })} onClick={onAdd}>
        <Icon of={Plus} size={14} />
      </button>
      <Menu
        open={open}
        onOpenChange={onOpenChange}
        ariaLabel={t('block.optionsMenu')}
        trigger={<button type="button" className="doc-gutter__btn" aria-label={t('block.options', { block: label })}><Icon of={GripVertical} size={14} /></button>}
        items={items}
      />
    </div>
  );
}

/** In place of the handles while the agent edits the block: it takes no edits until then. */
export function LockedGutter() {
  const { t } = useTranslation('docs');
  return (
    <div className="doc-gutter doc-gutter--locked" contentEditable={false} role="status" aria-label={t('block.agentEditing')}
      title={t('block.agentEditing')}>
      <Icon of={LoaderCircle} size={14} className="animate-spin motion-reduce:animate-none" />
    </div>
  );
}
