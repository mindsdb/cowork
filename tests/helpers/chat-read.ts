// A made-up chat channel for computer-api.1's read (fixture only: never the owner's apps).
import type { Frame, RawNode, RawWindowRead } from '../../src/shared/computer-map';

/* A made-up chat channel (Northwind's #acmehub_daily_stats), virtualized as Slack's is: only the rows on screen are in
   the read. Each message row: the author's name (a button), the time (a link), and its text in a few runs. */
export const LIST: Frame = [300, 100, 800, 600];
export type Row = { divider: string } | { author: string; time: string; text: string[] };
export const CHANNEL: Row[] = [
  { divider: 'Monday, December 21st' },
  { author: 'Report Bot', time: '9:00 AM', text: ['Daily stats for Dec 21:', 'signups 120, revenue $4,100'] },
  { divider: 'Yesterday' },
  { author: 'Report Bot', time: '9:00 AM', text: ['Daily stats for Dec 22:', 'signups 140, revenue $4,600'] },
  { author: 'Dana Example', time: '9:30 AM', text: ['Nice jump in signups'] },
  { divider: 'Today' },
  { author: 'Report Bot', time: '9:00 AM', text: ['Daily stats for Dec 23:', 'signups 155, revenue $5,020'] },
  { author: 'Dana Example', time: '9:12 AM', text: ['Best day this month'] },
];

/** The read of the window with rows [from, from + shown) on screen, as the helper gives it. */
export function chatRead(from: number, shown = 4, rows: Row[] = CHANNEL): RawWindowRead {
  const nodes: RawNode[] = [];
  const add = (p: number, k: string, n: Omit<RawNode, 'k' | 'p'>) => { nodes.push({ k: [...(p >= 0 ? nodes[p]!.k : []), k], p, ...n }); return nodes.length - 1; };
  const win = add(-1, 'window', { role: 'AXWindow', title: 'acmehub_daily_stats (Channel) - Northwind - 3 new items - Slack', frame: [0, 25, 1400, 900] });
  add(win, 'sidebar', { role: 'AXList', label: 'Channels', frame: [0, 100, 260, 700] });
  const area = add(win, 'messages', { role: 'AXScrollArea', frame: LIST });
  const list = add(area, 'list', { role: 'AXList', label: 'Messages', frame: LIST });
  rows.slice(from, from + shown).forEach((r, i) => {
    const y = LIST[1] + i * 140;
    const row = add(list, `row#${from + i}`, { role: 'AXGroup', frame: [300, y, 800, 130] });
    if ('divider' in r) { add(row, 'divider', { role: 'AXHeading', title: r.divider, frame: [600, y + 50, 200, 20] }); return; }
    add(row, 'author', { role: 'AXButton', title: r.author, frame: [360, y + 5, 120, 20], actions: ['AXPress'] });
    add(row, 'time', { role: 'AXLink', title: r.time, frame: [490, y + 5, 60, 20] });
    const body = add(row, 'body', { role: 'AXGroup', frame: [360, y + 30, 700, 90] });
    r.text.forEach((t, j) => add(body, `text#${j}`, { role: 'AXStaticText', value: t, frame: [360, y + 30 + j * 20, 700, 20] }));
  });
  return { nodes, window_title: 'acmehub_daily_stats (Channel) - Northwind - 3 new items - Slack', menus: [] };
}

