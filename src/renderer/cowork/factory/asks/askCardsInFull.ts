import { createContext } from 'react';
import type { FactoryAsk } from './types';

/* The ask that opens the stage's Answer popover. Repeated groups use a row
   unless their representative needs a full external-write preview. The stage
   shows its ask's refusal under the steps, and Details shows it in the modal. */
export const AskCardsInFull = createContext<FactoryAsk | null>(null);
