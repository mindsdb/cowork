import { createContext } from 'react';
import type { HandoffStart } from '../start/handoffStart';
import type { FactoryAsk } from './types';

/* The start of the next agent that the work item page's stage row shows, or
   null. The row says there that the start runs, or why it ended without its
   agent, so the page's rows under it don't say it again: while the start
   runs, the rows of the asks its click answers wait hidden, and once it
   ended, the ask's row leaves the reason to the stage row (FactoryAskCards,
   FactoryAskCard). */
export const StageStartContext = createContext<HandoffStart | null>(null);

/* The opening immediately after a signed Plan's No ticket choice. Its
   Start settings appear inline under that work item's stage line. */
export const TicketStartContext = createContext<FactoryAsk | null>(null);

/** Whether the start that `stage` shows runs and answers `ask`. */
export function answeredOnStage(stage: HandoffStart | null, ask: Pick<FactoryAsk, 'ask_id'>): boolean {
  return stage !== null && stage.end === null && stage.answers.includes(ask.ask_id);
}
