import { useEffect, useRef, useState, type ReactNode } from 'react';

import { useTranslation } from '../../lib/i18n';
import { cn } from '../lib/cn';
import Ico from './Icons';
import { Button, Input, Menu } from './ui';
import type { MenuItems } from './ui/Menu';

/** What a task's row says about it: work in motion, a result nobody has opened, or something that needs the user. */
export interface TaskMarkState {
  tone: 'working' | 'new' | 'quiet' | 'warning' | 'danger';
  label: string;
  /** Spell the label out beside the dot, for a state the user has to act on. */
  showLabel?: boolean;
}

const DOT = {
  new: 'bg-accent',
  quiet: 'bg-[var(--ink-3)]',
  warning: 'bg-[var(--warning)]',
  danger: 'bg-[var(--danger)]',
};

/** Motion is a ring and a state is a dot, so the two still differ when animation is off. */
export function TaskMark({ tone, label, showLabel = false }: TaskMarkState) {
  const mark = tone === 'working'
    ? <span className="recent-row__spinner" />
    : <span className={cn('w-1.5 h-1.5 shrink-0 rounded-full', DOT[tone])} />;
  if (showLabel) {
    return (
      <>
        {mark}
        <span className={cn('min-w-0 truncate', tone === 'warning' && 'text-[var(--warning)]', tone === 'danger' && 'text-[var(--danger)]')}>{label}</span>
      </>
    );
  }
  return <span role="img" aria-label={label} title={label} className="inline-flex shrink-0">{mark}</span>;
}

/** The title as a text box: Enter or leaving it saves, Escape does not. */
function RenameBox({ title, onDone }: { title: string; onDone: (next: string | null) => void }) {
  const { t } = useTranslation('shell');
  const [draft, setDraft] = useState(title);
  // Enter and Escape both unmount the box, whose blur must not finish it again.
  const done = useRef(false);
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => { box.current?.focus(); box.current?.select(); }, []);
  const finish = (next: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(next);
  };
  return (
    <Input
      ref={box}
      size="sm"
      value={draft}
      onChange={setDraft}
      aria-label={t('sidebar.renameTask')}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); finish(draft.trim()); }
        else if (event.key === 'Escape') { event.preventDefault(); finish(null); }
      }}
      onBlur={() => finish(draft.trim())}
      spellCheck={false}
      autoCapitalize="none"
      autoCorrect="off"
    />
  );
}

export interface SidebarTaskRowProps {
  title: string;
  /** Muted text after the title, such as a schedule's run count. */
  suffix?: ReactNode;
  /** The row's accessible name, when it says more than its title and mark. */
  label?: string;
  /** Shown on hover, since the row cuts a long title short. */
  tooltip?: string;
  mark?: TaskMarkState | null;
  /** What a row without a mark shows at its end: its age, or nothing. */
  aside?: string | null;
  selected?: boolean;
  archived?: boolean;
  onOpen: () => void;
  menuLabel: string;
  /** The row's actions; none, and it has no menu. `rename` edits the title in place. */
  menuItems?: ((rename: () => void) => MenuItems) | null;
  onRename?: (title: string) => void;
}

/** One task in the sidebar, in Cowork and Code Mode: its title, one mark, and its menu on hover or focus. */
export function SidebarTaskRow({
  title, suffix, label, tooltip = title, mark, aside, selected = false, archived = false, onOpen, menuLabel, menuItems, onRename,
}: SidebarTaskRowProps) {
  const [renaming, setRenaming] = useState(false);

  if (renaming) {
    return (
      <RenameBox
        title={title}
        onDone={(next) => {
          setRenaming(false);
          if (next && next !== title.trim()) onRename?.(next);
        }}
      />
    );
  }

  return (
    <div className={cn('recent-row', selected && 'is-selected', archived && 'is-archived', mark && 'has-mark', (mark || aside) && 'has-aside')}>
      <button
        type="button"
        className="recent-item"
        onClick={onOpen}
        aria-current={selected ? 'page' : undefined}
        aria-label={label}
        title={tooltip}
      >
        <span className="recent-row__title">{title}{suffix}</span>
        {(mark || aside) && <span className="recent-row__aside">{mark ? <TaskMark {...mark} /> : aside}</span>}
      </button>
      {menuItems && (
        <Menu
          side="bottom"
          align="end"
          width={220}
          ariaLabel={menuLabel}
          trigger={(
            <Button icon size="xxs" variant="subtle" className="recent-row__menu" aria-label={menuLabel}>
              {Ico.moreVert(12)}
            </Button>
          )}
          items={menuItems(() => setRenaming(true))}
        />
      )}
    </div>
  );
}
