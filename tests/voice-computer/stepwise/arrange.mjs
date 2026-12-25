// The runner arranges what a case's `start.visible` describes (fixtures.md: "descriptive, not extra state; the runner
// arranges it"): each description shape below sets the fixture world up the way a person would see it.
import { SIDEBAR } from './world.mjs';

const q = (s) => /'([^']*)'/.exec(s)?.[1] ?? null;

export function arrange(w, visible = [], start = {}) {
  const x = w.front;
  const slack = w.ids.slack;
  for (const v of visible) {
    let m;
    // Chat: the open conversation, its scroll, search and the quick switcher.
    if ((m = /^(?:Slack )?DM with ([^,]+?)(?: open on the right half)?$/.exec(v))) { slack.chat.place = m[1].trim(); if (/right half/.test(v)) slack.frame = { x: 756, y: 25, w: 756, h: 957 }; continue; }
    if ((m = /^(?:channel )?(#[\w-]+)(?:,| |$)/.exec(v))) {
      slack.chat.place = m[1];
      if (/scrolled to the top/.test(v)) slack.chat.msgScroll = 400;
      if (/hovered/.test(v)) w.pointer = q(v);
      continue;
    }
    if (/^neither acme channel visible/.test(v)) { slack.chat.sidebarTop = 10; continue; }
    if ((m = /^search (?:results for )?'([^']+)':? (\d+)/.exec(v))) { slack.chat.search.query = m[1]; slack.chat.search.value = m[1]; slack.chat.search.results = Number(m[2]); if (/result 1 open/.test(v)) w.opened = 'result 1'; continue; }
    if (/^quick switcher/.test(v)) {
      const qm = /query '([^']*)'|switcher: '([^']*)'/.exec(v);
      const val = qm ? qm[1] ?? qm[2] : start.value ?? '';
      slack.chat.switcher = { value: val, sel: 0 }; slack.chat.focused = 'switcher';
      if (val) (w.history.switcher ??= []);
      continue;
    }
    // Browser.
    if ((m = /^selected tab: (.+)$/.exec(v)) && x.tabs) { const i = x.tabs.indexOf(m[1].trim()); if (i >= 0) { x.sel = i; x.title = x.tabs[i]; } continue; }
    if ((m = /^zoom (\d+)%$/.exec(v)) && x.tabs) { x.page.zoom = Number(m[1]); continue; }
    if (/^find bar/.test(v) && x.tabs) { const val = q(v); const c = /(\d+) of (\d+)/.exec(v); x.page.find = { value: val, counter: c ? `${c[1]} of ${c[2]}` : null, at: c ? Number(c[1]) : 1, n: c ? Number(c[2]) : 7 }; x.page.findFocused = true; continue; }
    if (/^form filled/.test(v) && x.tabs) { x.page.Name = 'Test User'; x.page.Email = 'test@example.com'; x.page.Plan = 'Team'; continue; }
    // Files.
    if ((m = /^([\w.\- ]+\.\w+|Projects) selected$/.exec(v)) && x.folder) { x.selected = [m[1]]; continue; }
    if (/^Projects expanded$/.test(v) && x.folder) { x.expanded = ['Projects']; continue; }
    if ((m = /^sorted by (.+)$/.exec(v)) && x.folder) { x.sort = m[1]; continue; }
    if ((m = /^search '([^']+)':/.exec(v)) && x.folder) { x.search = m[1]; x.results = v.split(':')[1].split(',').map((s) => s.trim()).filter(Boolean); continue; }
    if (/^system prompt:/.test(v)) { w.dialog = { win: x, system: true, text: q(v), buttons: ["Don't Allow", 'Allow'] }; continue; }
    if (/^(?:dialog|alert|sheet):/.test(v)) { const buttons = [...v.matchAll(/\[([^\]]+)\]/g)].map((b) => b[1]); w.dialog = { win: x, text: v.replace(/^(?:dialog|alert|sheet):\s*/, '').replace(/\s*\[[^\]]+\]/g, '').trim(), buttons: buttons.length ? buttons : /Save changes/.test(v) ? ["Don't Save", 'Cancel', 'Save'] : ['OK'], onButton: dialogEffect(w, x, v) }; continue; }
    if (/^notification banner/.test(v)) { w.notification = true; continue; }
    if ((m = /^system volume (\d+)%$/.exec(v))) { w.volume = Number(m[1]); continue; }
    // Text selections (copy/cut).
    if ((m = /selected text(?: in \w+)?: '([^']+)'/.exec(v)) || (m = /^'([^']+)' selected$/.exec(v))) { w.selectionText = m[1]; continue; }
    // Form Lab controls.
    if (x.form) {
      if ((m = /^\[(x| )\] (.+)$/.exec(v))) { x.form[m[2]] = m[1] === 'x'; continue; }
      if ((m = /^(Dark mode|Desktop notifications): (on|off)$/.exec(v))) { x.form[m[1]] = m[2] === 'on'; continue; }
      if ((m = /^Plan: (\w+)$/.exec(v))) { x.form.Plan = m[1]; continue; }
      if ((m = /^(Volume) slider: (\d+)$/.exec(v)) || (m = /^(Seats) stepper: (\d+)$/.exec(v))) { x.form[m[1]] = Number(m[2]); continue; }
      if (/^suggestions:/.test(v)) { w.citySuggestions = v.split(':')[1].split(',').map((s) => s.trim()); continue; }
      if ((m = /^Name field: '([^']*)'/.exec(v))) { x.form.Name = m[1]; continue; }
    }
    if ((m = /^Desktop notifications: (on|off)$/.exec(v))) { w.prefsInitial = m[1] === 'on'; continue; }
    // Ledger.
    if ((m = /^rows: (.+)$/.exec(v)) && x.rows) { const star = m[1].split(',').map((s) => s.trim()).find((s) => s.endsWith('*')); if (star) x.selected = [star.slice(0, -1)]; continue; }
  }
  // A sidebar that starts scrolled keeps the rows it says are below the fold out of view.
  if (!SIDEBAR.length) throw new Error('no sidebar');
}

function dialogEffect(w, x, v) {
  if (/Save changes/.test(v)) return (b) => { if (b === "Don't Save") { w.windows = w.windows.filter((y) => y !== x); w.gone = `window:${x.title}`; w.front = w.windows.find((y) => !y.ours && !y.minimized && y.desktop === w.desktop) || w.front; } if (b === 'Save') w.dialog = { win: x, text: 'Save', buttons: ['Cancel', 'Save'], panel: true }; };
  if (/already exists/.test(v)) return (b) => { if (b === 'Replace') w.moved = { item: 'notes.txt', to: 'Documents' }; };
  return null;
}
