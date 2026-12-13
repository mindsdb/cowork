/*
 * The dense row: a 40px line with no box. On the left, an optional lead
 * (such as the Inbox's priority), the state dot, the name and the muted
 * context, which takes the room left and ends in an ellipsis. On the right,
 * at most four chips 6px apart, an optional due column and the time column.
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
  state: DotState;
  name: ReactNode;
  context?: ReactNode;
  chips?: RowChips;
  due?: ReactNode;
  time: ReactNode;
}

export function DenseRow({ lead, state, name, context, chips = [], due, time, className, ...rest }: DenseRowProps) {
  // A slot may hold nothing, as a chip that returns null for its row does.
  const shown = chips.filter(chip => chip !== null && chip !== undefined && chip !== false);
  return (
    <div className={cn('factory-row', className)} {...rest}>
      {lead}
      <StateDot state={state} />
      <span className="factory-row__name">{name}</span>
      <span className="factory-row__context">{context}</span>
      {shown.length > 0 && (
        <span className="factory-row__chips">
          {shown.map((chip, slot) => <Fragment key={slot}>{chip}</Fragment>)}
        </span>
      )}
      {due !== undefined && <span className="factory-row__due">{due}</span>}
      <span className="factory-row__time">{time}</span>
    </div>
  );
}
