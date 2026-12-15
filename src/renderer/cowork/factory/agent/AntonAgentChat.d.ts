import type { JSX } from 'react';
import type { StartCatalog } from '../start/StartPicks';

export function AntonAgentChat(props: StartCatalog & {
  sessionId: string;
  projectId: string;
  projectedQuestionIds: readonly string[];
  active: boolean;
  ended: boolean;
  stopped: boolean;
  onOpenWorkItem?: () => void;
  flowAgent: string;
  name: string;
}): JSX.Element;
