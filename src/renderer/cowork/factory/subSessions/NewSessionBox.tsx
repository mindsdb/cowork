/*
 * The box that starts a session from an agent's work: the passage the person
 * selected, what the session should do, its model and effort, and what it
 * starts with. The sidecar opens the session's ask and records the go in one
 * write, and desktop main launches that ask, so both run on one click here.
 */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Popover } from '@base-ui/react/popover';

import {
  PLAN_NOTE_MAX_CHARS, SUB_SESSION_PASSAGE_MAX_CHARS, type FactoryStartPick, type SubSessionOpening, type SubSessionStartRequest,
} from '../../../../shared/factory-contract';
import { isHeldRefusal, type FactoryAgentInfo, type LaunchResult } from '../../../../shared/factory-launch';
import { useTranslation } from '../../../lib/i18n';
import { factoryLaunch } from '../../../platform/host';
import Button from '../../components/ui/Button';
import { Textarea } from '../../components/ui/Input';
import { OutsidePressLayer } from '../../components/ui/OutsidePressLayer';
import { popupPadding } from '../../components/ui/popupPadding';
import Spinner from '../../components/ui/Spinner';
import { useToastManager } from '../../components/ui/Toast';
import { shortcut } from '../../lib/shortcutLabel';
import { agentTitle } from '../agents/agentsLabels';
import { isRowStartKey } from '../asks/AskRow';
import { useInboxSnapshot } from '../inbox/inboxSnapshot';
import { launchHarness, menuPick, proposalPick } from '../start/firstStart';
import { HostedStartNotes, useHostedStart } from '../start/HostedStartComposer';
import { DEFAULT_START_PICK, StartPicks, type StartCatalog } from '../start/StartPicks';
import { newSessionParent, NewSessionOpenProvider, type NewSessionParent, type NewSessionRequest, type SessionPassage } from './newSession';
import { readSubSessionOpening, startSubSession, SubSessionRefused } from './subSessionRequests';
import { SessionQuote } from './SessionQuote';
import './new-session.css';

/* What the person wrote and picked, kept while the box is closed, so a press
   outside it loses nothing. */
interface Draft {
  note: string;
  pick: FactoryStartPick | null;
  passage: SessionPassage | null;
  /* A start whose go the sidecar holds (isHeldRefusal): the next click sends
     this same request, so its words and picks stay as they are. */
  held: SubSessionStartRequest | null;
}

interface Refusal {
  reason: string;
  /* The box reads what it opens on again. */
  reread: boolean;
}

function refusalOf(error: unknown): Refusal {
  if (!(error instanceof SubSessionRefused) || error.reason === null) return { reason: 'failed', reread: false };
  return { reason: error.reason, reread: error.reason === 'opening_changed' };
}

function useOpening(parentId: string) {
  const [opening, setOpening] = useState<SubSessionOpening | null>(null);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [read, setRead] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    readSubSessionOpening(parentId, controller.signal).then(answer => {
      if (!controller.signal.aborted) setOpening(answer);
    }, (error: unknown) => {
      if (!controller.signal.aborted) setRefusal(refusalOf(error));
    });
    return () => controller.abort();
  }, [parentId, read]);
  return { opening, refusal, setRefusal, reread: () => setRead(count => count + 1) };
}

/* What the session starts with, and whether it can change files. */
function StartsWith({ opening, agent, selected }: { opening: SubSessionOpening; agent: string; selected: boolean }) {
  const { t } = useTranslation('factoryAgents');
  const shares = opening.folder === 'project_folders';
  const start = opening.forks ? (opening.folder === 'worktrees' ? 'copyWithBranch' : 'copy') : selected ? 'selection' : 'findings';
  return <div className="factory-new-session__words">
    <p>{t('session.start.with.' + start, { agent })}</p>
    {shares && <p>{t('session.start.sameFolder', { agent })}</p>}
    {!opening.may_write && <p>{t(opening.harness === 'claude_code' ? 'session.start.asksFirst' : 'session.start.readOnly')}</p>}
  </div>;
}

/* Keeps the selected text marked: the box's field takes the page's selection. */
function useMarkedRange(range: Range | undefined) {
  useEffect(() => {
    if (!range || typeof Highlight !== 'function' || !CSS.highlights) return;
    CSS.highlights.set('factory-new-session', new Highlight(range));
    return () => { CSS.highlights.delete('factory-new-session'); };
  }, [range]);
}

function FailedBox({ title, git }: { title: string; git: string }) {
  const { t } = useTranslation('factoryAgents');
  return <div role="alert" className="factory-new-session__failed">
    <p className="factory-new-session__failed-title">{title}</p>
    <p>{t('session.start.gitFailed')}</p>
    <pre>{git}</pre>
  </div>;
}

interface BoxProps extends StartCatalog {
  parent: NewSessionParent;
  request: NewSessionRequest;
  draft: Draft;
  onDraft: (change: Partial<Draft>) => void;
  onClose: () => void;
  onStarted: (agent: FactoryAgentInfo) => void;
}

function NewSessionBox({ parent, request, draft, onDraft, onClose, onStarted, models, modelMeta }: BoxProps) {
  const { t } = useTranslation('factoryAgents');
  const { t: inbox } = useTranslation('factoryInbox');
  const toast = useToastManager();
  const field = useRef<HTMLTextAreaElement>(null);
  const fieldId = useId();
  const limitId = useId();
  useMarkedRange(request.range);
  const { agent: from, item } = parent;
  const agent = agentTitle(t, from);
  const { opening, refusal, setRefusal, reread } = useOpening(from.session_id);
  const number = opening?.numbers.at(-1);
  const title = number === undefined ? t('session.start.new') : inbox('agents.sub_session_numbered', { number });
  const pick = draft.pick ?? (opening ? proposalPick(opening) : DEFAULT_START_PICK);
  const passage = draft.passage;
  const tooLong = draft.note.trim().length > PLAN_NOTE_MAX_CHARS;
  const passageTooLong = (passage?.text.length ?? 0) > SUB_SESSION_PASSAGE_MAX_CHARS;
  const start = useHostedStart({
    projectId: from.project_id, flowAgent: 'sub_session', workKind: item.work_kind,
    /* Only worktrees need a checkout of the item's repositories. */
    repositories: opening?.folder === 'worktrees' ? item.repositories ?? undefined : [],
    pick, modelMeta, ready: opening !== null && !tooLong && !passageTooLong, startable: opening !== null, failureMessage: t('session.start.refused.failed'),
    onStart: async (startPick, memory, signal, action, shownChecks, codexCheckouts): Promise<LaunchResult | null> => {
      if (!opening) return null;
      setRefusal(null);
      const sent: SubSessionStartRequest = draft.held ?? {
        request_id: crypto.randomUUID(), parent_session_id: from.session_id, passage, note: draft.note.trim() || null,
        model: startPick.model, effort: startPick.effort, ultracode: startPick.ultracode, forks: opening.forks, may_write: opening.may_write, memory_level: memory,
      };
      let result: LaunchResult;
      try {
        const receipt = await startSubSession(sent);
        result = await factoryLaunch.launch(receipt.proposal_ask_id, action, {
          ...shownChecks, expectedOpenedSeq: receipt.opened_seq, ...launchHarness(startPick, codexCheckouts, receipt.work_item_id),
        });
      } catch (error) {
        if (error instanceof SubSessionRefused && error.reason === 'folder_unavailable') {
          result = { ok: false, refusal: { code: 'launch_failed', reason: 'worktree_failed', ...(error.git && { git: error.git }) } };
        } else {
          onDraft({ held: null });
          if (signal.aborted) toast.add({ title: t('session.start.didNotStart', { session: title }), type: 'danger' });
          if (!(error instanceof SubSessionRefused)) throw error;
          const next = refusalOf(error);
          setRefusal(next);
          if (next.reread) reread();
          return null;
        }
      }
      /* The start runs on when the page closes the box, and only a box still
         open moves the person to the new session. */
      if (result.ok) onDraft({ note: '', pick: null, passage: null, held: null });
      else onDraft({ held: isHeldRefusal(result.refusal) ? sent : null });
      if (!signal.aborted && result.ok) onStarted(result.agent);
      else if (signal.aborted && !result.ok) toast.add({ title: t('session.start.didNotStart', { session: title }), type: 'danger' });
      return result;
    },
    onPendingConfirmed: onStarted,
  });
  const { busy } = start;
  const git = start.refusal?.code === 'launch_failed' ? start.refusal.git : undefined;
  const frozen = busy || draft.held !== null;
  const label: ReactNode = t(busy ? 'session.start.starting' : git ? 'session.start.retry' : 'session.start.start');
  const submit = () => { if (start.canStart) void start.submit(); };
  return <>
    {!busy && <OutsidePressLayer onPress={onClose} zIndex={89} />}
    <Popover.Root open onOpenChange={open => { if (!open && !busy) onClose(); }}>
      <Popover.Portal>
        <Popover.Positioner anchor={{ getBoundingClientRect: () => request.anchor }} side="bottom" align={request.align} sideOffset={8} collisionPadding={popupPadding(12)}
          style={{ zIndex: 90 }}>
          <Popover.Popup className="factory-popup factory-new-session" aria-label={t('session.start.new')} aria-busy={busy} initialFocus={field}
            onKeyDown={event => {
              if (event.key !== 'Enter') return;
              event.stopPropagation();
              if (!isRowStartKey(event)) return;
              event.preventDefault();
              submit();
            }}>
            {passage && <SessionQuote text={passage.text} />}
            {passageTooLong && <p role="alert" className="factory-new-session__alert">{t('session.start.passageTooLong')}</p>}
            <label htmlFor={fieldId} className="factory-new-session__label">{t('session.start.what')}</label>
            <Textarea id={fieldId} ref={field} rows={2} className="factory-new-session__field" value={draft.note} disabled={frozen} aria-invalid={tooLong}
              aria-describedby={tooLong ? limitId : undefined} onChange={note => onDraft({ note })} />
            {tooLong && <p role="alert" id={limitId} className="factory-new-session__alert">{t('session.start.noteTooLong', { max: PLAN_NOTE_MAX_CHARS })}</p>}
            {opening && <>
              <div className="factory-start__picks factory-new-session__picks" data-off={frozen || undefined}>
                <StartPicks agent={title} harnessLocked pick={start.shownPick} onChange={next => onDraft({ pick: menuPick(next) })} supported={start.supported}
                  engineSupported={start.engineSupported} disabled={frozen} flexibleUltracode={start.flexibleUltracode} models={models} modelMeta={modelMeta} />
              </div>
              <StartsWith opening={opening} agent={agent} selected={passage !== null} />
            </>}
            {refusal && <p role="alert" className="factory-new-session__alert">{t('session.start.refused.' + refusal.reason, { agent })}
              {!opening && <> <Button variant="link" onClick={() => { setRefusal(null); reread(); }}>{t('session.start.retry')}</Button></>}</p>}
            {git ? <FailedBox title={t('session.start.didNotStart', { session: title })} git={git} />
              : opening && !busy && <div className="factory-new-session__notes"><HostedStartNotes start={start} agent={title} handoffAgent={title} /></div>}
            <div className="factory-new-session__foot">
              {busy && opening?.folder === 'worktrees' && <span role="status" className="factory-new-session__making"><Spinner />{t('session.start.copying')}</span>}
              <Button size="sm" variant="primary" disabled={!start.canStart} onClick={submit}>{label}{!busy && <kbd aria-hidden="true">{shortcut('↵')}</kbd>}</Button>
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  </>;
}

const NO_DRAFT: Draft = { note: '', pick: null, passage: null, held: null };

/* Gives the page inside it New session (useNewSession), and shows the box. */
export function NewSessionProvider({ active, onStarted, children, ...catalog }: StartCatalog & {
  /* The page shows, so the box can. */
  active: boolean;
  onStarted: (agent: FactoryAgentInfo) => void;
  children: ReactNode;
}) {
  const [request, setRequest] = useState<NewSessionRequest | null>(null);
  const [drafts, setDrafts] = useState<ReadonlyMap<string, Draft>>(new Map());
  const parent = newSessionParent(useInboxSnapshot(), request?.parentId);
  const change = (id: string, next: Partial<Draft>) => setDrafts(all => new Map(all).set(id, { ...NO_DRAFT, ...all.get(id), ...next }));
  function open(next: NewSessionRequest) {
    if (!drafts.get(next.parentId)?.held) change(next.parentId, { passage: next.passage });
    setRequest(next);
  }
  return <NewSessionOpenProvider value={open}>
    {children}
    {active && request && parent && <NewSessionBox key={request.parentId} {...catalog} parent={parent} request={request} draft={drafts.get(request.parentId) ?? NO_DRAFT}
      onDraft={next => change(request.parentId, next)} onClose={() => setRequest(null)}
      onStarted={agent => { setRequest(null); onStarted(agent); }} />}
  </NewSessionOpenProvider>;
}
