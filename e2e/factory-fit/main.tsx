/* Test-only entry: Factory's parts at the widths a pane takes, so Playwright
   can measure that their text and buttons stay inside their boxes, which
   happy-dom can't lay out. `?part` names the part, and `width` sets the width
   of the pane around it (1080 by default, a work item's page at 1,440). The
   Normal look in Dark is the default, as the boards draw it. `spacing` widens
   every letter by that many pixels: Linux draws the same font a little wider
   than macOS, and other languages have longer words, so a line that only just
   fits here wraps there.
   body[data-ready] is set once the part shows. */
import { Suspense, type ComponentType } from 'react';
import { createRoot } from 'react-dom/client';
/* The global CSS loads before the parts' own, as CoworkApp loads it, so a
   part's rule wins over a shared one of the same weight. */
import '../../src/renderer/cowork/styles/tailwind.css';
import '../../src/renderer/cowork/styles/globals.css';
import { whenI18nReady } from '../../src/renderer/lib/i18n';
import { HistoryRows, RefusedRow, RepeatedCard } from './asks';
import { AgentRows } from './agent-rows';
import { AskPage } from './ask-pages';
import { ButtonRows } from './button-rows';
import { Chat } from './chat';
import { CodeTask, EngineChat } from './code-composers';
import { Coordinator } from './coordinator';
import { DetailsFoot } from './details-foot';
import { Foot, Projects, WorkItems, WorkItemTitle } from './lists';
import { NextAgentWarnings } from './next-agent-checks';
import { OptionalTicket } from './optional-ticket';
import { SessionFoot } from './session-foot';
import { SideBar } from './sidebar';
import { TerminalFocus } from './terminal-focus';

const PARTS: Readonly<Record<string, ComponentType>> = {
  'ask-page': AskPage, history: HistoryRows, repeated: RepeatedCard, refused: RefusedRow,
  work: WorkItems, title: WorkItemTitle, agents: AgentRows, projects: Projects, foot: Foot, chat: Chat, coordinator: Coordinator, sidebar: SideBar,
  'details-foot': DetailsFoot, 'button-rows': ButtonRows, 'session-foot': SessionFoot, engine: EngineChat, 'code-task': CodeTask,
  'optional-ticket': OptionalTicket, 'terminal-focus': TerminalFocus, 'next-agent-checks': NextAgentWarnings,
};

const params = new URLSearchParams(location.search);
const part = params.get('part') ?? '';
const Part = PARTS[part];
if (!Part) throw new Error(`no part "${part}"; the parts are ${Object.keys(PARTS).join(', ')}`);

document.body.setAttribute('data-theme', params.get('theme') === 'light' ? 'light' : 'dark');
document.body.setAttribute('data-skin', 'normal');
document.body.style.background = 'var(--surface)';
const spacing = Number(params.get('spacing') ?? 0);
if (spacing) {
  const wide = document.createElement('style');
  wide.textContent = `* { letter-spacing: ${spacing}px !important; }`;
  document.head.append(wide);
}

await whenI18nReady();
createRoot(document.getElementById('root')!).render(
  <main data-testid="pane" style={{ width: Number(params.get('width') ?? 1080), containerType: 'inline-size' }}>
    <Suspense><Part /></Suspense>
  </main>,
);
requestAnimationFrame(() => document.body.setAttribute('data-ready', '1'));
