// The "/" menu under a block: blocks to insert or to turn the line into. The
// block keeps the focus and drives it (arrows, Enter, Escape; see DocCanvas).
import Button from '../ui/Button';
import { Icon } from '../ui/Icon';
import FloatPanel from './FloatPanel';
import { BLOCK_ICONS } from './blockIcons';
import { useTranslation } from '../../../lib/i18n';
import type { SlashItem } from './menuOps';

export const slashOptionId = (menuId: string, index: number) => `${menuId}-${index}`;

export default function SlashMenu({ id, items, query, index, rect, onHover, onPick }: {
  id: string;
  items: SlashItem[];
  query: string;
  index: number;
  rect?: DOMRect;
  onHover: (index: number) => void;
  onPick: (item: SlashItem) => void;
}) {
  const { t } = useTranslation('docs');
  return (
    <FloatPanel id={id} rect={rect} gap={6} className="doc-slash" role="listbox" /* ds-ignore: caret-anchored; the block keeps focus */ aria-label={t('insert.label')}
      onMouseDown={(e) => e.preventDefault()}>
      {items.length === 0 && <div className="doc-slash__empty">{t('insert.noMatch', { query })}</div>}
      {items.map((it, idx) => (
        <div key={it.key}>
          {(idx === 0 || items[idx - 1].group !== it.group) && <div className="doc-slash__group">{it.group}</div>}
          <Button variant="menu-item" id={slashOptionId(id, idx)} className="doc-slash__item" role="option"
            aria-selected={idx === index} data-active={idx === index}
            onMouseEnter={() => onHover(idx)} onClick={() => onPick(it)}>
            <span className="doc-slash__icon"><Icon of={BLOCK_ICONS[it.key]} size={16} /></span>
            {it.label}
            {it.hint && <span className="doc-slash__hint">{it.hint}</span>}
          </Button>
        </div>
      ))}
    </FloatPanel>
  );
}
