/*
 * A coordinator's Replace or Restart as the ask part of its row in the
 * Inbox's Needs you group (CoordinatorRequestRow): what it asks and why on
 * one line, and its buttons. Replace says why it is offered, with Keep this
 * one and Replace; once the old coordinator wrote its note, the one button
 * opens the Chat, whose card holds the note to review and the Start. Restart
 * says when the coordinator stopped or paused and who wrote its note when,
 * with Leave it stopped or Leave it paused, Restart and Open its note. The row acts through the chat
 * card's own parts (useLifecycleAction, replaceReasonText,
 * CoordinatorNoteByline, openCoordinatorNote), so both places do the same
 * thing.
 *
 * Only a Restart row reads the coordinator (GET coordinator), for its stop
 * and its note: again when `readKey` moves with the list's snapshot, and
 * after each action, so a Restart refused for a newer note shows that note.
 * Restart restarts from the note the row shows (restartCoordinator), so a
 * note the user didn't see refuses it. The buttons are off while the request
 * isn't `current` and while the stream reconnects, as a permission's are.
 */
import { useEffect, useState } from 'react';
import { Repeat2, RotateCcw } from 'lucide-react';
import type { CoordinatorLifecycle } from '../../../../shared/factory-contract';
import { currentLocale, useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { Tooltip } from '../../components/ui/Tooltip';
import { AskRow } from '../asks/AskRow';
import { askIdentity } from '../asks/focusAsk';
import type { FactoryAsk } from '../asks/types';
import { dateTitle, dayLabel } from '../inbox/inboxLabels';
import { useNow } from '../inbox/useNow';
import type { OpenLibraryTab } from '../library/LibraryPage';
import { usePausedAgent } from '../resume/pausedAgents';
import { readCoordinator } from './coordinatorApi';
import { CoordinatorNoteByline, openCoordinatorNote, OpenHeldTerminal, replaceReasonText, useLifecycleAction } from './CoordinatorLifecycleCard';

interface Props {
  /* The open coordinator_replace or coordinator_restart ask. */
  ask: FactoryAsk;
  /* False once its request closed or changed while the list holds it: its
     buttons go off, and the row keeps its place. */
  current: boolean;
  /* Moves when the list's snapshot moves, so a Restart row reads its
     coordinator again. */
  readKey: string;
  /* The coordinator's name, for a note no agent's name signs. */
  agentName: string;
  onOpenChat: () => void;
  onOpenPage?: OpenLibraryTab;
}

export function CoordinatorLifecycleRow(props: Props) {
  return props.ask.kind === 'coordinator_restart' ? <RestartRow {...props} /> : <ReplaceRow {...props} />;
}

/* The row's identity for the A key (focusAsk), and its kind for the list's
   styles. Its kind label is left out: the row's name already says it is the
   coordinator's, and the line says what it asks. */
function rowData(ask: FactoryAsk) {
  return { ...askIdentity(ask), 'data-factory-ask-kind': ask.kind };
}

function ReplaceRow({ ask, current, onOpenChat }: Props) {
  const { t } = useTranslation('factory');
  /* The ask tells the stage the coordinator's read names: an offer until
     Replace is sent, then the note being written, then its review. The list
     leaves out a Replace whose note is being written, so only a held row
     shows that stage, with its buttons off. */
  const stage: CoordinatorLifecycle['stage'] = ask.coordinator_writing ? 'writing' : ask.sent_at ? 'review' : 'offer';
  const card: CoordinatorLifecycle = { session_id: ask.session_id ?? '', ask_id: ask.ask_id, kind: 'coordinator_replace', stage, stopped_at: null, note: null };
  const off = !current || Boolean(ask.disconnected) || !ask.session_id;
  const { busy, error, act } = useLifecycleAction(card, ask.project_id, off, () => {});
  const why = stage === 'writing' ? t('coordinator.writing') : replaceReasonText(t, ask.proposal?.replace_reason ?? null);
  return <AskRow tone="ask" icon={<Repeat2 aria-hidden size={15} className="factory-ask-row__icon" />} kind=""
    text={<>{t('coordinator.replaceTitle')} <span className="factory-request-row__why">{why}</span></>}
    note={error && <span role="alert" className="factory-ask-row__note factory-request-row__failed">{t('coordinator.rowFailed')}</span>}
    data={rowData(ask)}>
    {stage === 'offer' && <>
      <Button size="sm" disabled={off || busy} onClick={() => { void act('cancel'); }}>{t('coordinator.keepThisOne')}</Button>
      <Button size="sm" variant="primary" disabled={off || busy} aria-busy={busy || undefined} onClick={() => { void act('replace'); }}>
        {t('coordinator.replace')}</Button>
    </>}
    {stage === 'review' && <Button size="sm" variant="primary" disabled={!current} onClick={onOpenChat}>{t('coordinator.reviewNote')}</Button>}
  </AskRow>;
}

/* The coordinator's read for one project, again for each `readKey`. A read
   that fails keeps the last one it got, and with none the row's buttons
   stay off. */
function useLifecycleRead(projectId: string, readKey: string): CoordinatorLifecycle | null | undefined {
  const [read, setRead] = useState<CoordinatorLifecycle | null | undefined>(undefined);
  useEffect(() => {
    const controller = new AbortController();
    readCoordinator(projectId, controller.signal)
      .then(coordinator => { if (!controller.signal.aborted) setRead(coordinator.lifecycle ?? null); })
      .catch(() => {});
    return () => controller.abort();
  }, [projectId, readKey]);
  return read;
}

function RestartRow({ ask, current, readKey, agentName, onOpenPage }: Props) {
  const { t } = useTranslation('factory');
  const { t: agents } = useTranslation('factoryAgents');
  const now = useNow();
  /* Each action reads the coordinator again, whatever came of it. */
  const [acted, setActed] = useState(0);
  const read = useLifecycleRead(ask.project_id, readKey + ':' + acted);
  /* The read's card when it is this ask's, which carries the stop and the
     note the row shows and Restart restarts from. */
  const card = read?.ask_id === ask.ask_id && read.kind === 'coordinator_restart' ? read : null;
  const off = !current || Boolean(ask.disconnected) || !card;
  /* The note a Restart that failed was sent with: when the coordinator's
     read since names another, the note changed, and the row says so. */
  const [triedNote, setTriedNote] = useState<string | null>(null);
  const noteKey = (note: CoordinatorLifecycle['note']) => (note ? note.page_id + ':' + note.version : '');
  const { busy, error, act } = useLifecycleAction(
    card ?? { session_id: ask.session_id ?? '', ask_id: ask.ask_id, kind: 'coordinator_restart', stage: 'offer', stopped_at: null, note: null },
    ask.project_id, off, () => setActed(count => count + 1));
  const note = card?.note ?? null;
  const paused = usePausedAgent(ask.session_id);
  const failed = error && (error !== 'failed' ? agents('resumeNote.held.' + error, { agent: agentName }) : triedNote !== null && card && noteKey(card.note) !== triedNote ? t('coordinator.noteChanged') : t('coordinator.rowFailed'));
  /* The Terminal took nothing, so Open Terminal takes Leave it stopped's
     place, and that goes in the ⋯ menu, where only a reconnect turns it off. */
  const held = card !== null && error !== null && error !== 'failed';
  const leave = { label: t(paused ? 'coordinator.leavePaused' : 'coordinator.leaveStopped'), disabled: off || busy, offReason: t('asks.reconnecting'), onClick: () => {
    setTriedNote(null);
    void act('cancel');
  } };
  return <AskRow tone="ask" icon={<RotateCcw aria-hidden size={15} className="factory-ask-row__icon" />} kind=""
    /* What it asks, then why: when it stopped or paused, and who wrote its note when. */
    text={<>{t('coordinator.restartTitle')}
      {/* The stop's full date and time in the app's hint, beside it. */}
      {card?.stopped_at && <>{' '}<Tooltip content={dateTitle(card.stopped_at, currentLocale())} side="top" align="start">
        <span className="factory-request-row__why">{t(paused ? 'coordinator.pausedAt' : 'coordinator.stoppedAt', { time: dayLabel(card.stopped_at, now, currentLocale()) })}</span>
      </Tooltip></>}
      {note && <>{' · '}<span className="factory-request-row__why factory-request-row__byline">
        <CoordinatorNoteByline inline note={note} projectId={ask.project_id} agentName={agentName}
          className="factory-request-row__written" changedClassName="factory-request-row__changed" />
      </span></>}</>}
    note={failed && <span role="alert" className="factory-ask-row__note factory-request-row__failed">{failed}</span>}
    actions={{ overflow: [held && leave, onOpenPage && { label: t('coordinator.openNote'), disabled: !note, offReason: t('coordinator.noNote'),
      onClick: () => openCoordinatorNote(onOpenPage, note, ask.project_id, agents('resumeNote.note')) }] }}
    data={rowData(ask)}>
    {held ? <OpenHeldTerminal sessionId={card.session_id} /> : <Button size="sm" disabled={leave.disabled} onClick={leave.onClick}>{leave.label}</Button>}
    <Button size="sm" variant="primary" disabled={off || busy} aria-busy={busy || undefined} onClick={() => {
      setTriedNote(noteKey(note));
      void act('restart');
    }}>{t('userTerminal.restart')}</Button>
  </AskRow>;
}
