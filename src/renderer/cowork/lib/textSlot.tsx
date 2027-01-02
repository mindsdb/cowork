import type { ReactNode } from 'react';

/* Stands in for one value in a translated sentence, so each language keeps
   its own word order around a value that renders as an element. */
export const TEXT_SLOT = '\u0000';

/* A sentence translated with TEXT_SLOT as its value, with `value` drawn where
   the slot sits. */
export function withTextSlot(text: string, value: ReactNode): ReactNode {
  const [before, after = ''] = text.split(TEXT_SLOT);
  return <>{before}{value}{after}</>;
}
