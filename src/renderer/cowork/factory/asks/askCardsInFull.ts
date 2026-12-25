import { createContext } from 'react';
import type { FactoryAsk } from './types';

/* The ask the stage row asks, whose card draws in the Answer popover while
   it is open, else at the Chat tab's end (StageCard in FactoryAskCards). It
   draws in full, except for a repeated group's row; a proposed external
   write that leads its group keeps its full preview. Its stage already shows
   this ask's refusal under the steps, and Details shows it in the modal. */
export const AskCardsInFull = createContext<FactoryAsk | null>(null);
