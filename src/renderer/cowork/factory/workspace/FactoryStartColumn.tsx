import type { ReactNode } from 'react';
import './factory-workspace.css';

interface Props {
  title: string;
  lead: string;
  children: ReactNode;
}

/* The centered column that holds the Start box, on the Welcome tab and the
   Start work tab alike, so the two screens keep one layout. */
export function FactoryStartColumn({ title, lead, children }: Props) {
  return (
    <div className="factory-start-column">
      <h1 className="factory-start-column__title">{title}</h1>
      <p className="factory-start-column__lead">{lead}</p>
      {children}
    </div>
  );
}
