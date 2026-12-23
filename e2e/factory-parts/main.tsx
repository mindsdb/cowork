/* Test-only page: Factory's shared parts and the workspace's pane bar, so
   Playwright can measure them (happy-dom has no layout). Two entries load it:
   tailwind-first.tsx for / and tailwind-last.tsx for /tailwind-last.html, so a
   part can be measured with Tailwind on either side of the app's CSS. The default draws
   every part. `?view=bar` draws the real workspace in a pane `width` px wide
   (590 by default), open on an agent of a work item, with `secondItem=1` for two work items and `switch=1` for the mode switch
   a collapsed side bar puts in the bar, and `route=inbox` to open on the
   Inbox in place of the agent. The dark theme is the default,
   as the boards draw it; `?theme=light` draws the light one. The Normal
   look is the default too; `?skin=custom` applies a custom look with a
   green accent, as Settings does, and `accent` sets another. `?view=sidebar`
   draws the Inbox's side bar groups `width` px wide (300 by default), and
   `?view=send-queue` a hosted tab's send queue at two widths (queue.tsx),
   with `twins=1` for its items without their off lines. `?view=shared` draws
   the parts Cowork and Factory share (shared.tsx). body[data-ready] is
   set once the parts show. */
import React from 'react';
import { createRoot } from 'react-dom/client';
/* The global CSS loads before the parts' own, as CoworkApp loads it, so a
   part's rule wins over a shared one of the same weight (the workspace's
   26px Back over .icon-btn's 28px). */
import '../../src/renderer/cowork/styles/globals.css';
import { applyCustomTheme, DEFAULT_CUSTOM_THEME } from '../../src/renderer/lib/customTheme';
import { Bar } from './bar';
import { Gallery } from './gallery';
import { SendQueue } from './queue';
import { SharedParts } from './shared';
import { SideBar } from './sidebar';

const params = new URLSearchParams(location.search);
const theme = params.get('theme') === 'light' ? 'light' : 'dark';
const custom = params.get('skin') === 'custom';
document.body.setAttribute('data-theme', theme);
document.body.setAttribute('data-skin', custom ? 'custom' : 'normal');
if (custom) applyCustomTheme({ ...DEFAULT_CUSTOM_THEME, accent: params.get('accent') ?? '#22c55e' }, theme);
document.body.style.background = 'var(--surface)';

const view = params.get('view');
const page = view === 'bar'
  ? <Bar width={Number(params.get('width') ?? 590)} secondItem={params.get('secondItem') === '1'}
    modeSwitch={params.get('switch') === '1'} inbox={params.get('route') === 'inbox'} />
  : view === 'sidebar' ? <SideBar width={Number(params.get('width') ?? 300)} />
    : view === 'send-queue' ? <SendQueue twins={params.get('twins') === '1'} />
      : view === 'shared' ? <SharedParts /> : <Gallery />;

createRoot(document.getElementById('root')!).render(page);
if (view !== 'bar' && view !== 'sidebar') requestAnimationFrame(() => document.body.setAttribute('data-ready', '1'));
