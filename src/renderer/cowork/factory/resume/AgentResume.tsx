import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { ResumeEdit, ResumePreview } from '../../../../shared/factory-resume';
import { factoryLaunch } from '../../../platform/host';
import { openFactoryAgentPage, openFactoryAgentTerminal } from '../agent/agentPage';
import { ResumeNotePopover, type Notice } from './ResumeNotePopover';

export interface ResumeOptions {
  origin: 'agents' | 'page' | 'restore' | 'send';
  anchor?: HTMLElement | null;
  expectedCoordinator?: string | null;
  /* The agent's title as the caller names it, for the note's title before its preview loads or after a refusal. */
  agentName?: string;
}
interface Request extends ResumeOptions {
  sessionId: string;
  finish: (ok: boolean) => void;
  detach: () => void;
}
interface View {
  request: Request;
  preview: ResumePreview | null;
  busy: boolean;
  notice?: Notice;
}
type Begin = (sessionId: string, options: ResumeOptions, signal: AbortSignal) => Promise<boolean>;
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

  function failure(request: Request, notice: Notice) {
    if (active.current !== request) return;
    setView({ request, preview: null, busy: false, notice });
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
      } else if (answer?.reason === 'stale') {
        const fresh = await factoryLaunch.previewStoppedAgent?.(request.sessionId);
        if (active.current !== request) return;
        if (fresh && allowed(request, fresh)) setView({ request, preview: fresh, busy: false, notice: 'stale' });
        else failure(request, 'stale');
      } else {
        failure(request, 'unavailable');
      }
    } catch {
      failure(request, 'unavailable');
    } finally {
      if (active.current === request) sending.current = false;
    }
  }

  async function read(request: Request) {
    try {
      const preview = await factoryLaunch.previewStoppedAgent?.(request.sessionId);
      if (active.current !== request) return;
      if (!preview) return failure(request, 'unavailable');
      if (!allowed(request, preview)) return failure(request, request.origin === 'send' && preview.agent.replacement ? 'wrongWriter' : 'stale');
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
      failure(request, 'unavailable');
    }
  }

  const begin: Begin = (sessionId, options, signal) => {
    if (signal.aborted || active.current) return Promise.resolve(false);
    return new Promise(resolve => {
      const request: Request = { ...options, sessionId, anchor: options.anchor ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null),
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
    anchor={view.request.anchor ?? null} agentName={view.request.agentName} preview={view.preview} notice={view.notice} busy={view.busy}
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
  const begin = useRef(controller.begin);
  useLayoutEffect(() => { begin.current = controller.begin; }, [controller.begin]);
  const lifetime = useRef<AbortController | null>(null);
  useEffect(() => () => { lifetime.current?.abort(); }, []);
  const requestResume = useCallback((sessionId: string, options: ResumeOptions) => {
    if (!lifetime.current || lifetime.current.signal.aborted) lifetime.current = new AbortController();
    return begin.current(sessionId, options, lifetime.current.signal);
  }, []);
  return {
    requestResume, pending: controller.pending, busy: controller.busy, openAnchor: controller.openAnchor, dismiss: controller.dismiss,
    popover: shared ? null : local.popover,
  };
}
