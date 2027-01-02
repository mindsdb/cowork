import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { isHeldResume, type ResumeEdit, type ResumePreview } from '../../../../shared/factory-resume';
import { factoryLaunch } from '../../../platform/host';
import { openFactoryAgentPage, openFactoryAgentTerminal } from '../agent/agentPage';
import { useInboxSnapshot } from '../inbox/inboxSnapshot';
import { pausedSessions } from './pausedAgents';
import { ResumeNotePopover, type Held, type Notice } from './ResumeNotePopover';

export interface ResumeOptions {
  origin: 'agents' | 'page' | 'restore' | 'send';
  anchor?: HTMLElement | null;
  expectedCoordinator?: string | null;
  /* The agent's title as the caller names it, for the note's title before its preview loads or after a refusal. */
  agentName?: string;
}
interface Request extends ResumeOptions {
  sessionId: string;
  /* The sessions that rested after a pause when the view asked. The note can
     draw outside the view, where no Inbox snapshot reaches it. */
  paused: ReadonlySet<string>;
  finish: (ok: boolean) => void;
  detach: () => void;
}
interface View {
  request: Request;
  preview: ResumePreview | null;
  busy: boolean;
  notice?: Notice;
  held?: Held;
}
type Begin = (sessionId: string, options: ResumeOptions, paused: ReadonlySet<string>, signal: AbortSignal) => Promise<boolean>;
interface Controller {
  begin: Begin;
  /* A note is open, loading, refused or sending. */
  pending: boolean;
  /* A confirmed resume is sending, so nothing can close or replace the note. */
  busy: boolean;
  /* The element the open note hangs from, so its button can show it open. */
  openAnchor: HTMLElement | null;
  /* Closes the open note, as its close button does, unless a resume is sending. */
  dismiss: () => void;
  popover: ReactNode;
}

function useResumeController(scope?: string | null): Controller {
  const active = useRef<Request | null>(null);
  const sending = useRef(false);
  const [view, setView] = useState<View | null>(null);

  function close(request: Request, ok: boolean) {
    if (active.current !== request) return;
    active.current = null;
    sending.current = false;
    setView(null);
    request.detach();
    request.finish(ok);
  }

  function failure(request: Request, why: Pick<View, 'notice' | 'held'>) {
    if (active.current !== request) return;
    setView({ request, preview: null, busy: false, ...why });
    request.finish(false);
  }

  function allowed(request: Request, preview: ResumePreview): boolean {
    if (request.origin === 'restore' && (preview.agent.state !== 'interrupted' || preview.agent.replacement)) return false;
    return request.origin !== 'send' || (preview.agent.state === 'stopped' && !preview.agent.replacement);
  }

  async function confirm(request: Request, preview: ResumePreview, edits: ResumeEdit[], reviewed: boolean) {
    if (active.current !== request || sending.current) return;
    sending.current = true;
    setView({ request, preview, busy: true });
    try {
      const answer = await factoryLaunch.continueStoppedAgent?.(request.sessionId, preview.revision, edits, reviewed);
      if (active.current !== request) return;
      if (answer?.ok) {
        close(request, true);
      } else if (answer?.reason === 'open_terminal') {
        close(request, false);
        openFactoryAgentTerminal(answer.session_id ?? request.sessionId);
      } else if (answer?.reason === 'open_agent') {
        close(request, false);
        openFactoryAgentPage(answer.session_id ?? request.sessionId);
      } else if (isHeldResume(answer) || answer?.reason === 'stale') {
        /* A held Resume may have saved the note's edits, or resumed the
           coordinator, before it stopped, so the next click needs a fresh read too. */
        const why = isHeldResume(answer)
          ? { held: { reason: answer.reason, target: preview.coordinator?.session_id === answer.session_id ? preview.coordinator : preview.agent } }
          : { notice: 'stale' as const };
        const fresh = await factoryLaunch.previewStoppedAgent?.(request.sessionId).catch(() => null);
        if (active.current !== request) return;
        if (fresh && allowed(request, fresh)) setView({ request, preview: fresh, busy: false, ...why });
        else failure(request, why);
      } else {
        failure(request, { notice: 'unavailable' });
      }
    } catch {
      failure(request, { notice: 'unavailable' });
    } finally {
      if (active.current === request) sending.current = false;
    }
  }

  async function read(request: Request) {
    try {
      const preview = await factoryLaunch.previewStoppedAgent?.(request.sessionId);
      if (active.current !== request) return;
      if (!preview) return failure(request, { notice: 'unavailable' });
      if (!allowed(request, preview)) return failure(request, { notice: request.origin === 'send' && preview.agent.replacement ? 'wrongWriter' : 'stale' });
      // A fresh process starts with the reviewed note as its start line.
      // Ordinary Send/Continue already covers the resume in its original conversation.
      const freshStart = preview.agent.replacement || preview.coordinator?.state === 'done' || preview.coordinator?.replacement;
      const recipientsChanged = request.origin === 'send' && request.expectedCoordinator !== (preview.coordinator?.session_id ?? null);
      /* A page's Resume always shows the note first, with or without one. */
      const requiresReview = request.origin === 'page' || freshStart || recipientsChanged || (request.origin === 'agents'
        ? preview.agent.state !== 'interrupted' || !!preview.agent.note || !!preview.coordinator
        : request.origin === 'restore' && !!preview.coordinator);
      if (requiresReview) setView({ request, preview, busy: false, ...(recipientsChanged && { notice: 'stale' as const }) });
      else await confirm(request, preview, [], false);
    } catch {
      failure(request, { notice: 'unavailable' });
    }
  }

  const begin: Begin = (sessionId, options, paused, signal) => {
    if (signal.aborted || active.current) return Promise.resolve(false);
    return new Promise(resolve => {
      const request: Request = { ...options, sessionId, paused, anchor: options.anchor ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null),
        finish: resolve, detach: () => signal.removeEventListener('abort', cancel) };
      const cancel = () => close(request, false);
      active.current = request;
      signal.addEventListener('abort', cancel, { once: true });
      setView({ request, preview: null, busy: false });
      void read(request);
    });
  };
  useLayoutEffect(() => () => {
    const request = active.current;
    if (request) close(request, false);
  }, [scope]);
  const popover = view && <ResumeNotePopover key={view.request.sessionId + '/' + (view.preview?.revision ?? '')}
    anchor={view.request.anchor ?? null} agentName={view.request.agentName} preview={view.preview} paused={view.request.paused} notice={view.notice} held={view.held} busy={view.busy}
    onOpenTerminal={sessionId => { close(view.request, false); openFactoryAgentTerminal(sessionId); }}
    onClose={() => close(view.request, false)} onConfirm={edits => { if (view.preview) void confirm(view.request, view.preview, edits, true); }} />;
  const dismiss = () => {
    const request = active.current;
    if (request && !sending.current) close(request, false);
  };
  return { begin, pending: !!view, busy: !!view?.busy, openAnchor: view?.request.anchor ?? null, dismiss, popover };
}

const ResumeContext = createContext<Controller | null>(null);

/** One review across workspace panes, crash recovery and Library. */
export function AgentResumeProvider({ children, scope }: { children: ReactNode; scope?: string | null }) {
  const controller = useResumeController(scope);
  return <ResumeContext.Provider value={controller}>{children}{controller.popover}</ResumeContext.Provider>;
}

/** Standalone agent surfaces have the same behavior as the complete workspace.
 * Unmounting the origin discards its outstanding review and delivery callback. */
export function useAgentResume() {
  const shared = useContext(ResumeContext);
  const local = useResumeController();
  const controller = shared ?? local;
  const snapshot = useInboxSnapshot();
  const latest = useRef({ begin: controller.begin, snapshot });
  useLayoutEffect(() => { latest.current = { begin: controller.begin, snapshot }; }, [controller.begin, snapshot]);
  const lifetime = useRef<AbortController | null>(null);
  useEffect(() => () => { lifetime.current?.abort(); }, []);
  const requestResume = useCallback((sessionId: string, options: ResumeOptions) => {
    if (!lifetime.current || lifetime.current.signal.aborted) lifetime.current = new AbortController();
    return latest.current.begin(sessionId, options, pausedSessions(latest.current.snapshot), lifetime.current.signal);
  }, []);
  return {
    requestResume, pending: controller.pending, busy: controller.busy, openAnchor: controller.openAnchor, dismiss: controller.dismiss,
    popover: shared ? null : local.popover,
  };
}
