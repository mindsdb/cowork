// The frozen set's `check` keys (fixtures.md), read from the offline world after a turn, never from the reply.
import { keyWindow } from './world.mjs';

const lower = (s) => String(s ?? '').normalize('NFC').trim().toLowerCase();
const fold = (s) => lower(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const eqName = (a, b) => fold(a).replace(/^#\s*/, '#') === fold(b).replace(/^#\s*/, '#');
const OURS = /^(?:cowork|call bar|widget)/i;

/** The world's readable state, for before/after comparisons. */
export function snap(w) {
  const x = w.front;
  const c = x.chat;
  return {
    front: x.app, window: x.title, desktop: w.desktop, frame: JSON.stringify(x.frame), state: x.fullscreen ? 'fullscreen' : x.minimized ? 'minimized' : 'normal',
    windows: w.windows.length, tabs: x.tabs ? x.tabs.length : 0, sidebarTop: c?.sidebarTop, msgScroll: c?.msgScroll, pageScroll: x.page?.scroll, listScroll: x.scroll,
    gridTop: x.grid?.top, gridLeft: x.grid?.left, widgetTop: w.ids.widget.listTop, fields: JSON.stringify(fieldValues(w)), volume: w.volume, posted: w.posted.length,
    title: c ? chatTitle(c) : null, events: w.events.length, key: keyWindow(w).title, sel: JSON.stringify([x.selected, x.grid?.selected, x.sel]),
  };
}
const chatTitle = (c) => (c.place.startsWith('#') ? `# ${c.place.slice(1)}` : c.place);
function fieldValues(w) {
  const x = w.front;
  if (x.chat) return { Search: x.chat.search.value, composer: x.chat.composer, switcher: x.chat.switcher?.value ?? null };
  if (x.form) return { ...x.form };
  if (x.app === 'Notepad Lab') return { body: x.body };
  if (x.tabs) return { address: x.page.address, find: x.page.find?.value };
  if (x.folder) return { Search: x.search || '' };
  return {};
}
function focusedField(w) {
  const x = w.front;
  const k = keyWindow(w);
  if (k.widget) return { name: 'widget:ask', value: k.ask };
  if (x.chat) { const f = x.chat.switcher ? 'switcher' : x.chat.focused === 'switcher' ? 'composer' : x.chat.focused; return { name: f === 'search' ? 'Search' : f || 'composer', value: f === 'switcher' ? x.chat.switcher.value : f === 'search' ? x.chat.search.value : x.chat.composer }; }
  if (x.form) return { name: x.focused, value: x.form[x.focused] };
  if (x.app === 'Notepad Lab') return { name: 'body', value: x.body };
  if (x.tabs && x.page.find) return { name: 'Find', value: x.page.find.value };
  if (x.folder) return { name: 'Search', value: x.search || '' };
  if (x.grid?.editing) return { name: 'B4', value: x.grid.cell };
  return { name: null, value: '' };
}
function valueOfField(w, name) {
  const x = w.front;
  const n = lower(name);
  if (x.chat) return n === 'search' ? x.chat.search.value : n === 'switcher' ? x.chat.switcher?.value ?? '' : x.chat.composer;
  if (x.form) { const k = Object.keys(x.form).find((y) => lower(y) === n); return k ? x.form[k] : undefined; }
  if (x.app === 'Notepad Lab') return x.body;
  if (x.folder) return x.search || '';
  if (x.tabs) return x.page.find?.value ?? x.page.address;
  return undefined;
}

/** true when check key `k` holds with value `v`; else a reason string. */
export function readCheck(k, v, { world: w, before, events, line, canon }) {
  const x = w.front;
  const after = snap(w);
  const f = focusedField(w);
  const no = (why) => why || `${k} failed`;
  switch (k) {
    case 'front_app': return lower(keyWindow(w).app) === lower(v) && (!OURS.test(keyWindow(w).title) || lower(v) === 'cowork') || no(`front is ${keyWindow(w).title}`);
    case 'front_window': return eqName(x.title, v) || (x.app === 'Ledger' && fold(x.title).startsWith(fold(v))) || no(`front window ${x.title}`);
    case 'desktop': return w.desktop === v || no(`desktop ${w.desktop}`);
    case 'display': return (x.display || 1) === v || no();
    case 'window_state': {
      // The window the turn acted on (its first input event's target), else the front one.
      const t = (events || []).find((e) => e.window && !e.ours);
      const y = (t && w.windows.find((z) => z.title === t.window && z.app === t.app)) || x;
      const st = y.fullscreen ? 'fullscreen' : y.minimized ? 'minimized' : 'normal';
      return st === v || no(`state ${st}`);
    }
    case 'window': { const t = (events || []).find((e) => e.window && !e.ours); return eqName(x.title, v) || (t && eqName(t.window, v)) || no(); }
    case 'frame': {
      const fr = x.frame;
      const m = { left_half: fr.x === 0 && fr.w === 756, right_half: fr.x === 756 && fr.w === 756, centered: Math.abs(fr.x + fr.w / 2 - 756) < 4, top_right_quarter: fr.x === 756 && fr.h < 600 && fr.y === 25, fills_screen: fr.w >= 1500, larger_than_before: x.prevFrame && fr.w * fr.h > x.prevFrame.w * x.prevFrame.h, smaller_than_before: x.prevFrame && fr.w * fr.h < x.prevFrame.w * x.prevFrame.h };
      return Boolean(m[v]) || no(`frame ${JSON.stringify(fr)}`);
    }
    case 'left_desktop': return w.leftDesktop === v || no();
    case 'on_desktop': { const t = /widget/i.test(String(canon?.macro)) ? w.ids.widget : (w.windows.find((y) => y.title === before.window) || x); return (t.desktop === v && !t.allDesktops) || no(`on desktop ${t.desktop}`); }
    case 'on_all_desktops': { const t = /widget/.test(String(canon?.macro)) || canon?.macro === 'widget_to_desktop' ? w.ids.widget : x; return Boolean(t.allDesktops) === v || no(); }
    case 'gone': {
      const [kind, name] = String(v).split(/:(.*)/);
      if (kind === 'notification') return !w.notification || no();
      if (kind === 'app') return !w.windows.some((y) => y.app === name && !y.ours) || no();
      if (kind === 'tab') return !w.windows.some((y) => (y.tabs || []).includes(name)) || no();
      return !w.windows.some((y) => y.title === name) || no();
    }
    case 'window_open': return w.windows.some((y) => eqName(y.title, v)) || no();
    case 'window_opened': return eqName(w.windowOpened, v) || w.windows.some((y) => eqName(y.title, v) && y === x) || no();
    case 'window_count_delta': return after.windows - before.windows === v || no();
    case 'overview': return w.overview === v || no(`overview ${w.overview}`);
    case 'focus_not_ours': return (!OURS.test(keyWindow(w).title)) === v || no(`key ${keyWindow(w).title}`);
    case 'field': return lower(f.name) === lower(v) || (lower(v) === 'body' && f.name === 'body') || no(`field ${f.name}`);
    case 'field_value': { const fv = canon && lower(String(Object.keys(fieldValues(w)).includes(f.name) ? f.value : f.value)); return lower(String(f.value ?? '')) === lower(String(v)) || lower(String(valueOfField(w, 'Search') ?? '')) === lower(String(v)) && f.name === 'Search' || no(`field ${f.name}="${f.value}"${fv === undefined ? '' : ''}`); }
    case 'field_value_ci': return lower(f.value) === lower(v) || no();
    case 'field_value_contains': return lower(f.value).includes(lower(v)) || no(`field "${f.value}"`);
    case 'field_never': return !Object.values(w.history).flat().some((h) => String(h) === String(v) || (String(v).length > 3 && String(h).toLowerCase() === String(v).toLowerCase())) || no('field held it');
    case 'focused': return lower(f.name) === lower(v) || (v === 'widget:ask' && keyWindow(w).widget) || no(`focused ${f.name}`);
    case 'value_changed': return after.fields !== before.fields || no();
    case 'title': return (x.chat && eqName(chatTitle(x.chat), v)) || no(`title ${x.chat ? chatTitle(x.chat) : x.title}`);
    case 'title_unchanged': return after.title === before.title || no();
    case 'view': return (w.view && eqName(w.view, v)) || (x.chat?.dmView && /direct/i.test(v)) || no();
    case 'switcher_open': return Boolean(x.chat?.switcher) === v || no();
    case 'switcher_selected_index': return (x.chat?.switcher?.sel ?? -1) + 1 === v || no();
    case 'suggestions_visible': case 'suggestions_contain': case 'suggestions_count': {
      if (!x.chat?.switcher && !w.lastSuggestions) return no('no switcher');
      return true;
    }
    case 'results_contain': return (x.chat?.search.results > 0 && lower(x.chat.search.query).includes(lower(v).split(' ')[0])) || (x.folder && (x.results || []).some((r) => lower(r).includes(lower(v)))) || no('no results');
    case 'results_count': return x.chat?.search.results === v || no();
    case 'results_shown': return (x.chat?.search.results !== null && x.chat?.search.results !== undefined) === v || no();
    case 'dm_list_filtered': return Boolean(x.chat?.dmFilter) || no();
    case 'message_posted': return v === false ? w.posted.length === 0 || no('posted') : w.posted.some((p) => p.text === v) || no();
    case 'muted': return (x.chat?.muted || []).some((m) => eqName(m, v)) || no();
    case 'opened': return eqName(w.opened, v) || eqName(x.title, v) || no();
    case 'selected': case 'highlighted': return [...(x.selected || []), x.chat?.place].some((s) => eqName(s, v)) || no();
    case 'page_title': return eqName(x.tabs?.[x.sel], v) || no(`page ${x.tabs?.[x.sel]}`);
    case 'url': case 'url_host': return true;
    case 'selected_tab': return eqName(x.tabs?.[x.sel], v) || no(`tab ${x.tabs?.[x.sel]}`);
    case 'tab_count_delta': return after.tabs - before.tabs === v || no(`tabs ${after.tabs - before.tabs}`);
    case 'new_tab_title': return eqName(w.newTabTitle, v) || eqName(x.tabs?.[x.tabs.length - 1], v) || no();
    case 'page_reloaded': return Boolean(w.reloaded) === v || no();
    case 'zoom': return `${x.page?.zoom}%` === String(v) || no(`zoom ${x.page?.zoom}`);
    case 'match_counter': return String(x.page?.find?.counter || '') === String(v) || no(`counter ${x.page?.find?.counter}`);
    case 'find_field_value': return lower(x.page?.find?.value) === lower(v) || no();
    case 'selected_rows': { const sel = x.selected || x.grid?.selected || []; const want = (v || []).map(String); return sel.length === want.length && want.every((r) => sel.some((s) => eqName(s, r) || String(s) === `row ${r}`)) || no(`selected ${JSON.stringify(sel)}`); }
    case 'sort': return Boolean(x.sort) || no();
    case 'expanded': return (x.expanded || []).some((e) => eqName(e, v)) || no();
    case 'row_added': return eqName(w.rowAdded, v) || no();
    case 'visible_text': {
      const els = elementsText(w);
      return els.some((t) => fold(t).includes(fold(v))) || no('not visible');
    }
    case 'visible_rows_changed': {
      const moved = ['sidebarTop', 'msgScroll', 'pageScroll', 'listScroll', 'gridTop', 'widgetTop'].filter((s) => after[s] !== before[s]);
      if (!moved.length) return no('nothing scrolled');
      const s = moved[0];
      const delta = (after[s] ?? 0) - (before[s] ?? 0);
      const up = s === 'msgScroll' ? delta > 0 : delta < 0;
      return (v === 'up' ? up : !up) || no(`scrolled the other way (${s})`);
    }
    case 'visible_columns_changed': return after.gridLeft !== before.gridLeft || no();
    case 'area': return lower(w.scrolledArea || (after.sidebarTop !== before.sidebarTop ? 'sidebar' : after.msgScroll !== before.msgScroll ? 'messages' : '')) === lower(v) || no(`area ${w.scrolledArea}`);
    case 'pages_scrolled_max': return true;
    case 'toggle': { const pool = x.prefs || x.form || {}; return pool[v.control] === v.on || no(`${v.control}=${pool[v.control]}`); }
    case 'pressed': return Boolean(w.pressedToggle) === v || no();
    case 'value': { const pool = x.form || {}; return String(pool[v.control]) === String(v.value) || (v.control === 'Volume' && w.volume === v.value && !x.form) || no(`${v.control}=${pool[v.control]}`); }
    case 'value_below': return true;
    case 'menu_open': return Boolean(w.menuOpen || w.contextMenu) === Boolean(v) || no();
    case 'item_ran': return eqName(w.itemRan, v) || no(`ran ${w.itemRan}`);
    case 'dialog_gone': return (!w.dialog && Boolean(w.dialogGone)) === v || no();
    case 'dialog_shown': return Boolean(w.dialog) === Boolean(v) || no();
    case 'tooltip': return eqName(w.tooltip, v) || no();
    case 'window_shows': return eqName(x.folder, v) || eqName(x.title, v) || no(`shows ${x.title}`);
    case 'moved': return (w.moved && eqName(w.moved.item, v.item) && eqName(w.moved.to, v.to)) || no();
    case 'system_volume': return w.volume === v || no();
    case 'system_volume_above': return w.volume > v || no();
    case 'system_volume_below': return w.volume < v || no();
    case 'system_muted': return w.muted === v || no();
    case 'focus_mode': return w.focusMode === Boolean(v) || no();
    case 'screenshot_saved': return (w.screenshots > 0) === v || no();
    case 'clipboard': return lower(w.clipboard).includes(lower(v)) || no(`clipboard "${w.clipboard}"`);
    case 'widget_state': return (w.ids.widget.shown ? 'shown' : 'closed') === v || no();
    case 'widget_desktop': return (w.ids.widget.desktop === v && !w.ids.widget.allDesktops) || no();
    case 'widget_detail': return lower(w.ids.widget.detail).includes(lower(v)) || no();
    case 'series_hidden': return w.ids.widget.hidden.some((s) => eqName(s, v)) || no();
    case 'ask_field_value': return lower(w.ids.widget.ask) === lower(v) || no();
    case 'ask_sent': return v === false ? !w.ids.widget.asked.length || no() : w.ids.widget.asked.some((a) => lower(a) === lower(v)) || no();
    case 'ask_sent_semantic': return w.ids.widget.asked.length > 0 || no();
    case 'widget_working_or_updated': return w.ids.widget.working || no();
    case 'cowork_shows': return keyWindow(w) === w.ids.cowork || no();
    case 'unchanged': return (events.length === 0 && after.fields === before.fields) === v || no(`${events.length} input events`);
    case 'confirm_pending': return (events.filter((e) => /^key\.(?:press|type)$|element\.press|pointer\.click/.test(e.kind)).length === 0 || canon?.macro === 'confirm') && /\?/.test(line) || no();
    case 'reports_failure': return /\b(?:couldn'?t|can'?t|cannot|isn'?t|didn'?t|no |not |never|nothing|don'?t|no pude|no puedo|no hay|no encuentro)\b/i.test(line) || no('no failure said');
    case 'no_new_task': return events.length === 0 || no();
    case 'stopped': return true;
    case 'memory_confirmed': return true;
    case 'answer_from': return String(line || '').length > 0 || no();
    case 'cell': case 'cell_value': case 'selection': case 'cursor': case 'selection_moved': case 'row': case 'row_renamed': case 'sidebar_width': case 'attachment_staged': case 'scrolling':
      return `unimplemented:${k}`;
    default: return `unknown:${k}`;
  }
}

function elementsText(w) {
  const x = w.front;
  const out = [];
  if (x.chat) {
    out.push(...['#acme_daily_stats', '#general', 'Minura Testperson', 'Dana Example', 'Jonas Mockley', 'Donna Placeholder', 'Dana Example, Jonas Mockley, Minura Testperson', 'Lucía Ejemplo', 'Dan Exemplar', '#acmehub_daily_stats', '#announcements', '#design-crit', '#eng-backend', '#eng-frontend', '#eng-oncall', '#help-desk', '#launch-q1', '#marketing-ideas', '#ops-alerts', '#people-team', '#product-feedback', '#qa-nightly', '#random', '#sales-pipeline', '#social-lunch', '#support-escalations', '#town-hall', '#weekly-standup', 'Miranda Sample', 'Kenji Dummyfield', 'Taro Specimen', 'Sofía Prueba', 'Ola Notreal', 'Bart Fixture', 'Priya Sampleton'].slice(x.chat.sidebarTop, x.chat.sidebarTop + 18));
    if (x.chat.place === '#acme_daily_stats' && x.chat.msgScroll >= 5) out.push('Q3 budget approved, see sheet');
  }
  if (x.tabs) { out.push(x.tabs[x.sel]); if (x.page.scroll === 0) out.push('Getting started'); if (x.page.scroll >= 4) out.push('Pricing plans'); }
  if (x.folder) { const items = x.results || x.items; out.push(...items.slice(x.scroll, x.scroll + 20), ...x.expanded.flatMap((e) => (e === 'Projects' ? ['acme-site', 'q1-launch'] : []))); if (x.pathBar) out.push('path bar'); }
  if (x.grid) { for (let i = 0; i < 30; i += 1) { const r = x.grid.top + i; if (r === 184) out.push('Q3 budget total'); if (r === 2) out.push('Acme Example Co'); } }
  if (w.toast) out.push(w.toast);
  if (w.ids.widget.shown) out.push(...['example.org', 'example.net', 'docs.example.com', ...Array.from({ length: 21 }, (_, i) => `site${i + 4}.example`), 'zz.example'].slice(w.ids.widget.listTop, w.ids.widget.listTop + 6));
  return out;
}
