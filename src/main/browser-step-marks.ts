/*
 * Where the agent acts, shown to the person over the in-app browser: a ring
 * where a click lands, an outline on the field it types into.
 *
 * The mark is a view of its own above the tab, never a node in the page, so
 * the agent's page reads and screenshots see only the page. Electron passes
 * no click through a view, so the mark covers only its target, for about a
 * second. Its page is fixed: sandboxed, no script, no node integration, and
 * it loads nothing.
 */

import { type BrowserWindow, WebContentsView } from 'electron';
import { diagnostic } from '../shared/diagnostics';
import type { StepMark } from './browser-input';
import type { ViewBounds } from './browser-sessions';

export const MARK_MS = 1_000;
const RING_PX = 36;
const OUTLINE_PAD_PX = 4;

function markPage(shape: string): string {
  const html = '<!doctype html><html><head>'
    + `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">`
    + '<style>html,body{margin:0;height:100%;overflow:hidden;background:transparent}'
    + `div{box-sizing:border-box;width:100%;height:100%;border:3px solid #2f6feb;${shape};`
    + `animation:fade ${MARK_MS}ms ease-out forwards}`
    + '@keyframes fade{0%,70%{opacity:1}100%{opacity:0}}</style></head><body><div></div></body></html>';
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

const RING_PAGE = markPage('border-radius:50%');
const OUTLINE_PAGE = markPage('border-radius:6px;background:rgba(47,111,235,.12)');

/**
 * The mark's place in the window: around the point or the field, cut to the
 * tab's view, or null when none of it is in view.
 */
export function markBounds(mark: StepMark, tab: ViewBounds): ViewBounds | null {
  const around = mark.kind === 'point'
    ? { x: mark.at.x - RING_PX / 2, y: mark.at.y - RING_PX / 2, width: RING_PX, height: RING_PX }
    : {
      x: mark.box.x - OUTLINE_PAD_PX,
      y: mark.box.y - OUTLINE_PAD_PX,
      width: mark.box.width + 2 * OUTLINE_PAD_PX,
      height: mark.box.height + 2 * OUTLINE_PAD_PX,
    };
  const left = Math.max(around.x, 0);
  const top = Math.max(around.y, 0);
  const right = Math.min(around.x + around.width, tab.width);
  const bottom = Math.min(around.y + around.height, tab.height);
  if (right <= left || bottom <= top) return null;
  return {
    x: Math.round(tab.x + left),
    y: Math.round(tab.y + top),
    width: Math.round(right - left),
    height: Math.round(bottom - top),
  };
}

/** One tab's mark: shown over the tab for MARK_MS, then taken away. */
export class StepMarks {
  private view: WebContentsView | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly window: () => BrowserWindow | null) {}

  show(mark: StepMark, tab: ViewBounds): void {
    const win = this.window();
    const bounds = markBounds(mark, tab);
    if (!win || !bounds) return;
    const view = this.view ?? this.create();
    view.setBounds(bounds);
    // Adding a child it already has moves it to the top, above the tab.
    win.contentView.addChildView(view);
    view.webContents.loadURL(mark.kind === 'point' ? RING_PAGE : OUTLINE_PAGE).catch((error: unknown) => {
      diagnostic('main.browser-step-marks', 'INFO', 'browser_step_mark_did_not_load', error);
    });
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.hide(), MARK_MS);
  }

  hide(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.view) this.window()?.contentView.removeChildView(this.view);
  }

  close(): void {
    this.hide();
    if (this.view && !this.view.webContents.isDestroyed()) this.view.webContents.close();
    this.view = null;
  }

  private create(): WebContentsView {
    const view = new WebContentsView({
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false, partition: 'browser-step-marks' },
    });
    view.setBackgroundColor('#00000000');
    view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    view.webContents.on('will-navigate', (event) => event.preventDefault());
    this.view = view;
    return view;
  }
}
