import type { ReactNode } from 'react';

/* `warning`: amber, for a line about the draft the user may need to act on,
   such as a newer version or a draft the window can't keep. `neutral`: the
   raised surface, for a line that only reports, such as a restored draft or
   two saves that ran at once. */
export type EditNoticeTone = 'warning' | 'neutral';

export interface EditNoticeProps {
  children: ReactNode;
  tone: EditNoticeTone;
  /* Buttons that act on the line, drawn at its end. */
  actions?: ReactNode;
  /* No role inside one of the page's status regions, which announces the
     line. A line outside them, such as the clash view's, passes `alert` to
     announce itself. */
  role?: 'alert';
}

/* The amber line is the canvas's conflict line: a 6% warning fill under a
   35% warning border, lighter and sharper than the theme's warning box. */
const TONE_CLASSES: Record<EditNoticeTone, string> = {
  warning: 'border-[color-mix(in_srgb,var(--warning)_35%,transparent)] bg-[color-mix(in_srgb,var(--warning)_6%,transparent)] text-warning-text',
  neutral: 'border-line-2 bg-surface-2 text-ink-2',
};

/* One line of an edit's notices, in the canvas's conflict-line look: 13px
   text in a 10px-round box, with no icon and its buttons at the line's end.
   The text takes the room beside the buttons and wraps there, so a long
   sentence keeps its buttons on its row. Only a pane too narrow for 16rem
   of text beside them moves the buttons under it. */
export function EditNotice({ children, tone, actions, role }: EditNoticeProps) {
  return <div role={role} className={`flex flex-wrap items-center gap-2.5 rounded-[10px] border border-solid px-3 py-2.5 font-body text-[13px] ${TONE_CLASSES[tone]}`}>
    <span className="min-w-0 flex-[1_1_16rem]">{children}</span>
    {actions && <span className="ml-auto flex shrink-0 items-center gap-2.5">{actions}</span>}
  </div>;
}
