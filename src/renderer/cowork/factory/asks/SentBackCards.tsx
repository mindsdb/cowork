/*
 * A Send back's redo, while it waits on the person: the note the person
 * sent back, in its own card, and, where an extra folder kept the redo from
 * starting, a red card that says so, as D-NextMore-SentBack-eng5651 draws
 * them side by side.
 *
 * The note is the redo's start line after the opening words for its harness
 * (the sidecar writes "<head>\n<note>"), and its time is the Send back's
 * (`handoff.sent_back_at`), since the ask's `opened_at` moves at each reopen.
 * The refused card names the folder the sidecar kept on the reopened ask
 * (`launch_failure_folder`). A retry the folder still stops writes nothing,
 * so the row's Start stays on, and the card says to start again once the
 * folder is back. Edit the note opens the redo's start line, whose edit the
 * go records with the start (start_line_for_harness in cowork-server).
 */
import { CircleX } from 'lucide-react';
import { host } from '../../../platform/host';
import { currentLocale, useTranslation } from '../../../lib/i18n';
import type { FlowAgent } from '../../../../shared/factory-contract';
import Button from '../../components/ui/Button';
import { stepTimeLabel } from '../inbox/inboxLabels';
import { useNow } from '../inbox/useNow';
import { useOpenFactoryProjectSettings } from '../projectSettings/FactoryProjectSettings';
import { displayFolder } from '../../terminal/userTerminalLabels';
import type { FactoryAsk } from './types';

/** The note a Send back's redo carries on its start line, or null. */
export function sentBackNote(ask: FactoryAsk): string | null {
  const proposal = ask.proposal;
  if (ask.handoff?.kind !== 'next' || !ask.handoff.sent_back || !proposal?.start_line) return null;
  const line = proposal.start_line;
  const head = proposal.start_line_heads?.[proposal.harness ?? 'claude_code'];
  const note = head !== undefined && line.startsWith(head) ? line.slice(head.length)
    : line.includes('\n') ? line.slice(line.indexOf('\n') + 1) : '';
  return note.trim() || null;
}

/** Whether `ask` is a Send back's redo that an extra folder kept from starting. */
export function folderStoppedRedo(ask: FactoryAsk): boolean {
  return ask.state === 'open' && ask.kind === 'next_agent' && Boolean(ask.handoff?.kind === 'next' && ask.handoff.sent_back)
    && ask.launch_failure_reason === 'extra_folder_unavailable';
}

export function SentBackCards({ ask, agent, onEditNote }: {
  ask: FactoryAsk;
  /** The redo's agent. */
  agent: FlowAgent;
  /** Opens the redo's start line for an edit. */
  onEditNote: () => void;
}) {
  const { t } = useTranslation('factory');
  const now = useNow(60_000);
  const note = ask.state === 'open' ? sentBackNote(ask) : null;
  const stopped = folderStoppedRedo(ask);
  if (note === null && !stopped) return null;
  const name = t('writers.' + agent, { ns: 'factoryLibrary' });
  const at = ask.handoff?.kind === 'next' ? ask.handoff.sent_back_at : null;
  return <div className="factory-ask__sent-back" role="group" aria-label={t('handoff.sentBack.group', { agent: name })}>
    {note !== null && <div className="factory-ask__sent-back-note">
      <span className="factory-ask__sent-back-label">{t('handoff.sentBack.noteTitle')}</span>
      <p>{note}</p>
      {at && <span className="factory-ask__sent-back-time">{t('handoff.sentBack.sent', { agent: name, time: stepTimeLabel(at, now, currentLocale()) })}</span>}
    </div>}
    {stopped && <FolderRefusedCard ask={ask} name={name} onEditNote={note !== null ? onEditNote : null} />}
  </div>;
}

/* The red card. It reads App's Project settings opener, so it mounts only for
   this refusal. */
function FolderRefusedCard({ ask, name, onEditNote }: { ask: FactoryAsk; name: string; onEditNote: (() => void) | null }) {
  const { t } = useTranslation('factory');
  const openProjectSettings = useOpenFactoryProjectSettings();
  const folder = ask.launch_failure_folder ? displayFolder(ask.launch_failure_folder, host.homeDir) : null;
  const [before, after] = t('handoff.sentBack.extraFolder', { folder: '\u0001', agent: name }).split('\u0001');
  return <div className="factory-ask__sent-back-refused" role="alert">
    <CircleX aria-hidden="true" size={16} strokeWidth={1.8} />
    <div>
      <b>{t('handoff.sentBack.refusedTitle', { agent: name })}</b>
      <p>{folder !== null ? <>{before}<code>{folder}</code>{after}</> : t('handoff.sentBack.extraFolderUnnamed', { agent: name })}</p>
      <div className="factory-ask__sent-back-actions">
        <Button variant="primary" size="sm" onClick={() => openProjectSettings(ask.project_id)}>
          {t('handoff.sentBack.openSettings')}</Button>
        {onEditNote && <Button size="sm" onClick={onEditNote}>{t('handoff.sentBack.editNote')}</Button>}
      </div>
    </div>
  </div>;
}
