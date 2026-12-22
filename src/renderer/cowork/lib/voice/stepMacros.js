/*
 * Step-by-step mode (ENG-5770, the owner's catalog "Voice computer control: step-by-step instruction catalog"):
 * one spoken instruction is one named macro with its params (tests/voice-computer/recorded/step_macros.json,
 * step-macros.1, agreed with cowork-server's picker). The server picks; this file runs it:
 *   1. bring the place up (switch to the app, unminimize; our own windows are never the target),
 *   2. run the macro's fixed steps (catalog actions, always on the visible lane: in front of the person, as if
 *      they used the mouse and keyboard themselves; only work handed to Anton runs in the background),
 *   3. check the effect by reading the screen again,
 *   4. say only what the check saw ("Typed MINURA; 3 results." / "The search box is open but empty.").
 * Call memory (last place, object, value, candidates, macro, offer, question, confirmed names) resolves "it",
 * "type it", "the other one", "again", "a bit more", corrections and spellings.
 */
import { CHAT_APPS, ratio } from './placeNames';

// Our own windows: never a target, never left in front while acting on another app.
export const OWN_APPS = ['Electron', 'MindsHub Cowork', 'Cowork', 'Anton'];
export const isOwnApp = (app) => OWN_APPS.some((a) => a.toLowerCase() === String(app || '').trim().toLowerCase());
const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
const lower = (s) => String(s || '').trim().toLowerCase();

/* ---------------------------------------------------------------- spelling and names */

const LETTER_WORDS = {
  ay: 'a', bee: 'b', be: 'b', see: 'c', cee: 'c', dee: 'd', ee: 'e', ef: 'f', eff: 'f', gee: 'g', aitch: 'h', eye: 'i', jay: 'j',
  kay: 'k', el: 'l', ell: 'l', em: 'm', en: 'n', oh: 'o', pee: 'p', cue: 'q', queue: 'q', ar: 'r', are: 'r', es: 's', ess: 's',
  tee: 't', you: 'u', vee: 'v', 'double-u': 'w', doubleu: 'w', ex: 'x', why: 'y', wye: 'y', zee: 'z', zed: 'z',
};
/**
 * Letters said one by one ("M I N U R A", "em eye en you ar ay", "M-I-N-U-R-A") joined into one word, upper case;
 * null when the words aren't a spelling (fewer than 3 letters in a row).
 */
export function joinSpelled(text) {
  const words = String(text || '').replace(/[.,]/g, ' ').split(/[\s-]+/).filter(Boolean);
  let best = [];
  let run = [];
  for (const w of words) {
    const l = w.length === 1 && /[a-z0-9]/i.test(w) ? w : LETTER_WORDS[w.toLowerCase()] || null;
    if (l) run.push(l);
    else { if (run.length > best.length) best = run; run = []; }
  }
  if (run.length > best.length) best = run;
  return best.length >= 3 ? best.join('').toUpperCase() : null;
}

/** A name's sound: consonant skeleton with common spellings folded ("Menorah", "Minura" -> "MNR"). */
export function soundKey(name) {
  let s = lower(name).replace(/[^a-z]/g, '');
  if (!s) return '';
  s = s.replace(/ph/g, 'f').replace(/ck/g, 'k').replace(/q/g, 'k').replace(/x/g, 'ks').replace(/c(?=[eiy])/g, 's').replace(/c/g, 'k')
    .replace(/z/g, 's').replace(/v/g, 'f').replace(/dg/g, 'j').replace(/gh/g, '').replace(/kn/g, 'n').replace(/wr/g, 'r');
  const first = s[0];
  const rest = s.slice(1).replace(/[aeiouyhw]/g, '');
  return (/[aeiouy]/.test(first) ? 'A' : first.toUpperCase()) + rest.toUpperCase().replace(/(.)\1+/g, '$1');
}

/** How well a heard name fits a shown one, 0..1: spelling, or sound when the transcript misheard it. */
export function nameFit(heard, shown) {
  const h = lower(heard).replace(/^[@#]/, '');
  const s = lower(shown).replace(/^[@#]/, '');
  if (!h || !s) return 0;
  if (h === s) return 1;
  const words = s.split(/[\s_.-]+/).filter(Boolean);
  if (words.some((w) => w === h)) return 0.95;
  if (s.startsWith(h) && h.length >= 3) return 0.9;
  const spell = Math.max(ratio(h, s), ...words.map((w) => ratio(h, w)));
  const hk = soundKey(h);
  const sound = Math.max(...[s, ...words].map((w) => { const k = soundKey(w); return hk && k ? ratio(hk, k) : 0; }));
  return Math.max(spell, 0.92 * sound);
}

export const NAME_FIT = 0.72;
/**
 * The shown name a heard one means (screen context first): {name, fit, others} or null. A confirmed name in the
 * call wins over the screen; two equally close names come back as `others` so the line can name both.
 */
export function matchName(heard, shown, confirmed = []) {
  const pool = [...new Set([...(confirmed || []), ...(shown || [])].filter(Boolean))];
  const scored = pool.map((n, i) => ({ name: n, fit: nameFit(heard, n) + ((confirmed || []).includes(n) ? 0.05 : 0), i }))
    .filter((x) => x.fit >= NAME_FIT).sort((a, b) => b.fit - a.fit || a.i - b.i);
  if (!scored.length) return null;
  return { name: scored[0].name, fit: Math.min(1, scored[0].fit), others: scored.slice(1).filter((x) => scored[0].fit - x.fit < 0.05).map((x) => x.name) };
}

/* ---------------------------------------------------------------- call memory */

/** One call's memory for step-by-step mode; the request block step-macros.1 sends the picker. */
export function createStepMemory() {
  const m = { last_place: null, last_object: null, last_value: '', candidates: [], last_macro: null, offer: null, question: null, confirmed_names: [], typed: null, stopped: null };
  return {
    get: () => m,
    request(say, screen = {}) {
      return {
        say,
        context: {
          front_app: screen.app || '',
          ...(m.last_place ? { place: m.last_place } : {}),
          screen_names: (screen.elements || []).map((e) => e.name).filter(Boolean).slice(0, 60),
          memory: {
            last_place: m.last_place, last_object: m.last_object, last_value: m.last_value, candidates: m.candidates,
            last_macro: m.last_macro, offer: m.offer, question: m.question, confirmed_names: m.confirmed_names,
          },
        },
      };
    },
    place(p) { if (p?.app && !isOwnApp(p.app)) m.last_place = { ...p }; },
    value(v) { if (v) m.last_value = String(v); },
    confirm(name) { if (name && !m.confirmed_names.includes(name)) m.confirmed_names = [...m.confirmed_names, name].slice(-20); },
    set(patch) { Object.assign(m, patch); },
  };
}

/* ---------------------------------------------------------------- the macro table */

const M = (os) => (os === 'win' ? 'ctrl' : 'cmd');
const key = (combo, n = 1) => Array.from({ length: Math.max(1, Math.min(20, n)) }, () => ({ kind: 'key.press', args: { combo } }));
const press = (label, role) => ({ kind: 'element.press', target: { label, ...(role ? { role } : {}) } });
const typeText = (text) => ({ kind: 'key.type', args: { text } });
const SCROLL_AMOUNT = { bit: 3, third: 5, page: 12, more: 6, less: 2 };
const selectAll = (os) => ({ kind: 'key.press', args: { combo: `${M(os)}+a` } });

// The app's search, per app (E19): a chat app's search box, a browser's address bar, else find in the window.
const SEARCH_KEY = { slack: 'cmd+g', 'microsoft teams': 'cmd+e', discord: 'cmd+k', finder: 'cmd+f', 'google chrome': 'cmd+l', safari: 'cmd+l', firefox: 'cmd+l', 'microsoft edge': 'cmd+l', arc: 'cmd+l' };
const searchKey = (app, os) => { const k = SEARCH_KEY[lower(app)] || 'cmd+f'; return os === 'win' ? k.replace('cmd', 'ctrl') : k; };
const BROWSERS = ['google chrome', 'safari', 'firefox', 'microsoft edge', 'arc', 'chromium', 'brave browser'];
export const isBrowser = (app) => BROWSERS.includes(lower(app));
// A chat app's quick switcher (E20): cmd+K in Slack and Discord, cmd+E in Teams.
const switcherKey = (app, os) => (/teams/i.test(app || '') ? `${M(os)}+e` : `${M(os)}+k`);

/**
 * Each macro: `place` (it acts in an app, so the place is brought up first), `steps(params, ctx)` (the fixed catalog
 * actions; ctx = {os, app, screen, memory}), `check(params, ctx)` (what to look for after), `line(params, seen, ctx)`.
 * Steps never carry a lane: run_actions runs them on the visible lane.
 */
export const STEP_MACROS = {
  app_open: { cat: 'E1', place: false, steps: (p) => [{ kind: 'app.open', args: { name: p.app } }], check: (p) => ({ front: p.app }) },
  window_pick: {
    cat: 'E2', place: true,
    steps: (p, c) => (p.title ? [{ kind: 'window.focus', target: { app: p.app || c.app, window_title: p.title } }]
      : p.which === 'minimized' ? [{ kind: 'window.restore', target: { app: p.app || c.app } }]
        : /^display:(\d)/.test(p.which || '') ? [{ kind: 'window.focus', target: { app: p.app || c.app } }]
          : [{ kind: 'window.cycle', target: { app: p.app || c.app } }]),
    check: (p, c) => ({ front: p.app || c.app, title: p.title || null }),
  },
  go_back: { cat: 'E3', place: false, steps: (p, c) => key(c.os === 'win' ? 'alt+tab' : 'cmd+tab'), check: () => ({ frontChanged: true }) },
  desktop_switch: {
    cat: 'E4', place: false,
    steps: (p, c) => (p.n ? [{ kind: 'desktop.switch', args: { n: p.n } }] : key(c.os === 'win' ? `win+ctrl+${p.dir || 'right'}` : `ctrl+${p.dir || 'right'}`)),
    check: (p) => ({ desktop: p.n || p.dir }),
  },
  overview: {
    cat: 'E4', place: false,
    steps: (p, c) => key(c.os === 'win' ? (p.kind === 'show_desktop' ? 'win+d' : 'win+tab') : ({ all_windows: 'ctrl+up', app_windows: 'ctrl+down', show_desktop: 'f11' }[p.kind] || 'ctrl+up')),
    check: (p) => ({ overview: p.kind }),
  },
  window_state: {
    cat: 'E5', place: true,
    steps: (p) => [{ kind: { minimize: 'window.minimize', maximize: 'window.maximize', fullscreen: 'window.fullscreen', exit_fullscreen: 'window.fullscreen', restore: 'window.restore' }[p.state] || 'window.restore', args: {} }],
    check: (p) => ({ state: p.state }),
  },
  window_place: {
    cat: 'E6', place: true,
    steps: (p) => {
      if (p.where === 'left' || p.where === 'right') return [{ kind: 'window.tile', args: { side: p.where } }];
      if (p.where === 'other_display') return [{ kind: 'window.to_display', args: { display: 2 } }];
      if (p.where === 'fill') return [{ kind: 'window.maximize', args: {} }];
      return [{ kind: 'window.place', args: { where: p.where } }];
    },
    check: (p) => ({ frame: p.where }),
  },
  window_to_desktop: {
    cat: 'E7', place: true,
    steps: (p) => (p.all ? [{ kind: 'window.all_desktops', args: {} }] : [{ kind: 'desktop.move_window', args: { n: p.n } }]),
    check: (p) => ({ leftDesktop: p.n || 'all' }),
  },
  close: {
    cat: 'E8', place: true, confirm: (p, c) => (p.what === 'app' || c.screen?.unsaved ? 'unsaved' : null),
    steps: (p, c) => (p.what === 'tab' ? key(`${M(c.os)}+w`) : p.what === 'app' ? [{ kind: 'app.quit', args: { name: p.app || c.app } }] : [{ kind: 'window.close', args: {} }]),
    check: (p, c) => ({ gone: p.what, app: p.app || c.app }),
  },
  scroll: {
    cat: 'E9', place: true,
    steps: (p, c) => {
      if (p.amount === 'top' || p.amount === 'bottom') return key(c.os === 'win' ? `ctrl+${p.amount === 'top' ? 'home' : 'end'}` : `cmd+${p.amount === 'top' ? 'up' : 'down'}`).map((a) => (p.area ? { ...a, target: { label: p.area } } : a));
      return [{ kind: 'pointer.scroll', args: { direction: p.dir || 'down', amount: SCROLL_AMOUNT[p.amount] || SCROLL_AMOUNT.page, ...(p.area ? { to: { label: p.area } } : {}) } }];
    },
    check: (p) => ({ scrolled: p.dir || 'down', area: p.area || null }),
  },
  scroll_find: { cat: 'E10', place: true, loop: true, steps: (p) => [{ kind: 'pointer.scroll', args: { direction: p.dir || 'down', amount: SCROLL_AMOUNT.page } }], check: (p) => ({ visible: p.text }) },
  click: {
    cat: 'E11-E14', place: true,
    steps: (p, c) => {
      const target = p.there ? { point: c.screen?.pointer || { x: 0, y: 0 } } : p.element_id ? { element_id: p.element_id, ...(c.screen?.table_id ? { table_id: c.screen.table_id } : {}) } : { label: p.label };
      if (p.hover) return [{ kind: 'pointer.hover', target }];
      if (p.new_tab) return [{ kind: 'pointer.click', target, args: { button: 'middle' } }];
      if (p.button === 'right') return [{ kind: 'pointer.click', target, args: { button: 'right' } }];
      if (p.button === 'middle') return [{ kind: 'pointer.click', target, args: { button: 'middle' } }];
      if ((p.count || 1) > 1) return [{ kind: 'pointer.click', target, args: { count: p.count } }];
      return [{ kind: 'element.press', target }];
    },
    check: (p) => ({ pressed: p.label || (p.nth ? `#${p.nth}` : 'there'), menu: p.button === 'right' }),
  },
  type_text: {
    cat: 'E15', place: true,
    steps: (p, c) => [
      ...(p.field ? [{ kind: 'element.focus', target: { label: p.field } }] : []),
      // "Type it" again replaces what we typed before in that field, never appends to it.
      ...(p.replaces ? [selectAll(c.os)] : []),
      typeText(p.text),
    ],
    check: (p) => ({ fieldHas: p.text, field: p.field || null }),
  },
  replace_text: {
    cat: 'E16', place: true,
    steps: (p, c) => [...(p.field ? [{ kind: 'element.focus', target: { label: p.field } }] : []), selectAll(c.os), ...(p.text ? [typeText(p.text)] : key('delete'))],
    check: (p) => ({ fieldIs: p.text || '', field: p.field || null }),
  },
  edit_text: {
    cat: 'E17', place: true,
    steps: (p, c) => {
      const win = c.os === 'win';
      const combos = {
        delete_word: win ? 'ctrl+backspace' : 'alt+backspace', delete_char: 'backspace', undo: `${M(c.os)}+z`, redo: win ? 'ctrl+y' : 'cmd+shift+z',
        select_all: `${M(c.os)}+a`, new_line: CHAT_APPS.some((a) => same(a, c.app)) ? 'shift+return' : 'return', select_word: win ? 'ctrl+shift+left' : 'alt+shift+left',
        cut: `${M(c.os)}+x`, copy: `${M(c.os)}+c`, paste: `${M(c.os)}+v`,
      };
      if (p.op === 'capitalize') return [{ kind: 'key.press', args: { combo: combos.select_word } }, { kind: 'text.capitalize', args: {} }];
      return key(combos[p.op] || 'backspace', p.count || 1);
    },
    check: (p) => ({ edited: p.op }),
  },
  submit: {
    cat: 'E18', place: true, confirm: (p, c) => (CHAT_APPS.some((a) => same(a, c.app)) && c.screen?.focused?.role === 'textarea' ? 'send' : null),
    steps: () => key('return'),
    check: () => ({ submitted: true }),
  },
  search: {
    cat: 'E19', place: true,
    steps: (p, c) => [...key(searchKey(c.app, c.os)), selectAll(c.os), typeText(p.text), ...key('return')],
    check: (p) => ({ results: p.text }),
  },
  open_place: {
    cat: 'E20', place: true, resolve: true,
    steps: (p, c) => [...key(switcherKey(c.app, c.os)), selectAll(c.os), typeText(p.typed ?? p.name)],
    check: (p) => ({ title: p.name }),
  },
  press_keys: { cat: 'E21', place: true, steps: (p, c) => key(c.os === 'win' ? String(p.combo).replace(/\bcmd\b/g, 'ctrl') : p.combo, p.repeat || 1), check: (p) => ({ pressed: p.combo }) },
  pick_option: {
    cat: 'E22', place: true,
    steps: (p) => [{ kind: 'element.select', target: { label: p.menu || '' }, args: { option: p.option || String(p.nth || 1) } }],
    check: (p) => ({ shows: p.option }),
  },
  toggle: {
    cat: 'E23', place: true,
    steps: (p) => [{ kind: 'element.toggle', target: { label: p.label }, args: typeof p.on === 'boolean' ? { on: p.on } : {} }],
    check: (p) => ({ toggled: p.label, on: p.on }),
  },
  set_value: {
    cat: 'E24', place: true,
    steps: (p) => {
      if (/^(?:volume|sound)$/i.test(p.label || '') && typeof p.value === 'number') return [{ kind: 'system.volume', args: { level: Math.round(p.value) } }];
      if (p.step) return [{ kind: 'element.step', target: { label: p.label || '' }, args: { step: p.step } }];
      return [{ kind: 'element.set', target: { label: p.label || '' }, args: { text: String(p.value ?? '') } }];
    },
    check: (p) => ({ value: p.value ?? p.step, label: p.label }),
  },
  menu: {
    cat: 'E25', place: true,
    steps: (p, c) => (p.settings ? key(`${M(c.os)}+,`) : p.path?.length === 1 ? [{ kind: 'menu.open', args: { name: p.path[0] } }] : [{ kind: 'menu.click', args: { path: p.path } }]),
    check: (p) => ({ menu: p.settings ? ['Settings'] : p.path }),
  },
  tab: {
    cat: 'E26', place: true,
    steps: (p, c) => ({
      new: key(`${M(c.os)}+t`), close: key(`${M(c.os)}+w`), next: key('ctrl+tab'), prev: key('ctrl+shift+tab'), reopen: key(`${M(c.os)}+shift+t`),
      index: [{ kind: 'tab.switch', args: { index: p.index || 1 } }], title: [{ kind: 'tab.switch', args: { title: p.title || '' } }],
    }[p.op] || []),
    check: (p) => ({ tab: p.op, index: p.index, title: p.title }),
  },
  browse: {
    cat: 'E27', place: true,
    steps: (p, c) => ({
      url: [...key(`${M(c.os)}+l`), typeText(p.url || ''), ...key('return')], back: key(c.os === 'win' ? 'alt+left' : 'cmd+['), forward: key(c.os === 'win' ? 'alt+right' : 'cmd+]'),
      refresh: key(`${M(c.os)}+r`), open_link: [press(p.label || p.url || '', 'link')],
    }[p.op] || []),
    check: (p) => ({ page: p.op, url: p.url }),
  },
  find_on_page: {
    cat: 'E28', place: true,
    steps: (p, c) => (p.next ? key(`${M(c.os)}+g`) : [...key(`${M(c.os)}+f`), selectAll(c.os), typeText(p.text || ''), ...key('return')]),
    check: (p) => ({ found: p.text || 'next' }),
  },
  list_rows: {
    cat: 'E29', place: true,
    steps: (p, c) => ({
      select: [press(p.label || '', 'row')],
      select_many: (p.labels || []).map((l, i) => (i ? { kind: 'pointer.click', target: { label: l }, args: { modifiers: [M(c.os)] } } : press(l, 'row'))),
      sort: [press(p.column || '', 'columnheader')], expand: [{ kind: 'element.expand', target: { label: p.label || '' } }], collapse: [{ kind: 'element.collapse', target: { label: p.label || '' } }],
    }[p.op] || []),
    check: (p) => ({ rows: p.op, label: p.label, labels: p.labels, column: p.column }),
  },
  drag: { cat: 'E30', place: true, steps: (p) => [{ kind: 'pointer.drag', target: { label: p.what }, args: { to: { label: p.to } } }], check: (p) => ({ moved: p.what, to: p.to }) },
  dialog: {
    cat: 'E31', place: true,
    steps: (p) => [press({ ok: 'OK', cancel: 'Cancel', dont_save: "Don't Save", allow: 'Allow', replace: 'Replace', save: 'Save' }[p.button] || 'OK', 'button')],
    check: () => ({ dialogGone: true }),
  },
  files: {
    cat: 'E32', place: true,
    steps: (p, c) => ({
      open_folder: [press(p.name || '', 'row')], open_file: [{ kind: 'pointer.click', target: { label: p.name || '' }, args: { count: 2 } }],
      new_folder: key(c.os === 'win' ? 'ctrl+shift+n' : 'cmd+shift+n'),
    }[p.op] || []),
    check: (p) => ({ files: p.op, name: p.name }),
  },
  clipboard: {
    cat: 'E33', place: true,
    steps: (p, c) => ({ copy: [{ kind: 'clip.copy', args: {} }], cut: key(`${M(c.os)}+x`), paste: [{ kind: 'clip.paste', args: {} }], copy_link: [...key(`${M(c.os)}+l`), { kind: 'clip.copy', args: {} }] }[p.op] || []),
    check: (p) => ({ clip: p.op }),
  },
  system: {
    cat: 'E34', place: false,
    steps: (p) => ({
      volume_up: [{ kind: 'system.volume', args: { step: 'up' } }], volume_down: [{ kind: 'system.volume', args: { step: 'down' } }], volume_set: [{ kind: 'system.volume', args: { level: p.level ?? 50 } }],
      mute: [{ kind: 'system.volume', args: { mute: true } }], unmute: [{ kind: 'system.volume', args: { mute: false } }],
      dnd_on: [{ kind: 'system.focus', args: { on: true } }], dnd_off: [{ kind: 'system.focus', args: { on: false } }],
      screenshot: [{ kind: 'system.screenshot', args: {} }], dismiss_notification: [{ kind: 'system.notifications', args: { dismiss: true } }],
    }[p.op] || []),
    check: (p) => ({ system: p.op }),
  },
  look: { cat: 'E35', place: false, steps: () => [{ kind: 'read.window', args: {} }], check: () => ({ read: true }) },
};

export const WIDGET_MACROS = ['widget_show', 'widget_close', 'widget_move', 'widget_scroll', 'widget_click', 'widget_change'];
export const META_MACROS = ['repeat', 'undo', 'correct', 'recheck', 'stop', 'go_on', 'yes', 'no', 'scope', 'ask', 'anton'];

/* ---------------------------------------------------------------- picks: referents, corrections, spellings */

const VALUE_KEYS = { type_text: 'text', replace_text: 'text', search: 'text', open_place: 'name', find_on_page: 'text', scroll_find: 'text' };
const IT = /^(?:it|that|this|the name|the same|them)$/i;

/** The value a macro carries ("type X", "search X", "open X"), or ''. */
export const valueOf = (macro, params) => (VALUE_KEYS[macro] ? String(params?.[VALUE_KEYS[macro]] ?? '') : '');

/**
 * The pick, with the call's referents filled in: "type it" is the last value (a spelling replaces it), a
 * correction reruns the last macro with the new value, "again" repeats it (bigger or smaller), "okay" after an
 * offer runs the offer. {macro, params, place} or {say} for a meta step that only talks.
 */
export function resolvePick(pick, memory) {
  const m = memory.get();
  const spelled = pick.spelled || null;
  let macro = pick.macro;
  let params = { ...(pick.params || {}) };
  if (pick.rerun?.macro && ['correct', 'yes', 'repeat'].includes(macro)) { macro = pick.rerun.macro; params = { ...(pick.rerun.params || {}) }; }
  else if (macro === 'yes') {
    if (!m.offer) return { say: "There's nothing waiting for a yes." };
    ({ macro } = m.offer); params = { ...m.offer.params };
  } else if (macro === 'correct' || macro === 'repeat' || macro === 'recheck') {
    if (!m.last_macro) return { say: macro === 'correct' ? 'What should I change?' : "There's nothing to do again yet." };
    const was = m.last_macro;
    params = { ...was.params };
    if (macro === 'correct' && pick.params?.wrong_target) {
      const next = (m.candidates || []).find((c) => !same(c, valueOf(was.macro, was.params) || was.params.label));
      if (!next) return { say: 'Which one did you mean?', ask: true };
      if (VALUE_KEYS[was.macro]) params[VALUE_KEYS[was.macro]] = next; else params.label = next;
    } else if (macro === 'correct') {
      const v = spelled || pick.params?.value || '';
      if (!v) return { say: 'What should it be instead?', ask: true };
      if (VALUE_KEYS[was.macro]) params[VALUE_KEYS[was.macro]] = v; else if ('label' in params) params.label = v; else params.text = v;
      params.replaces = true;
    } else if (macro === 'repeat' && pick.params?.scale && pick.params.scale !== 'same' && was.macro === 'scroll') {
      params.amount = pick.params.scale === 'more' ? 'page' : 'less';
    }
    ({ macro } = was);
  }
  // A spelled value wins over the heard one.
  if (spelled && VALUE_KEYS[macro]) params[VALUE_KEYS[macro]] = spelled;
  // "type it", "search it": the last value named or spelled.
  const vk = VALUE_KEYS[macro];
  if (vk && IT.test(String(params[vk] ?? '').trim())) {
    if (!m.last_value) return { say: 'What should I type?', ask: true };
    params[vk] = m.last_value;
  }
  // Typing again into the field we typed into: replace, never append.
  if (macro === 'type_text' && m.typed && (!params.field || same(params.field, m.typed.field)) && m.last_macro?.macro === 'type_text') params.replaces = true;
  return { macro, params, place: pick.place || null };
}

/* ---------------------------------------------------------------- running a step */

/** The screen a step sees, from main's plan_given read ({given: {stage, windows}}). */
export function screenFromGiven(read) {
  const stage = read?.given?.stage || {};
  return {
    app: stage.app || '', window: stage.window || '', table_id: stage.table_id || null,
    elements: (stage.elements || []).map((e) => ({ n: e.n, role: e.role || '', name: e.label || '', ...(e.value !== undefined ? { value: e.value } : {}) })),
    windows: read?.given?.windows || [],
  };
}

const ok = (r) => r && Array.isArray(r.results) && r.results.length > 0 && r.results.every((x) => x.status === 'done');
const firstError = (r) => (r?.results || []).find((x) => x.status !== 'done')?.error || r?.error || '';
const quote = (s) => String(s || '').slice(0, 60);

/**
 * Runs one picked step. deps: {see() -> screen {app, window, elements:[{n, role, name, value?, focused?, checked?}],
 * focused?, table_id?}, act(actions) -> {results:[{id, status, error?, read?}]} (main's run_actions: always the visible
 * lane), widget(op, args) -> {handled, ok, line} (main's widget_op), os, memory, confirmed?(kind) -> bool}.
 * Returns {ok, line, macro, params, checked} — line is only what the check saw.
 */
export async function runStep(pick, deps) {
  const { memory } = deps;
  const os = deps.os || 'mac';
  const m = memory.get();
  // Meta steps that only talk or stop.
  if (pick.macro === 'stop') { await Promise.resolve(deps.stop?.()).catch(() => null); memory.set({ stopped: m.last_macro }); return { ok: true, line: 'Stopped.', macro: 'stop' }; }
  if (pick.macro === 'go_on') {
    if (!m.stopped) return { ok: false, line: "There's nothing to go on with.", macro: 'go_on' };
    return runStep({ macro: m.stopped.macro, params: m.stopped.params }, deps);
  }
  if (pick.macro === 'no') { memory.set({ question: { kind: 'name' } }); return { ok: true, line: 'Then what is it called? You can spell it for me.', macro: 'no', asks: true }; }
  if (pick.macro === 'ask') { const q = pick.params?.question || 'Which one do you mean?'; memory.set({ question: { kind: 'either_or', options: pick.params?.options } }); return { ok: true, line: q, macro: 'ask', asks: true }; }
  if (pick.macro === 'anton') return { ok: true, handoff: pick.params?.request || '', line: '', macro: 'anton' };
  if (pick.macro === 'scope') { memory.place(pick.place); return { ok: true, line: pick.place?.app ? `In ${pick.place.app}.` : 'Okay.', macro: 'scope' }; }
  if (pick.macro === 'undo') {
    const was = m.last_macro;
    if (!was) return { ok: false, line: "There's nothing to undo.", macro: 'undo' };
    const inverse = was.macro === 'app_open' || was.macro === 'window_pick' || was.macro === 'open_place' ? { macro: 'go_back', params: {} }
      : was.macro === 'scroll' ? { macro: 'scroll', params: { ...was.params, dir: { up: 'down', down: 'up', left: 'right', right: 'left' }[was.params.dir || 'down'] } }
        : { macro: 'edit_text', params: { op: 'undo' } };
    return runStep({ macro: inverse.macro, params: inverse.params, place: was.place }, deps);
  }
  // Widgets: main's widget commands (W1-W3), never the planner.
  if (WIDGET_MACROS.includes(pick.macro)) {
    const p = pick.params || {};
    const r = await deps.widget('widget_op', { tool: pick.macro, ...p }).catch(() => null);
    if (r?.handled && r.ok) memory.set({ last_macro: { macro: pick.macro, params: p, place: null }, last_object: { kind: 'widget', name: p.title || '' } });
    return { ok: Boolean(r?.handled && r.ok), line: r?.line || r?.error || "The widget didn't answer.", macro: pick.macro, params: p };
  }
  const resolved = resolvePick(pick, memory);
  if (resolved.say) return { ok: false, line: resolved.say, macro: pick.macro, asks: Boolean(resolved.ask) };
  const { macro } = resolved;
  let { params } = resolved;
  const def = STEP_MACROS[macro];
  if (!def) return { ok: false, line: "That isn't a step I know.", macro };

  // 1. The place: named now, else the one discussed last, else the front window. Never ours.
  let screen = await deps.see();
  const named = resolved.place?.app || (macro === 'app_open' ? params.app : '') || '';
  let app = named || m.last_place?.app || (isOwnApp(screen.app) ? '' : screen.app) || '';
  if (def.place && app && (!same(screen.app, app) || isOwnApp(screen.app))) {
    const up = await deps.act([{ id: 'p1', kind: 'app.front', args: { name: app } }]).catch(() => null);
    screen = await deps.see();
    if (!ok(up) || !same(screen.app, app)) return { ok: false, line: `I couldn't bring ${app} up${screen.app ? `; ${isOwnApp(screen.app) ? 'our own window' : screen.app} is in front` : ''}.`, macro, params };
  }
  if (def.place && !app) app = screen.app;
  if (def.place && isOwnApp(app)) return { ok: false, line: 'Which app should I do that in?', macro, params, asks: true };
  const ctx = { os, app, screen, memory: m };

  // Names: screen context first; a spelled or confirmed name wins; a loose match is said, never typed as heard.
  if (def.resolve || (macro === 'click' && params.label)) {
    const heard = macro === 'open_place' ? params.name : params.label;
    const shown = (screen.elements || []).map((e) => e.name).filter(Boolean);
    const hit = matchName(heard, shown, m.confirmed_names);
    if (hit) {
      if (hit.others.length && hit.fit < 1) {
        memory.set({ candidates: [hit.name, ...hit.others], question: { kind: 'either_or', options: [hit.name, hit.others[0]] } });
        return { ok: false, asks: true, line: `Do you mean ${hit.name} or ${hit.others[0]}?`, macro, params };
      }
      memory.set({ candidates: [hit.name, ...hit.others] });
      if (macro === 'open_place') params = { ...params, name: hit.name, typed: hit.name };
      else params = { ...params, label: hit.name };
    } else if (macro === 'open_place') {
      // Not on screen: let the app's autocomplete help, from the first letter.
      params = { ...params, typed: String(params.name || '').slice(0, 1), autocomplete: true };
    }
  }
  // "the second link", "the last message": order the matching elements, pick.
  if (macro === 'click' && params.nth && !params.label) {
    const rows = (screen.elements || []).filter((e) => !params.of || lower(e.role).includes(lower(params.of)) || (params.of === 'result' && /row|link|cell/.test(lower(e.role))) || (params.of === 'message' && /row|text|group/.test(lower(e.role))));
    const at = params.nth < 0 ? rows[rows.length + params.nth] : rows[params.nth - 1];
    if (!at) return { ok: false, line: `I see ${rows.length} ${params.of || 'item'}${rows.length === 1 ? '' : 's'}; there isn't a ${params.nth < 0 ? 'last' : `number ${params.nth}`}.`, macro, params };
    params = { ...params, label: at.name, element_id: at.n };
    memory.set({ candidates: rows.map((r) => r.name) });
  }
  // Toggle: read the state; press only if needed.
  if (macro === 'toggle' && typeof params.on === 'boolean') {
    const el = (screen.elements || []).find((e) => nameFit(params.label, e.name) >= NAME_FIT);
    if (el && typeof el.checked === 'boolean' && el.checked === params.on) {
      return finish({ ok: true, line: `${el.name} is already ${params.on ? 'on' : 'off'}.` });
    }
  }
  // Destructive or a send: ask first.
  const confirm = def.confirm?.(params, ctx);
  if (confirm && !(await deps.confirmed?.(confirm, { macro, params, app }))) {
    memory.set({ offer: { macro, params: { ...params }, place: { app } } });
    return { ok: false, asks: true, line: confirm === 'send' ? 'Send it?' : `${app} may have unsaved changes. Quit anyway?`, macro, params };
  }

  // 2. The steps, in front of the person.
  const steps = def.steps(params, ctx).map((a, i) => ({ id: `m${i + 1}`, ...a }));
  let ran = steps.length ? await deps.act(steps).catch((e) => ({ results: [], error: String(e?.message || e) })) : { results: [{ id: 'm0', status: 'done' }] };
  // Scroll to find: scroll and read, at most 10 pages.
  if (def.loop) {
    for (let i = 0; i < 10 && ok(ran); i += 1) {
      const now = await deps.see();
      if ((now.elements || []).some((e) => lower(e.name).includes(lower(params.text)))) break;
      ran = await deps.act(steps).catch(() => null);
    }
  }
  // Autocomplete: read the suggestions after the first letter, pick the one that sounds like the name.
  if (macro === 'open_place' && ok(ran)) {
    const after = await deps.see();
    const rows = (after.elements || []).filter((e) => /row|option|item|cell|link/.test(lower(e.role)) && e.name).map((e) => e.name);
    const hit = matchName(params.name, rows, m.confirmed_names);
    if (hit) {
      const chosen = (after.elements || []).find((e) => e.name === hit.name);
      ran = await deps.act([{ id: 'm9', kind: 'element.press', target: { label: hit.name, ...(chosen?.n ? { element_id: chosen.n, ...(after.table_id ? { table_id: after.table_id } : {}) } : {}) } }]).catch(() => null);
      params = { ...params, name: hit.name };
      if (hit.fit >= 0.95 || params.typed === hit.name) memory.confirm(hit.name);
    } else if (params.autocomplete) {
      // After a miss: clear, and say the closest; never type the heard name blind.
      await deps.act([{ id: 'm9', kind: 'key.press', args: { combo: 'escape' } }]).catch(() => null);
      return finish({ ok: false, asks: true, line: `I don't see ${quote(params.name)} in ${app}'s list. Can you spell it for me?` });
    }
  }
  const screenAfter = await deps.see();
  // 3. The check, and 4. the line from what it saw.
  return finish(check(macro, params, ran, screen, screenAfter, ctx));

  function finish(out) {
    const place = { app: app || screen.app };
    memory.place(place);
    memory.set({ last_macro: { macro, params: { ...params }, place }, offer: null, question: out.asks ? m.question : null });
    const v = valueOf(macro, params);
    if (v) memory.value(v);
    if (macro === 'type_text' || macro === 'replace_text') memory.set({ typed: { field: params.field || screenAfterField(out), text: params.text || '' } });
    if (params.label) memory.set({ last_object: { kind: macro, name: params.label } });
    return { macro, params, ...out };
  }
  function screenAfterField(out) { return out.field || ''; }
}

/** What the check saw, and the line that says only that. */
export function check(macro, params, ran, before, after, ctx) {
  if (!ok(ran)) {
    const why = firstError(ran);
    return { ok: false, line: why ? `That didn't work: ${why}` : "That didn't work.", checked: 'failed' };
  }
  const els = after.elements || [];
  // The field: the focused one when the read says, else the text field whose value changed.
  const TEXTY = /text|search|combo|field|area|address/;
  const was = new Map((before.elements || []).map((e) => [e.n ?? e.name, e.value]));
  const focused = after.focused || els.find((e) => e.focused) || els.find((e) => TEXTY.test(lower(e.role)) && String(e.value ?? '') !== String(was.get(e.n ?? e.name) ?? '')) || null;
  const fieldValue = String(focused?.value ?? '');
  const app = after.app || ctx.app;
  switch (macro) {
    case 'app_open': case 'window_pick':
      return same(after.app, params.app || ctx.app) ? { ok: true, line: `${after.app} is in front${after.window ? `: ${quote(after.window)}` : ''}.`, checked: 'front' } : { ok: false, line: `${after.app || 'Something else'} is in front, not ${params.app || ctx.app}.`, checked: 'front' };
    case 'go_back':
      return !same(after.app, before.app) || after.window !== before.window ? { ok: true, line: `Back in ${after.app}.`, checked: 'front' } : { ok: false, line: `${after.app} is still in front.`, checked: 'front' };
    case 'type_text': {
      const want = String(params.text);
      if (fieldValue.toLowerCase().includes(want.toLowerCase())) return { ok: true, line: `Typed ${quote(want)}${focused?.name ? ` in ${focused.name}` : ''}.`, checked: 'field', field: focused?.name || '' };
      return { ok: false, line: focused ? `${focused.name || 'The field'} shows "${quote(fieldValue)}", not ${quote(want)}.` : 'No text field has the focus, so nothing was typed.', checked: 'field' };
    }
    case 'replace_text':
      if (fieldValue === String(params.text || '')) return { ok: true, line: params.text ? `It says ${quote(params.text)} now.` : `Cleared${focused?.name ? ` ${focused.name}` : ''}.`, checked: 'field', field: focused?.name || '' };
      return { ok: false, line: `The field shows "${quote(fieldValue)}".`, checked: 'field' };
    case 'search': {
      const results = els.filter((e) => /row|result|link|cell/.test(lower(e.role)) && lower(e.name).includes(lower(params.text))).length;
      const box = els.find((e) => /search|address/.test(lower(e.role) + lower(e.name)));
      if (results) return { ok: true, line: `Searched ${quote(params.text)}: ${results} result${results === 1 ? '' : 's'}.`, checked: 'results' };
      if (box && lower(box.value).includes(lower(params.text))) return { ok: true, line: `Searched ${quote(params.text)}; no results show yet.`, checked: 'results' };
      return { ok: false, line: box ? `The search box is open but shows "${quote(box.value || '')}".` : "I couldn't find the search box.", checked: 'results' };
    }
    case 'open_place':
      return lower(after.window).includes(lower(params.name).replace(/^[#@]/, '')) ? { ok: true, line: `${quote(params.name)} is open.`, checked: 'title' } : { ok: false, line: `The window shows ${quote(after.window || 'something else')}, not ${quote(params.name)}.`, checked: 'title' };
    case 'scroll': case 'widget_scroll':
      return after.scroll !== before.scroll || JSON.stringify(els.map((e) => e.name)) !== JSON.stringify((before.elements || []).map((e) => e.name))
        ? { ok: true, line: `Scrolled ${params.amount === 'top' || params.amount === 'bottom' ? `to the ${params.amount}` : params.dir || 'down'}${params.area ? ` in ${params.area}` : ''}.`, checked: 'view' }
        : { ok: false, line: `Nothing moved; it may already be at the ${params.dir === 'up' || params.amount === 'top' ? 'top' : 'bottom'}.`, checked: 'view' };
    case 'scroll_find':
      return els.some((e) => lower(e.name).includes(lower(params.text))) ? { ok: true, line: `${quote(params.text)} is on screen now.`, checked: 'visible' } : { ok: false, line: `I scrolled 10 pages and didn't see ${quote(params.text)}.`, checked: 'visible' };
    case 'look': {
      const read = (ran.results || []).map((r) => r.read).filter(Boolean).join(' ').slice(0, 400);
      return { ok: true, line: read || `${app}: ${quote(after.window)}.`, checked: 'read' };
    }
    default: {
      const changed = after.app !== before.app || after.window !== before.window || after.state !== before.state || JSON.stringify(els) !== JSON.stringify(before.elements || []) || after.desktop !== before.desktop || after.frame !== before.frame;
      const what = {
        click: `Clicked ${quote(params.label || 'it')}.`, window_state: { minimize: 'Minimized it.', maximize: 'Maximized it.', fullscreen: 'Full screen.', exit_fullscreen: 'Out of full screen.', restore: 'Brought it back.' }[params.state],
        window_place: `Moved ${app} ${params.where === 'other_display' ? 'to the other screen' : params.where === 'bigger' || params.where === 'smaller' ? params.where : `to the ${params.where}`}.`,
        desktop_switch: params.n ? `On desktop ${params.n}.` : `On the ${params.dir || 'next'} desktop.`, overview: 'Showing the windows.', window_to_desktop: params.all ? 'On every desktop.' : `Moved it to desktop ${params.n}.`,
        close: params.what === 'app' ? `Quit ${params.app || app}.` : `Closed the ${params.what}.`, edit_text: { undo: 'Undone.', redo: 'Redone.', select_all: 'Selected all.', new_line: 'New line.', delete_word: 'Deleted the last word.', delete_char: 'Deleted a character.', capitalize: 'Capitalized it.', select_word: 'Selected the word.', cut: 'Cut.', copy: 'Copied.', paste: 'Pasted.' }[params.op],
        submit: 'Pressed Enter.', press_keys: `Pressed ${params.combo}${(params.repeat || 1) > 1 ? ` ${params.repeat} times` : ''}.`, pick_option: `Chose ${quote(params.option || `option ${params.nth}`)}.`,
        toggle: `${params.label} is ${params.on === false ? 'off' : 'on'} now.`, set_value: `Set ${params.label || 'it'} to ${params.value ?? params.step}.`, menu: params.settings ? 'Settings are open.' : `Opened ${(params.path || []).join(' > ')}.`,
        tab: { new: 'New tab.', close: 'Closed the tab.', next: 'Next tab.', prev: 'Previous tab.', reopen: 'Reopened the tab.', index: `On tab ${params.index}.`, title: `On the ${params.title} tab.` }[params.op],
        browse: { url: `Opened ${params.url}.`, back: 'Went back.', forward: 'Went forward.', refresh: 'Reloaded.', open_link: 'Opened the link.' }[params.op],
        find_on_page: params.next ? 'Next match.' : `Found ${quote(params.text)}.`, list_rows: { select: `Selected ${params.label}.`, select_many: `Selected ${(params.labels || []).length}.`, sort: `Sorted by ${params.column}.`, expand: `Expanded ${params.label}.`, collapse: `Collapsed ${params.label}.` }[params.op],
        drag: `Moved ${params.what} to ${params.to}.`, dialog: 'The dialog is gone.', files: { open_folder: `${params.name} is open.`, open_file: `Opened ${params.name}.`, new_folder: 'Made a new folder.' }[params.op],
        clipboard: { copy: 'Copied.', cut: 'Cut.', paste: 'Pasted.', copy_link: 'Copied the link.' }[params.op], system: 'Done on the system.',
      }[macro] || 'It changed.';
      // Keys that change nothing visible (copy, select all, the system) pass on the action's result alone.
      const quiet = ['clipboard', 'system', 'press_keys'].includes(macro) || (macro === 'edit_text' && ['copy', 'select_all'].includes(params.op));
      if (changed || quiet) return { ok: true, line: what, checked: 'changed' };
      return { ok: false, line: `I did it, but nothing on screen changed${after.window ? ` in ${quote(after.window)}` : ''}.`, checked: 'changed' };
    }
  }
}
