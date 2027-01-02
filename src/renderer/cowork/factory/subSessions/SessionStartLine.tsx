import type { ReactNode } from 'react';

import { useTranslation } from '../../../lib/i18n';
import { UserTurn } from '../../components/chat/UserTurn';
import { MarkdownPlainText } from '../../components/markdown/MarkdownContent';
import { agentTitle } from '../agents/agentsLabels';
import { CoworkLine } from '../agent/CoworkLine';
import { useInboxSnapshot } from '../inbox/inboxSnapshot';
import type { SessionStartText } from './sessionStart';
import { sessionAndParent } from './sessionReport';
import { SessionQuote } from './SessionQuote';
import './new-session.css';

/* An agent's first line in its Chat. A session's says what it started with,
   and shows what the person selected and wrote as their own message. Every
   other agent's is Cowork's plain line. */
export function SessionStartLine({ sessionId, agentName, start, text, seq, children }: {
  sessionId: string | undefined;
  agentName: string;
  start: SessionStartText;
  /* The note every other agent's line shows. */
  text: string | null;
  seq?: number;
  children?: ReactNode;
}) {
  const { t } = useTranslation('factoryAgents');
  const snapshot = useInboxSnapshot();
  const session = sessionId === undefined ? null : sessionAndParent(snapshot, sessionId);
  const link = session?.agent.sub_session;
  if (!session || !link) return <CoworkLine line="start_line" agentName={agentName} text={text} seq={seq}>{children}</CoworkLine>;
  const agent = session.parent ? agentTitle(t, session.parent) : t('agents.' + link.root_agent, { ns: 'factoryInbox' });
  const with_ = link.fork_of !== null ? 'copy' : start.passage !== null ? 'selection' : 'findings';
  return <div className="factory-chat__line factory-session-start" data-seq={seq}>
    <p className="factory-chat__line-text">{t('session.start.started.' + with_, { session: agentName, agent })}</p>
    {(start.passage !== null || start.note !== null) && <UserTurn className="code-user-turn" content={start.note ?? ''}>
      {start.passage !== null && <SessionQuote text={start.passage} />}
      {start.note !== null && <MarkdownPlainText>{start.note}</MarkdownPlainText>}
    </UserTurn>}
    {children}
  </div>;
}
