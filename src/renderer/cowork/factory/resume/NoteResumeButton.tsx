/*
 * The note Resume an agent's page, the coordinator's title row and a queue's
 * hold line offer: it opens the agent's resume note before anything
 * relaunches or types (origin `page`). It shows for a row whose action is
 * `resume` and whose records stay, while the agent is Stopped or
 * Interrupted, or Idle after a quit cut its step (line `interrupted_step`).
 * A row whose transcript is gone offers Start new agent, as its Agents row
 * does. A Codex trust step offers its own Start or Resume (TrustStep), and
 * the sidecar refuses that preview, so the button never shows there.
 */
import { useRef, useState, type ReactNode } from 'react';
import { useTranslation } from '../../../lib/i18n';
import Button, { type ButtonSize, type ButtonVariant } from '../../components/ui/Button';
import type { InboxAgent } from '../inbox/inboxModel';
import { useAgentResume } from './AgentResume';

export type NoteResumeRow = Pick<InboxAgent, 'session_id' | 'state' | 'line_code' | 'action_code' | 'records_deleted' | 'trust_step'>;

/* Whether the row's note Resume applies. */
export function offersNoteResume(agent: NoteResumeRow | null | undefined): agent is NoteResumeRow {
  if (!agent || agent.action_code !== 'resume' || agent.records_deleted || agent.trust_step) return false;
  return agent.state === 'stopped' || agent.state === 'interrupted'
    || agent.line_code === 'interrupted_step' || agent.line_code === 'transcript_missing';
}

interface NoteResumeButtonProps {
  agent: NoteResumeRow;
  /* The agent's title, as its page names it, for the button's label. */
  name: string;
  size?: ButtonSize;
  variant?: ButtonVariant;
  icon?: ReactNode;
  className?: string;
  /* Drawn after the label, such as the stage row's ⌘↵ hint. */
  hint?: ReactNode;
  /* The key that presses it, which its host binds (aria-keyshortcuts). */
  keyShortcuts?: string;
}

/* The button keeps its look while its note is open and gains a box
   (resume-note.css). It turns off only while a confirmed resume sends. A
   click while its note is open closes the note. */
export function NoteResumeButton({ agent, name, size = 'sm', variant, icon, className, hint, keyShortcuts }: NoteResumeButtonProps) {
  const { t } = useTranslation('factory');
  const { t: agents } = useTranslation('factoryAgents');
  const { requestResume, busy, openAnchor, dismiss, popover } = useAgentResume();
  const [button, setButton] = useState<HTMLElement | null>(null);
  /* The window holds one note at a time, which another Resume may have opened. */
  const expanded = button !== null && openAnchor === button;
  /* A press on this button is outside the open note, so the note's own
     outside-press close can run before the click arrives. The click reads
     whether the note was open when the press came, and never reopens it. */
  const pressedOpen = useRef(false);
  const replacement = agent.line_code === 'transcript_missing';
  return <>
    <Button ref={setButton} size={size} variant={variant} className={'resume-note__button' + (className ? ' ' + className : '')} disabled={busy}
      aria-keyshortcuts={keyShortcuts}
      aria-label={replacement ? agents('resumeNote.startAgent') : t('agent.resumeAgent', { agent: name })}
      aria-haspopup="dialog" aria-expanded={expanded}
      onPointerDown={() => { pressedOpen.current = expanded; }}
      onClick={event => {
        event.stopPropagation();
        /* A keyboard click (detail 0) has no press before it. */
        const wasOpen = expanded || (event.detail > 0 && pressedOpen.current);
        pressedOpen.current = false;
        if (wasOpen) dismiss();
        else void requestResume(agent.session_id, { origin: 'page', anchor: event.currentTarget, agentName: name });
      }}>
      {icon}{icon && ' '}{replacement ? agents('resumeNote.startAgent') : t('agent.resume')}{hint}
    </Button>
    {popover}
  </>;
}
