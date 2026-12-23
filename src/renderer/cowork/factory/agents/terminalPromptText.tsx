import type { ReactNode } from 'react';
import type { ClaudeTrustWaitFolder } from '../../../../shared/factory-contract';
import { withTextSlot } from '../../lib/textSlot';
import type { Translate } from '../inbox/inboxLabels';
import { recordsClaudeTrust } from '../projects/useClaudeTrust';
import { terminalPromptLine, trustWaitFolder, trustWaitLine, type PromptRow } from './agentsLabels';

/* A folder's path in a trust wait's line, in the line's own ink. */
const PATH = 'font-mono text-[11.5px]';

/* A terminal prompt's line (terminalPromptLine) as the Agents row and the
   agent's Chat draw it: a trust wait that names its folder by its path sets
   the path in code type, "Needs you to trust `~/code/cowork/docs`, inside
   mindsdb/cowork". null for any other line. `t` is the `factoryAgents`
   translator. */
export function terminalPromptText(t: Translate, row: PromptRow | null): ReactNode {
  const wait = trustWaitLine(t, row);
  if (wait === null || !wait.path) return terminalPromptLine(t, row);
  return withTextSlot(wait.words, <code className={PATH}>{wait.folder}</code>);
}

/* The first folder a Claude Code agent waits to trust (trustWaitFolder),
   while its line offers Answer beside Open Terminal: the Project's trust
   question answers at least one folder the agent waits on, the first or a
   later one (line_args.answerable_any), and this window's answers reach
   Claude Code (recordsClaudeTrust). null while only the agent's terminal
   answers its prompt. The Agents row, the coordinator's row and page, and
   the agent's Chat each offer Answer by it. */
export function trustWaitAnswer(row: PromptRow | null): ClaudeTrustWaitFolder | null {
  const folder = trustWaitFolder(row);
  return folder !== null && row !== null && row.line_args.answerable_any && recordsClaudeTrust() ? folder : null;
}

/* Answer's accessible name, from the first folder an agent waits to trust
   (trustWaitAnswer): that folder by its name while the Project's trust
   question answers it, else the agent, since the question it opens lists
   only the later folders. `t` is the `factory` translator. */
export function trustAnswerLabel(t: Translate, folder: ClaudeTrustWaitFolder, agent: string): string {
  return folder.answerable
    ? t('claudeTrust.row.answerLabel', { name: folder.name })
    : t('claudeTrust.row.answerLabelAgent', { agent });
}
