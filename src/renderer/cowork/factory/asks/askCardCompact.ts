import { createContext } from 'react';

/* A host part that draws a lone one-pick question as the stage's boards
   draw it: "Build asks" with its wait, the options as boxes side by side,
   and a one-line typed answer that sends on Enter, with no Send answer. The
   work item page's Answer popover and its Chat tab set it. Every other
   question, and every other host, keeps the full card. */
export const AskCardCompact = createContext(false);
