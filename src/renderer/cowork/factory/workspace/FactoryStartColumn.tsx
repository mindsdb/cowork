import type { ReactNode } from 'react';
import './factory-workspace.css';

interface Props {
  title: string;
  children: ReactNode;
}

/* The centered column that holds the Start box, on the Welcome tab and the
   Start work tab alike, so the two screens keep one layout: the heading, then
   the box, as Main-TryIt-a and C-StartBox-k8a draw it. */
export function FactoryStartColumn({ title, children }: Props) {
  return (
    <div className="factory-start-column">
      <h1 className="factory-start-column__title">{title}</h1>
      {children}
    </div>
  );
}
