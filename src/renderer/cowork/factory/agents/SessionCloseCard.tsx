/*
 * The Inbox card for an agent's own request to end (`session_close`): End
 * agent's confirm for that agent, in place. End agent ends it through desktop
 * main, which answers the request; Cancel answers it with "keep running", and
 * the agent goes on. The request puts its work item under Needs you
 * (inboxModel's BLOCKING_ASK_KINDS), while the agent's row stays where the
 * sidecar's SessionRow.group puts it, since the request never holds the agent.
 */
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from '../../../lib/i18n';
import { DecisionTray } from '../../code/DecisionTray';
import type { WorkItemMode } from '../../../../shared/factory-contract';
import type { ActionBarProps } from '../../components/ui/ActionBar';
import { AskRefusal, AskRowRefusal } from '../asks/AskRefusal';
import { AskDetails, AskRow, AskRowIcon, DetailsActions, useKeptContent } from '../asks/AskRow';
import { sessionCloseName, sessionCloseTitle, type AskAgentRow } from '../asks/askHeading';
import { AutoTag, autoTagKind, TaggedLine } from '../asks/AutoTag';
import type { FactoryAsk } from '../asks/types';
import { keepRunning } from './agentsRequests';
import { useInboxSnapshot } from '../inbox/inboxSnapshot';
import { SessionEndLine, SessionLosses } from '../subSessions/EndSessionDialog';
import { sessionAndParent } from '../subSessions/sessionReport';
import { EndAgentBody } from './EndAgentConfirm';
import { useCloseCheck, useEndAgent } from './useEndAgent';
import '../asks/ask-cards.css';

export interface SessionCloseCardProps {
  ask: FactoryAsk;
  /* The agent's row, when the caller knows it: the card names the agent by
     its kind. Without it, the card names the ask's agent_name. */
  agent?: AskAgentRow;
  workItem?: string;
  /* The work item's mode: in Auto, the line ends with "Needs you", since
     Auto never ends an agent. */
  workItemMode?: WorkItemMode;
  /* Only the visible view announces when the same ask appears in several tabs. */
  announce?: boolean;
  /* `row`: one row with Cancel, End agent and Details, as the agent page and
     the work item page show open asks (AskRow). */
  layout?: 'card' | 'row';
}

type AnnouncementState = NonNullable<FactoryAsk['announcementState']>;
/* A standalone card's opening announcement, as FactoryAskCard keeps it. A
   store-backed card uses the history useFactoryAsks keeps for each open ask. */
const standaloneAnnouncements = new WeakMap<FactoryAsk, AnnouncementState>();

/* Whether this ask's opening is still unannounced in every view, marking it
   announced. */
function claimOpening(ask: FactoryAsk): boolean {
  let entry = ask.announcementState ?? standaloneAnnouncements.get(ask);
  if (!entry) {
    entry = { opened: false, minute: false };
    standaloneAnnouncements.set(ask, entry);
  }
  if (entry.opened) return false;
  entry.opened = true;
  return true;
}

export function SessionCloseCard({ ask, agent, workItem, workItemMode, announce = true, layout = 'card' }: SessionCloseCardProps) {
  const { t: factoryT } = useTranslation('factory');
  const { t } = useTranslation('factoryAgents');
  const sessionId = ask.session_id ?? '';
  const open = ask.state === 'open' && sessionId !== '';
  const handle = agent?.name ?? ask.agent_name ?? '';
  const name = sessionCloseName(t, ask, agent);
  const check = useCloseCheck(sessionId, open);
  const session = sessionAndParent(useInboxSnapshot(), sessionId);
  /* A successful answer holds both buttons off until the stream closes the
     ask, so a click in that gap can't reach a request that is gone. */
  const [answered, setAnswered] = useState(false);
  const ending = useEndAgent(sessionId, name, check, () => setAnswered(true));
  const [keeping, setKeeping] = useState(false);
  const [keepFailed, setKeepFailed] = useState(false);
  const keepSent = useRef(false);
  const liveRegion = useRef<HTMLDivElement>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const detailsContent = useKeptContent();
  const off = answered || ending.busy || keeping;
  const label = name
    ? factoryT('asks.agentKind', { agent: name, kind: factoryT('asks.kinds.session_close') })
    : factoryT('asks.kinds.session_close');
  const state = open && answered ? 'answered' : ask.state;

  /* The live region gets its words from here, not from state, so an
     announcement never re-renders the card. */
  useEffect(() => {
    const region = liveRegion.current;
    if (!region) return;
    if (!open || !announce) { region.textContent = ''; return; }
    if (region.closest('[inert], [hidden], [aria-hidden="true"]') || !claimOpening(ask)) return;
    region.textContent = name ? factoryT('asks.needsYou', { agent: name }) : factoryT('asks.needsAnswer');
  }, [announce, open, name, factoryT, ask]);

  async function keep() {
    if (keepSent.current || off) return;
    keepSent.current = true;
    setKeeping(true);
    setKeepFailed(false);
    try {
      await keepRunning(sessionId);
      setAnswered(true);
    } catch { setKeepFailed(true); }
    finally { keepSent.current = false; setKeeping(false); }
  }

  function end() {
    if (keepSent.current || off) return;
    void ending.end();
  }

  /* One gray line names the agent and the work item, then any state but Open. */
  const parts: string[] = [name, workItem].filter((part): part is string => Boolean(part));
  const line = [...(parts.length ? parts : [factoryT('asks.kinds.session_close')]),
    ...(state === 'open' ? [] : [factoryT('asks.states.' + state)])].join(' · ');
  const tag = autoTagKind(ask, workItemMode);

  const actions: ActionBarProps = {
    secondary: { label: keeping ? t('end.keeping') : t('end.cancel'), busy: keeping, disabled: off, onClick: () => void keep() },
    primary: {
      label: ending.busy ? t('end.ending') : t('end.confirm'), tone: 'danger', busy: ending.busy,
      disabled: off || ending.gone || check.load.state === 'loading', onClick: end,
    },
  };
  const title = sessionCloseTitle(t, ask, agent);
  const body = <>
    {session ? <div className="grid gap-2">
      {ending.changed && <p role="status" className="m-0">{t('end.changed')}</p>}
      <SessionEndLine {...session} />
      <SessionLosses name={name} check={check} />
    </div> : <EndAgentBody name={name} handle={handle} check={check} changed={ending.changed}
      coordinator={agent?.flow_agent === 'coordinator'} />}
    {ending.error && <p role="alert">{ending.error}</p>}
    {keepFailed && <p role="alert">{t('end.keepFailed', { name })}</p>}
  </>;

  if (layout === 'row' && open) return <>
    <AskRow tone="ask" icon={<AskRowIcon kind="session_close" tone="ask" />} kind={factoryT('asks.kinds.session_close')} text={title}
      note={tag && <AutoTag kind={tag} />}
      onDetails={() => setDetailsOpen(true)} live={<div ref={liveRegion} role="status" aria-live="polite" className="sr-only" />} actions={actions} />
    {!detailsOpen && <AskRowRefusal ask={ask} />}
    <AskDetails open={detailsOpen} onClose={() => setDetailsOpen(false)} title={title}
      subtitle={tag ? <TaggedLine kind={tag}><span>{line}</span></TaggedLine> : line} content={detailsContent}>
      <article className="factory-ask factory-ask--details">
        <div className="factory-ask-details__panel">{body}{detailsOpen && <AskRefusal ask={ask} />}</div>
        <DetailsActions actions={actions} />
      </article>
    </AskDetails>
  </>;

  return <article className="factory-ask">
    <div ref={liveRegion} role="status" aria-live="polite" className="sr-only" />
    {open ? <DecisionTray focusOnMount={false} label={label} actions={actions}>
      <div className="factory-ask__body">
        <TaggedLine kind={tag}><p className="factory-ask__line">{line}</p></TaggedLine>
        <h3 className="code-decision-tray__question">{title}</h3>
        {body}
        <AskRefusal ask={ask} />
      </div>
    </DecisionTray> : <p className="factory-ask__line">{line}</p>}
  </article>;
}
