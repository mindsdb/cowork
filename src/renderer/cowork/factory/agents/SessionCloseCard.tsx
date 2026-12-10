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
import type { FactoryAsk } from '../asks/types';
import type { InboxAgent } from '../inbox/inboxModel';
import { agentTitle } from './agentsLabels';
import type { Translate } from '../inbox/inboxLabels';
import { keepRunning } from './agentsRequests';
import { EndAgentBody, useCloseCheck, useEndAgent } from './EndAgentConfirm';
import '../asks/ask-cards.css';

/* What the card reads of the agent's row to name it. */
export type SessionCloseAgent = Pick<InboxAgent, 'name' | 'flow_agent'>;

/* The card's question, "End Build?". A Needs you row in the Inbox repeats it
   under its title. `t` is the factoryAgents namespace. */
export function sessionCloseTitle(t: Translate, ask: FactoryAsk, agent: SessionCloseAgent | undefined): string {
  return t('end.title', { name: agent ? agentTitle(t, agent) : ask.agent_name ?? '' });
}

export interface SessionCloseCardProps {
  ask: FactoryAsk;
  /* The agent's row, when the caller knows it: the card names the agent by
     its kind. Without it, the card names the ask's agent_name. */
  agent?: SessionCloseAgent;
  workItem?: string;
  /* Only the visible view announces when the same ask appears in several tabs. */
  announce?: boolean;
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

export function SessionCloseCard({ ask, agent, workItem, announce = true }: SessionCloseCardProps) {
  const { t: factoryT } = useTranslation('factory');
  const { t } = useTranslation('factoryAgents');
  const sessionId = ask.session_id ?? '';
  const open = ask.state === 'open' && sessionId !== '';
  const handle = agent?.name ?? ask.agent_name ?? '';
  const name = agent ? agentTitle(t, agent) : handle;
  const check = useCloseCheck(sessionId, open);
  /* A successful answer holds both buttons off until the stream closes the
     ask, so a click in that gap can't reach a request that is gone. */
  const [answered, setAnswered] = useState(false);
  const ending = useEndAgent(sessionId, name, check, () => setAnswered(true));
  const [keeping, setKeeping] = useState(false);
  const [keepFailed, setKeepFailed] = useState(false);
  const keepSent = useRef(false);
  const liveRegion = useRef<HTMLDivElement>(null);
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

  return <article className="factory-ask">
    <div ref={liveRegion} role="status" aria-live="polite" className="sr-only" />
    {open ? <DecisionTray focusOnMount={false} label={label} actions={{
      secondary: { label: keeping ? t('end.keeping') : t('end.cancel'), busy: keeping, disabled: off, onClick: () => void keep() },
      primary: {
        label: ending.busy ? t('end.ending') : t('end.confirm'), tone: 'danger', busy: ending.busy,
        disabled: off || ending.gone || check.load.state === 'loading', onClick: end,
      },
    }}>
      <div className="factory-ask__body">
        <p className="factory-ask__line">{line}</p>
        <h3 className="code-decision-tray__question">{sessionCloseTitle(t, ask, agent)}</h3>
        <EndAgentBody name={name} handle={handle} check={check} changed={ending.changed}
          coordinator={agent?.flow_agent === 'coordinator'} />
        {ending.error && <p role="alert">{ending.error}</p>}
        {keepFailed && <p role="alert">{t('end.keepFailed', { name })}</p>}
      </div>
    </DecisionTray> : <p className="factory-ask__line">{line}</p>}
  </article>;
}
