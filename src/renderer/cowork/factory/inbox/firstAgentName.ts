import { createContext } from 'react';
import type { FlowAgent } from '../../../../shared/factory-contract';

/* How the first agent's card (PreparedStartCard) tells the work item page's
   stage row (WorkItemStageRow) which agent its Start starts: the one of the
   kind the card shows, which the user can change there before any save, and
   null once the card leaves. */
export const NameFirstAgentContext = createContext<(agent: FlowAgent | null) => void>(() => {});
