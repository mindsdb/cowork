import type { ReactNode } from 'react';
import { useTranslation } from '../../../lib/i18n';
import type { CoworkLineKind } from './chatModel';
import './hosted-chat.css';

const LINE_KEYS: Readonly<Record<CoworkLineKind, string>> = {
  wrap_up: 'agent.chatView.lines.wrapUp',
  unseen_prompt: 'agent.chatView.lines.unseenPrompt',
  mail: 'agent.chatView.lines.mail',
  peer_message: 'agent.chatView.lines.peerMessage',
  task_notification: 'agent.chatView.lines.taskNotification',
  resume: 'agent.chatView.lines.resume',
  start_line: 'agent.chatView.lines.started',
};

/* A turn the user's own prompt didn't open, as every agent's chat draws it:
   what opened it, with `text` under it, such as a Send back's note. */
export function CoworkLine({ line, agentName, text, seq, children }: {
  line: CoworkLineKind;
  agentName: string;
  text: string | null;
  /* The event's seq, in a chat drawn from session events. */
  seq?: number;
  children?: ReactNode;
}) {
  const { t } = useTranslation('factory');
  return <div className="factory-chat__line" data-seq={seq}>
    <p className="factory-chat__line-text">{t(LINE_KEYS[line], { agent: agentName })}</p>
    {text !== null && <p className="factory-chat__line-prompt">{text}</p>}
    {children}
  </div>;
}
