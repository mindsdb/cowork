import type { ReactNode } from 'react';
import './factory-workspace.css';

interface Props {
  title: string;
  children: ReactNode;
}

/* The centered column that holds the Start box: the heading, then the box. */
export function FactoryStartColumn({ title, children }: Props) {
  return (
    <div className="factory-start-column">
      <h1 className="factory-start-column__title">{title}</h1>
      {children}
    </div>
  );
}
