import { memo, useEffect, useRef, useState } from 'react';
import Ico from '../components/Icons';
import { ComposerFrame } from '../components/chat/ComposerFrame';
import { useFitTextarea } from '../components/chat/useFitTextarea';
import Button from '../components/ui/Button';
import Select from '../components/ui/Select';
import { Textarea } from '../components/ui/Input';
import { useTranslation } from '../../lib/i18n';
import { codingApi, type CodingSession, type EngineCommand, type InputReference, type PermissionMode, type SkillLibraryItem, type TaskMode } from './api';
import { ComposerAddMenu } from './ComposerAddMenu';
import { planModeCommand } from './planModeCommand';
import { CodeCommandPalette, useCodePaletteItems, type CodePaletteItem } from './CodeCommandPalette';
import { MentionMenu } from './ComposerMenus';
import { readComposerDraft, writeComposerDraft } from './composerDrafts';
import { taskNeverStarted } from './composerNotices';
import { PERMISSION_LABELS } from './permissions';
import { PermissionSelect } from './PermissionSelect';
import { isActiveStatus } from './presentation';
import { mergeReferences, PromptReferenceChips, referencesFromFiles } from './PromptReferences';
import { SkillDetailModal } from './SkillDetailModal';
import './task-control.css';


type CodeComposerProps = {
  session: CodingSession;
  busy: boolean;
  onSend: (prompt: string, delivery: 'turn' | 'steer' | 'queue', attachments: InputReference[]) => Promise<void>;
  onModeSend?: (prompt: string, mode: TaskMode, attachments: InputReference[]) => Promise<void>;
  supportsPlanning?: boolean;
  planningLoading?: boolean;
  canRecreateWorkspace?: boolean | null;
  onStop: () => Promise<void>;
  commands: EngineCommand[];
  onClientCommand: (command: EngineCommand) => void;
  onPermissionChange: (permission: PermissionMode) => Promise<void>;
  history?: string[];
  referenceRequest?: { id: number; item: InputReference } | null;
};

function sameStrings(left: string[] = [], right: string[] = []): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function sameComposerProps(left: CodeComposerProps, right: CodeComposerProps): boolean {
  // CodeView recreates thin action closures as task data arrives, but those
  // closures are behaviorally identical until one of the session fields below
  // changes (and selecting another task remounts the composer by key). Ignoring
  // only those wrappers prevents transcript polling from interrupting input.
  return left.busy === right.busy
    && left.commands === right.commands
    && left.session.id === right.session.id
    && left.session.status === right.session.status
    && left.session.run_status === right.session.run_status
    && left.session.workspace_path === right.session.workspace_path
    && left.session.computer_is_local === right.session.computer_is_local
    && left.session.engine_id === right.session.engine_id
    && left.session.project_id === right.session.project_id
    && left.session.permission_mode === right.session.permission_mode
    && left.session.next_permission_mode === right.session.next_permission_mode
    && left.session.pending_question?.id === right.session.pending_question?.id
    && left.session.pending_approval?.id === right.session.pending_approval?.id
    && left.session.task_mode === right.session.task_mode
    && (!right.supportsPlanning || isActiveStatus(right.session.status) || left.session.event_count === right.session.event_count)
    && left.supportsPlanning === right.supportsPlanning
    && left.planningLoading === right.planningLoading
    && left.canRecreateWorkspace === right.canRecreateWorkspace
    && left.referenceRequest?.id === right.referenceRequest?.id
    && sameStrings(left.history, right.history);
}

export const CodeComposer = memo(function CodeComposer({
  session,
  busy,
  onSend,
  onModeSend,
  supportsPlanning = false,
  planningLoading = false,
  canRecreateWorkspace = false,
  onStop,
  commands,
  onClientCommand,
  onPermissionChange,
  history = [],
  referenceRequest = null,
}: CodeComposerProps) {
  const { t } = useTranslation('code');
  const [prompt, setPrompt] = useState(() => readComposerDraft(session.id)?.prompt ?? '');
  const [commandIndex, setCommandIndex] = useState(0);
  const [attachments, setAttachments] = useState<InputReference[]>(() => readComposerDraft(session.id)?.attachments ?? []);
  const [mentionResults, setMentionResults] = useState<InputReference[]>([]);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [referenceError, setReferenceError] = useState('');
  const [draggingFiles, setDraggingFiles] = useState(false);
  const [historyIndex, setHistoryIndex] = useState<number | null>(null);
  const [detailItem, setDetailItem] = useState<SkillLibraryItem | null>(null);
  const [delivery, setDelivery] = useState<'queue' | 'steer'>('queue');
  const [draftMode, setDraftMode] = useState<TaskMode | undefined>(() => readComposerDraft(session.id)?.taskMode);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  useFitTextarea(textareaRef, prompt);
  const historyDraftRef = useRef('');
  const active = isActiveStatus(session.status);
  // On this computer a change during a turn is kept for the next one; another computer takes none.
  const permissionsLocked = active && session.computer_is_local === false;
  const canPlan = supportsPlanning && !!onModeSend;
  // Capability refreshes must not turn an explicit Plan draft into Build.
  const mode = !active ? draftMode ?? session.task_mode ?? 'build' : session.task_mode ?? 'build';
  const modeChange = !active && mode !== (session.task_mode ?? 'build');
  // With no workspace there is nothing for a follow-up to run in; the lip
  // already explains why, so no mode hint is needed.
  const notStarted = !active && taskNeverStarted(session);
  const preparationHint = canRecreateWorkspace === null ? 'composer.inputAriaLabel'
    : canRecreateWorkspace ? 'composer.placeholder.recoverable' : 'composer.placeholder.notStarted';
  const modeBlocked = !active && (planningLoading || (modeChange && !canPlan));
  const sendBlocked = notStarted || modeBlocked;
  const modeHint = notStarted ? ''
    : !active && planningLoading ? t('composer.checkingModes')
    : modeBlocked ? t('composer.modeUnavailable') : '';
  const previousLiveMode = useRef({ mode: session.task_mode, active });
  // A mode chosen for the next turn must not silently become a steer/queue
  // if another window starts work first. Follow the live mode until idle.
  useEffect(() => {
    if (previousLiveMode.current.mode !== session.task_mode || previousLiveMode.current.active !== active) setDraftMode(undefined);
    previousLiveMode.current = { mode: session.task_mode, active };
  }, [session.task_mode, active]);
  const waiting = !!session.pending_question || !!session.pending_approval;
  useEffect(() => { if (waiting) setDelivery('queue'); }, [waiting]);
  const recoverable = ['failed', 'interrupted', 'recovering'].includes(session.run_status || '');
  const hasDraft = !!prompt.trim();
  const commandQuery = /^\/([^\s]*)$/.exec(prompt)?.[1]?.toLowerCase() ?? null;
  const mentionMatch = /(?:^|\s)@([^\s@]*)$/.exec(prompt);
  const mentionQuery = mentionMatch?.[1] ?? null;
  const paletteItems = useCodePaletteItems({ commands: [
    ...(canPlan && !active ? [planModeCommand(mode === 'plan')] : []),
    ...commands.filter(command => command.name !== 'plan'),
  ], query: commandQuery, projectId: session.project_id });
  useEffect(() => writeComposerDraft(session.id, { prompt, attachments, taskMode: draftMode }), [session.id, prompt, attachments, draftMode]);
  useEffect(() => {
    if (!referenceRequest) return;
    setAttachments((current) => mergeReferences(current, [referenceRequest.item]));
  }, [referenceRequest]);
  useEffect(() => setCommandIndex(0), [commandQuery]);
  // The "+" menu hands focus back to its own button when it closes, so after
  // the file dialog Enter would reopen the menu. Cancel is a native-only event.
  useEffect(() => {
    const input = fileInputRef.current;
    const refocus = () => textareaRef.current?.focus();
    input?.addEventListener('cancel', refocus);
    return () => input?.removeEventListener('cancel', refocus);
  }, []);
  useEffect(() => {
    setMentionIndex(0);
    if (mentionQuery == null) {
      setMentionResults([]);
      return undefined;
    }
    let alive = true;
    const timer = window.setTimeout(() => {
      codingApi.workspaceFiles(session.id, mentionQuery)
        .then(({ items }) => { if (alive) setMentionResults(items); })
        .catch(() => { if (alive) setMentionResults([]); });
    }, 100);
    return () => { alive = false; window.clearTimeout(timer); };
  }, [mentionQuery, session.id]);

  // A failed send puts its text back. The field stays editable while a send is
  // pending, so anything typed since is kept after it.
  const restorePrompt = (sent: string) => setPrompt((current) => current ? `${sent}\n${current}` : sent);
  const chooseCommand = async (command: EngineCommand) => {
    if (busy) return;
    if (command.name === 'plan' && canPlan && !active) {
      setDraftMode(mode === 'plan' ? 'build' : 'plan');
      setPrompt('');
      return;
    }
    if (command.argument_hint) {
      setPrompt(`/${command.name} `);
      return;
    }
    if (command.action === 'client') {
      setPrompt('');
      onClientCommand(command);
      return;
    }
    if (sendBlocked) return;
    const commandPrompt = `/${command.name}`;
    setPrompt('');
    try {
      await onSend(commandPrompt, active ? 'queue' : 'turn', []);
    } catch {
      restorePrompt(commandPrompt);
    }
  };
  const choosePaletteItem = (item: CodePaletteItem) => {
    if (item.kind === 'skill') {
      setPrompt(`${item.invocation} `);
      return;
    }
    void chooseCommand(item.command);
  };
  const chooseMention = (reference: InputReference) => {
    const at = prompt.lastIndexOf('@');
    setPrompt(`${prompt.slice(0, at)}@${reference.name} `);
    setAttachments((current) => mergeReferences(current, [reference]));
    setMentionResults([]);
  };
  const attachFiles = (files: FileList | null) => {
    if (!files?.length) return;
    const result = referencesFromFiles(files);
    setReferenceError(result.error);
    if (!result.error) setAttachments((current) => mergeReferences(current, result.items));
  };
  const submit = async () => {
    const value = prompt.trim();
    if (!value || busy || sendBlocked) return;
    if (value === '/plan' && canPlan && !active) {
      setDraftMode(mode === 'plan' ? 'build' : 'plan');
      setPrompt('');
      return;
    }
    const submittedAttachments = attachments;
    setPrompt('');
    setHistoryIndex(null);
    setAttachments([]);
    try {
      if (modeChange && canPlan) {
        await onModeSend!(value, mode, submittedAttachments);
        setDraftMode(undefined);
      } else {
        await onSend(value, active ? (waiting ? 'queue' : delivery) : 'turn', submittedAttachments);
      }
    } catch {
      restorePrompt(value);
      setAttachments((current) => mergeReferences(submittedAttachments, current));
    }
  };
  return (
    <div className="code-composer">
      <ComposerFrame
        className="code-composer__shell"
        dragging={draggingFiles}
        onDragEnter={(event) => {
          if (event.dataTransfer.types.includes('Files')) {
            event.preventDefault();
            setDraggingFiles(true);
          }
        }}
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes('Files')) event.preventDefault();
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDraggingFiles(false);
        }}
        onDrop={(event) => {
          event.preventDefault();
          setDraggingFiles(false);
          attachFiles(event.dataTransfer.files);
        }}
      >
        {draggingFiles && <div className="code-drop-hint">{t('composer.dropHint')}</div>}
        {commandQuery != null && (
          <CodeCommandPalette
            items={paletteItems}
            query={commandQuery}
            selectedIndex={commandIndex}
            agentLabel={session.engine_id === 'codex' ? 'Codex' : session.engine_id}
            onQueryChange={(query) => setPrompt(`/${query}`)}
            onSelectedIndexChange={setCommandIndex}
            onChoose={choosePaletteItem}
            onViewSkill={setDetailItem}
            onDismiss={() => setPrompt('')}
          />
        )}
        {commandQuery == null && mentionQuery != null && (
          <MentionMenu items={mentionResults} selectedIndex={mentionIndex} onChoose={chooseMention} />
        )}
        <PromptReferenceChips
          items={attachments}
          busy={busy}
          onRemove={(path) => setAttachments((current) => current.filter((item) => item.path !== path))}
        />
        <Textarea
          ref={textareaRef}
          value={prompt}
          onChange={(value: string) => { setPrompt(value); setHistoryIndex(null); }}
          rows={2}
          placeholder={active ? waiting ? t('composer.placeholder.queueWhileWaiting') : delivery === 'steer' ? t('composer.placeholder.steer') : t('composer.placeholder.followUp') : notStarted ? t(preparationHint) : recoverable ? t('composer.placeholder.recoverable') : mode === 'plan' ? t('composer.placeholder.refinePlan') : t('composer.placeholder.anotherChange')}
          aria-label={t('composer.inputAriaLabel')}
          // Not disabled while a send is in flight: a disabled field drops
          // focus, so whatever the reader types next would be lost.
          disabled={notStarted}
          onPaste={(event: React.ClipboardEvent<HTMLTextAreaElement>) => {
            if (!event.clipboardData.files.length) return;
            event.preventDefault();
            attachFiles(event.clipboardData.files);
          }}
          onKeyDown={(event: React.KeyboardEvent<HTMLTextAreaElement>) => {
            if (event.nativeEvent.isComposing) return;
            if (mentionResults.length > 0 && mentionQuery != null && event.key === 'ArrowDown') {
              event.preventDefault();
              setMentionIndex((value) => (value + 1) % mentionResults.length);
              return;
            }
            if (mentionResults.length > 0 && mentionQuery != null && event.key === 'ArrowUp') {
              event.preventDefault();
              setMentionIndex((value) => (value - 1 + mentionResults.length) % mentionResults.length);
              return;
            }
            if (mentionResults.length > 0 && mentionQuery != null && event.key === 'Escape') {
              event.preventDefault();
              setMentionResults([]);
              return;
            }
            if (paletteItems.length > 0 && event.key === 'ArrowDown') {
              event.preventDefault();
              setCommandIndex((value) => (value + 1) % paletteItems.length);
              return;
            }
            if (paletteItems.length > 0 && event.key === 'ArrowUp') {
              event.preventDefault();
              setCommandIndex((value) => (value - 1 + paletteItems.length) % paletteItems.length);
              return;
            }
            if (commandQuery != null && event.key === 'Escape') {
              event.preventDefault();
              setPrompt('');
              return;
            }
            if (commandQuery == null && mentionQuery == null && history.length > 0 && event.key === 'ArrowUp') {
              event.preventDefault();
              const next = historyIndex == null ? 0 : Math.min(history.length - 1, historyIndex + 1);
              if (historyIndex == null) historyDraftRef.current = prompt;
              setHistoryIndex(next);
              setPrompt(history[next]);
              return;
            }
            if (commandQuery == null && mentionQuery == null && historyIndex != null && event.key === 'ArrowDown') {
              event.preventDefault();
              const next = historyIndex - 1;
              if (next < 0) {
                setHistoryIndex(null);
                setPrompt(historyDraftRef.current);
              } else {
                setHistoryIndex(next);
                setPrompt(history[next]);
              }
              return;
            }
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              if (mentionQuery != null && mentionResults[mentionIndex]) {
                chooseMention(mentionResults[mentionIndex]);
                return;
              }
              if (paletteItems[commandIndex]) {
                choosePaletteItem(paletteItems[commandIndex]);
                return;
              }
              void submit();
            }
          }}
        />
        {referenceError && <div className="code-reference-error" role="alert">{referenceError}</div>}
        {modeHint && <div className="code-composer__mode-status" role="status">{modeHint}</div>}
        {active && session.next_permission_mode && (
          <div className="code-composer__mode-status" role="status">
            {t('composer.pendingPermission', {
              current: PERMISSION_LABELS[session.permission_mode],
              next: PERMISSION_LABELS[session.next_permission_mode],
            })}
          </div>
        )}
        <div className="code-composer__actions">
          <input /* ds-ignore: hidden native file picker */
            ref={fileInputRef}
            className="code-file-input"
            type="file"
            multiple
            tabIndex={-1}
            onChange={(event) => {
              attachFiles(event.target.files);
              event.target.value = '';
              textareaRef.current?.focus();
            }}
          />
          <ComposerAddMenu disabled={busy} onAttach={() => fileInputRef.current?.click()}
            planMode={mode === 'plan'} planDisabled={active}
            onPlanChange={canPlan || draftMode !== undefined ? enabled => setDraftMode(enabled ? 'plan' : 'build') : undefined} />
          {mode === 'plan' && <span className="code-composer__permission-label">{t('composer.whenBuilding')}</span>}
          <PermissionSelect
            value={session.next_permission_mode || session.permission_mode}
            onValueChange={(value) => void onPermissionChange(value)}
            disabled={busy || permissionsLocked}
            disabledReason={permissionsLocked ? t('composer.permissionsLocked') : undefined}
          />
          <span className="code-composer__actions-spacer" aria-hidden="true" />
          <div className="code-composer__delivery">
            {active && <Button variant="subtle" size="sm" disabled={busy} onClick={() => void onStop()} aria-label={t('composer.stopAriaLabel')}>{Ico.stop(12)} {t('composer.stop')}</Button>}
            {active && hasDraft && <Select variant="pill" aria-label={t('composer.deliveryAriaLabel')} value={waiting ? 'queue' : delivery} disabled={busy || waiting}
              onValueChange={(value: string) => setDelivery(value === 'steer' ? 'steer' : 'queue')}
              options={[{ value: 'queue', label: t('composer.queue') }, { value: 'steer', label: t('composer.steer') }]} />}
            {(!active || hasDraft) && <Button variant="primary" size="sm" disabled={busy || !hasDraft || sendBlocked} onClick={() => void submit()} aria-label={active ? delivery === 'steer' && !waiting ? t('composer.steerAriaLabel') : t('composer.queueAriaLabel') : t('composer.sendAriaLabel')}>
              {Ico.send(14)} {active ? delivery === 'steer' && !waiting ? t('composer.steer') : t('composer.queue') : t('composer.send')}
            </Button>}
          </div>
        </div>
      </ComposerFrame>
      <SkillDetailModal item={detailItem} onClose={() => setDetailItem(null)} />
    </div>
  );
}, sameComposerProps);
