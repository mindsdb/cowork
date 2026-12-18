import type { ReactNode } from 'react';
import { withTextSlot } from '../../lib/textSlot';
import type { Translate } from '../inbox/inboxLabels';
import { terminalPromptLine, trustWaitLine, type PromptRow } from './agentsLabels';

/* A folder's path in a trust wait's line, in the line's own ink. */
const PATH = 'font-mono text-[11.5px]';

/* A terminal prompt's line (terminalPromptLine) as the Agents row and the
   agent's Chat draw it: a trust wait that names its folder by its path sets
   the path in code type, "Waiting to trust `~/code/cowork/docs`, inside
   mindsdb/cowork". null for any other line. `t` is the `factoryAgents`
   translator. */
export function terminalPromptText(t: Translate, row: PromptRow | null): ReactNode {
  const wait = trustWaitLine(t, row);
  if (wait === null || !wait.path) return terminalPromptLine(t, row);
  return withTextSlot(wait.words, <code className={PATH}>{wait.folder}</code>);
}
