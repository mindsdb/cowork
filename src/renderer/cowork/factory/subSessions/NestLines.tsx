/* A nested row's connector: the elbow from the row it nests under, and the
   lines that run past it to later rows. The list that draws it sets the
   distances (session-tree.css). */
import type { CSSProperties } from 'react';
import type { NestPlace } from './sessionTree';
import './session-tree.css';

function at(level: number): CSSProperties {
  return { '--nest-level': level } as CSSProperties;
}

export function NestLines({ place }: { place: NestPlace }) {
  return <span aria-hidden="true">
    {place.passes.map(level => <span key={level} className="factory-nest__line" style={at(level)} />)}
    <span className="factory-nest__elbow" data-first={place.first || undefined} style={at(place.level)} />
    {place.continues && <span className="factory-nest__line factory-nest__line--on" style={at(place.level)} />}
  </span>;
}
