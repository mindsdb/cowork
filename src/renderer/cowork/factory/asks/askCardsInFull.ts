import { createContext } from 'react';
import type { FactoryAsk } from './types';

/* The ask that opens the stage's Answer popover. The popover draws full
   cards except for a repeated group's row. Its stage already shows this
   ask's refusal under the steps. */
export const AskCardsInFull = createContext<FactoryAsk | null>(null);
