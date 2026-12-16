/*
 * The dense row: a 40px line with no box. On the left, an optional lead
 * (such as the Inbox's priority), the state dot when the row has a state
 * (a Library page has none), the name and the muted
 * context, which takes the room left and ends in an ellipsis. On the right,
 * at most four chips 6px apart, an optional due column, an optional action
 * such as Open Terminal, the time column, then anything that follows the time,
 * such as a cost column and the row's menu.
 *
 * A row grows a second line when it has a detail: what the chips can't say,
 * such as a prompt that waits in the agent's terminal. The detail starts under
 * the name and the row grows to fit it; a row with no detail stays 40px, unless
 * its screen wraps the group below.
 * The first line keeps its elements when a detail comes or goes, so a button
 * in it that has focus, such as Resume when its failure shows, keeps it.
 *
 * The name, the context and the chips sit in one group, which draws no box of
 * its own, so they line up with the row's other parts. A screen whose rows
 * hold more than a line can give the group a box and wrap it, as a work
 * item's agents do.
 *
 * The row is a div, never a button, because a chip in it can take focus.
 * Every other prop (onClick, role, tabIndex, aria-*) goes onto that div, so
 * the screen decides how the row opens.
 */
import { Fragment, type ComponentPropsWithRef, type ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { StateDot, type DotState } from './StateDot';
import './parts.css';

/* Zero to four chips; a fifth doesn't compile. */
export type RowChips =
  | readonly []
  | readonly [ReactNode]
  | readonly [ReactNode, ReactNode]
  | readonly [ReactNode, ReactNode, ReactNode]
  | readonly [ReactNode, ReactNode, ReactNode, ReactNode];

export interface DenseRowProps extends Omit<ComponentPropsWithRef<'div'>, 'children'> {
  lead?: ReactNode;
  /* No state: the row draws no dot. */
  state?: DotState;
  name: ReactNode;
  context?: ReactNode;
  chips?: RowChips;
  due?: ReactNode;
  /* Sits before the time column, such as Open Terminal. */
  action?: ReactNode;
  time: ReactNode;
  /* Follows the time column, such as a cost column and the row's menu. */
  trailing?: ReactNode;
  /* The second line, under the name. */
  detail?: ReactNode;
}

export function DenseRow({ lead, state, name, context, chips = [], due, action, time, trailing, detail, className, ...rest }: DenseRowProps) {
  // A slot may hold nothing, as a chip that returns null for its row does.
  const shown = chips.filter(chip => chip !== null && chip !== undefined && chip !== false);
  const line = <>
    {lead}
    {state && <StateDot state={state} />}
    <span className="factory-row__main">
      <span className="factory-row__name">{name}</span>
      <span className="factory-row__context">{context}</span>
      {shown.length > 0 && (
        <span className="factory-row__chips">
          {shown.map((chip, slot) => <Fragment key={slot}>{chip}</Fragment>)}
        </span>
      )}
    </span>
    {due !== undefined && <span className="factory-row__due">{due}</span>}
    {action !== undefined && <span className="factory-row__action">{action}</span>}
    <span className="factory-row__time">{time}</span>
    {trailing}
  </>;
  const twoLines = detail !== undefined && detail !== null && detail !== false;
  return (
    <div className={cn('factory-row', twoLines && 'factory-row--detail', className)} {...rest}>
      <div className="factory-row__line">{line}</div>
      {twoLines && <div className="factory-row__detail">{detail}</div>}
    </div>
  );
}
