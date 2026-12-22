import { createContext } from 'react';
import type { FactoryAsk } from './types';

/* The ask the stage row asks, whose card draws in the Answer popover while
   it is open, else at the Chat tab's end (StageCard in FactoryAskCards). It
   draws in full, except for a repeated group's row. Its stage already shows
   this ask's refusal under the steps. */
export const AskCardsInFull = createContext<FactoryAsk | null>(null);
