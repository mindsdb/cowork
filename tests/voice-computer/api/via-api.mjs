// Eval port (ENG-5836, the rebuild, step 4): a picker's step (a step_macros pick, the same decider the current path
// uses) run through computer-api.1 over computer-map.1 instead of the macro executor (runStep), so the two executors
// are compared on the same picks. Each pick becomes tool calls on the map read at that moment; a guarded call's
// question is kept and runs on the next turn's yes. Picks this port has no tools for yet return null (the caller
// runs them the current way, and counts them apart).
//
// deps: { call(apiCall, {confirmed}) -> CallResult (& {ask}), map() -> ComputerMap, windowFor(app) -> the harness
// window title that stands for an app (or null), frontTitle() -> the title in front }.

const norm = (v) => String(v ?? '').toLowerCase().replace(/[#@]/g, '').replace(/[\s_-]+/g, ' ').trim();
const CONTROL = new Set(['button', 'link', 'row', 'cell', 'checkbox', 'switch', 'radio', 'popup', 'menubutton', 'tab', 'menuitem', 'statictext', 'textfield', 'textarea', 'searchfield', 'combobox', 'slider', 'stepper', 'image', 'disclosure']);
const FIELD = new Set(['textfield', 'textarea', 'searchfield', 'combobox']);
const ONE_LINE = new Set(['textfield', 'searchfield', 'combobox']);

/** The element a label names: the same words first, then one that holds them; real controls before text. */
export function findElement(map, label, { roles = null, within = null } = {}) {
  const want = norm(label);
  if (!want) return null;
  const els = (map?.window?.elements ?? []).filter((e) => CONTROL.has(e.role) && (!roles || roles.has(e.role)) && (!within || within.has(e.in)));
  // A control by those words, exact first, before any text that reads them: a mail's sender is text inside its row,
  // and the row is what opens it (pass 10: the sender's name pressed, the mail's subject never said).
  const text = (e) => e.role === 'statictext';
  const exact = els.filter((e) => norm(e.label) === want);
  const holds = els.filter((e) => norm(e.label).includes(want)).sort((a, b) => a.label.length - b.label.length);
  return exact.find((e) => !text(e)) ?? holds.find((e) => !text(e)) ?? exact[0] ?? holds[0] ?? null;
}

/** The field a pick names: a text field, or a sheet's cell ("cell B6" is the cell labelled B6). */
export function findField(map, words) {
  return findElement(map, words, { roles: FIELD }) || findElement(map, String(words ?? '').replace(/^cell\s+/i, ''), { roles: new Set(['cell']) });
}

/** A structure's refs under (and including) one structure. */
function under(map, ref) {
  const all = map?.window?.structure ?? [];
  const out = new Set([ref]);
  for (let grew = true; grew;) { grew = false; for (const s of all) if (s.parent && out.has(s.parent) && !out.has(s.ref)) { out.add(s.ref); grew = true; } }
  return out;
}

/** The area a scroll names ("sidebar", "channels", "messages"), else the main pane, else the largest scrolling one. */
export function findArea(map, area) {
  const all = (map?.window?.structure ?? []).filter((s) => ['sidebar', 'pane', 'list', 'scroll_area', 'web_area'].includes(s.kind) && s.frame);
  const want = norm(area);
  const byName = want && all.find((s) => s.name && (want.includes(s.name) || (s.name === 'sidebar' && /side|channel|folder|mailbox|list/.test(want))));
  const byLabel = want && all.find((s) => norm(s.label) && (norm(s.label).includes(want) || want.includes(norm(s.label))));
  const main = all.find((s) => s.name === 'main');
  const biggest = [...all].sort((a, b) => b.frame[2] * b.frame[3] - a.frame[2] * a.frame[3])[0];
  return byName || byLabel || main || biggest || null;
}

/** Elements under the window's sidebar (its named pane), as refs. */
function sidebarOf(map) {
  const side = (map?.window?.structure ?? []).find((s) => s.name === 'sidebar');
  return side ? under(map, side.ref) : new Set();
}

/**
 * The nth item a pick names by its place ("the 3rd result", "the first suggestion", "slide 3"), as the current
 * path's click resolves it (stepMacros: click with nth): the kind's roles, results before tabs, the main list before
 * the sidebar, a table's rows rather than their cells, else items the page numbers by name ("Slide 3: ..."). A
 * negative nth counts from the end.
 */
export function findNth(map, nth, of = '') {
  const els = map?.window?.elements ?? [];
  const side = sidebarOf(map);
  const KIND = { event: /button|link|cell/, suggestion: /option|suggestion|menuitem/, result: /result|row|link|cell/, message: /text|message/, link: /link/, row: /row/, file: /row/, button: /button/, tab: /tab/ };
  const kind = norm(of).replace(/s$/, '');
  const roleOf = KIND[kind] || (kind ? new RegExp(kind.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) : null);
  let rows = els.filter((e) => (roleOf ? roleOf.test(e.role) : /row|link|result|option/.test(e.role)) && !(side.has(e.in) && kind && kind !== 'row'));
  if (rows.some((e) => !side.has(e.in))) rows = rows.filter((e) => !side.has(e.in));
  if (!kind || kind === 'result') {
    // A search page's results: the links whose title the page shows under an address.
    const titled = new Set(els.flatMap((e, i) => (e.role === 'statictext' && /^(?:https?:\/\/|www\.)\S+$/i.test(e.label.trim()) && els[i + 1]?.label ? [els[i + 1].label] : [])));
    const results = rows.filter((e) => e.role === 'link' && titled.has(e.label));
    if (results.length) rows = results;
  }
  if (rows.some((e) => e.role === 'row') && rows.some((e) => e.role === 'cell')) rows = rows.filter((e) => e.role !== 'cell');
  if (!rows.length && kind) {
    const byNumber = new Map();
    for (const e of els) { const m = new RegExp(`^${kind}\\s+(\\d+)\\b`, 'i').exec(e.label.trim()); if (m && !byNumber.has(Number(m[1]))) byNumber.set(Number(m[1]), e); }
    rows = [...byNumber.entries()].sort((a, b) => a[0] - b[0]).map(([, e]) => e);
  }
  const n = Number(nth);
  return (n < 0 ? rows[rows.length + n] : rows[n - 1]) ?? null;
}

/** The chat app's direct messages: the sidebar's entry by that name, and whether the map shows them open (a heading). */
const DMS_NAME = /^(?:direct messages?|dms?)$/i;
const dmsEntry = (map) => (map?.window?.elements ?? []).find((e) => DMS_NAME.test(e.label.trim()) && ['row', 'cell', 'link', 'button', 'tab', 'statictext'].includes(e.role));
const dmsShown = (map) => (map?.window?.elements ?? []).some((e) => e.role === 'heading' && DMS_NAME.test(e.label.trim())) || /\b(?:direct messages?|dms)\b/i.test(map?.window?.title ?? '');
const WAYS = new Set(['left', 'right', 'up', 'down']);
/** The divider a drag names: by its label, else the only one, else (the sidebar's) the leftmost. */
function findDivider(map, what) {
  const all = (map?.window?.elements ?? []).filter((e) => e.role === 'divider');
  const named = all.filter((e) => e.label && norm(e.label) === norm(what));
  if (named.length === 1) return named[0];
  if (all.length === 1) return all[0];
  return /sidebar|side bar|left/i.test(String(what ?? '')) && all.length ? [...all].sort((a, b) => (a.frame?.[0] ?? 1e9) - (b.frame?.[0] ?? 1e9))[0] : null;
}

/**
 * The name a pick records for what its words found on screen, as the current path records it: the screen's own name
 * when the words are only written another way ("launch q1" is #launch-q1) or don't appear in it ("the pricing one"),
 * the words as said when the screen's name holds them ("body" in "Message Body", "Metrics" in "Slide 3: Metrics").
 */
export function recordedName(said, onScreen) {
  const a = norm(said);
  const b = norm(onScreen);
  if (!a || !b || a === b) return onScreen || said;
  const words = (v) => ` ${v.replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
  return words(b).includes(words(a)) ? said : onScreen;
}

/** A sheet cell said by its reference ("B4", "cell B6"), else null. */
const cellRef = (words) => /^(?:cell\s+)?([a-z]{1,3}\d{1,6})$/i.exec(String(words ?? '').trim())?.[1]?.toUpperCase() ?? null;

export function createApiPort(deps) {
  let pending = null;
  // The names a pick's words resolved to on screen ("eng oncall" is #eng-oncall), recorded as the current path does.
  let resolved = {};
  const lines = [];

  async function run(call, { confirmed = false } = {}) {
    const r = await deps.call(call, { confirmed });
    if (r.ask) { pending = call; lines.push(r.ask); return { stop: true, asked: true, r }; }
    lines.push(r.line);
    return { stop: !r.ok, asked: false, r };
  }

  /** The harness window that stands for the pick's app in front first (a window.focus on it), when it isn't. */
  async function inApp(app) {
    if (!app) return null;
    const title = deps.windowFor(app);
    if (!title || deps.frontTitle() === title) return null;
    const map = await deps.map();
    const w = (map.apps ?? []).flatMap((a) => a.windows).find((x) => x.title === title);
    if (!w) return { stop: true, r: { ok: false, line: `${app} has no window here.` } };
    return run({ tool: 'window.focus', args: { window: w.ref } });
  }

  const handlers = {
    async open_place(p, map) {
      const side = (map.window?.structure ?? []).find((s) => s.name === 'sidebar');
      const e = findElement(map, p.name, { within: side ? under(map, side.ref) : null }) || findElement(map, p.name);
      if (e) resolved.name = recordedName(p.name, e.label);
      return e ? [{ tool: 'section.open', args: { section: e.ref } }] : { line: `There's no ${p.name} in ${p.app || 'this window'}.` };
    },
    async search(p, map) {
      // Scoped to the direct messages: they open first (section.open, verified by their heading), and the search is
      // in them, on the map read once they show. Never the whole app's search in their place.
      if (p.scope === 'direct_messages' && !dmsShown(map)) {
        const entry = dmsEntry(map);
        if (!entry) return { line: `I don't see the direct messages in ${p.app || 'this app'}, so I didn't search.` };
        return [{ tool: 'section.open', args: { section: entry.ref } }, { next: (now, last) => (last?.verified && dmsShown(now) ? handlers.search({ ...p, scope: undefined }, now) : { line: "I can't see the direct messages open, so I didn't search." }) }];
      }
      // The page's own search box before the browser's address bar (typing a search there leaves the page); the bar
      // only when the page has none.
      const els = (map.window?.elements ?? []).filter((e) => !/^address(?: and search)? bar$/i.test(e.label.trim()));
      const bar = (map.window?.elements ?? []).find((e) => /^address(?: and search)? bar$/i.test(e.label.trim()));
      const f = els.find((e) => e.role === 'searchfield') || els.find((e) => FIELD.has(e.role) && /search|find/i.test(e.label)) || bar;
      return f ? [{ tool: 'replace', args: { element: f.ref, text: String(p.text ?? '') } }, { tool: 'key', args: { keys: 'return' } }] : { line: 'There is no search box here.' };
    },
    async click(p, map) {
      const e = p.nth && !p.label ? findNth(map, p.nth, p.of) : findElement(map, p.label);
      if (!e) return { line: p.nth && !p.label ? `I don't see a number ${p.nth} ${p.of || 'item'} here.` : `There's no ${p.label} on screen.` };
      resolved.label = p.label ? recordedName(p.label, e.label) : e.label;
      // A row named by its first part (a mail by its sender): the row, and what it holds after that part (the
      // subject), as the current path records them; "delete this" next is that item.
      const rest = e.role === 'row' && p.label ? new RegExp(`^\\s*${String(p.label).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*[,:–-]\\s*(.+)$`, 'i').exec(e.label)?.[1] : null;
      if (rest) { resolved.row = e.label; resolved.item = rest.trim(); }
      return [{ tool: 'click', args: { element: e.ref, ...(p.count === 2 ? { how: 'double' } : p.button === 'right' ? { how: 'right' } : {}) } }];
    },
    async type_text(p, map) {
      const els = map.window?.elements ?? [];
      // A cell said by its reference: by the sheet's Name box, as the current path goes (replaced, never appended),
      // then the text and Return.
      const ref = cellRef(p.field);
      const nameBox = ref && els.find((e) => /^name box$/i.test(e.label.trim()));
      if (nameBox) return [{ tool: 'replace', args: { element: nameBox.ref, text: ref } }, { tool: 'key', args: { keys: 'return' } }, { tool: 'type', args: { text: String(p.text ?? '') } }, { tool: 'key', args: { keys: 'return' } }];
      const f = p.field ? findField(map, p.field) : null;
      if (f) resolved.field = recordedName(p.field, f.label);
      // Typing into a one-line field said by name that holds other text replaces it (as the current path does); in a
      // text area or a document the words go in where the caret is, never over what it holds.
      const tool = f && ONE_LINE.has(f.role) && String(f.value ?? '').trim() ? 'replace' : 'type';
      const calls = [{ tool, args: { ...(f ? { element: f.ref } : {}), text: String(p.text ?? '') } }];
      if (p.submit) calls.push({ tool: 'key', args: { keys: 'return' } });
      return calls;
    },
    async replace_text(p, map) {
      const els = map.window?.elements ?? [];
      const f = (p.field && findField(map, p.field)) || els.find((e) => e.focused && FIELD.has(e.role));
      return f ? [{ tool: 'replace', args: { element: f.ref, text: String(p.text ?? '') } }] : { line: 'Which field?' };
    },
    async submit() { return [{ tool: 'key', args: { keys: 'return' } }]; },
    async scroll(p, map) {
      const a = findArea(map, p.area);
      return a ? [{ tool: 'scroll', args: { area: a.ref, direction: p.dir || 'down', amount: ['bit', 'page', 'top', 'bottom'].includes(p.amount) ? p.amount : 'page' } }] : { line: 'Nothing here scrolls.' };
    },
    async toggle(p, map) {
      const e = findElement(map, p.label, { roles: new Set(['checkbox', 'switch']) });
      if (!e) return { line: `There's no ${p.label} switch.` };
      if (typeof p.on === 'boolean' && (e.value === '1') === p.on) return { line: `${e.label} is already ${p.on ? 'on' : 'off'}.`, ok: true };
      return [{ tool: 'toggle', args: { element: e.ref } }];
    },
    async set_value(p, map) {
      const e = findElement(map, p.label, { roles: new Set(['slider', 'stepper', 'textfield', 'combobox']) });
      return e ? [{ tool: 'set_value', args: { element: e.ref, value: String(p.value ?? '') } }] : { line: `There's no ${p.label} here.` };
    },
    async pick_option(p, map) {
      const e = findElement(map, p.menu, { roles: new Set(['popup', 'combobox', 'menubutton']) });
      if (e) return [{ tool: 'choose', args: { element: e.ref, option: String(p.option ?? '') } }];
      // A field's suggestions ("the first suggestion" under To): the option shown by that name, clicked, as the current
      // path picks it.
      // Only a suggestion list's own items (options, menu or list items): never a row of the page that starts with the
      // same name (pass 10 pressed the inbox's mail from that person, a false claim).
      const shown = (map.window?.elements ?? []).find((x) => ['option', 'menuitem', 'listitem'].includes(x.role) && norm(x.label).startsWith(norm(p.option)) && norm(p.option));
      return shown ? [{ tool: 'click', args: { element: shown.ref } }] : { line: `There's no ${p.menu} menu here.` };
    },
    async menu(p) { return Array.isArray(p.path) && p.path.length ? [{ tool: 'menu.select', args: { path: p.path.map(String) } }] : { line: 'Which menu item?' }; },
    async tab(p, map) {
      if (p.op === 'title') {
        // The tab by that name first, then one whose name holds it ("the google tab" is Google, not Q3 plan – Google Docs).
        const tabs = (map.window?.structure ?? []).filter((s) => s.kind === 'tab');
        const t = tabs.find((s) => norm(s.label) === norm(p.title)) ?? tabs.find((s) => norm(s.label).includes(norm(p.title)));
        return t ? [{ tool: 'tab.select', args: { tab: t.ref } }] : { line: `There's no ${p.title} tab.` };
      }
      return null;
    },
    async window_state(p, map) {
      const w = map.focus?.window;
      const tool = { minimize: 'window.minimize', maximize: 'window.maximize', fullscreen: 'window.fullscreen', restore: 'window.restore' }[p.state];
      return w && tool ? [{ tool, args: { window: w } }] : null;
    },
    async window_place(p, map) {
      const w = map.focus?.window;
      if (!w) return null;
      if (p.where === 'fill' || p.where === 'maximize') return [{ tool: 'window.maximize', args: { window: w } }];
      const side = ['left', 'right', 'top', 'bottom', 'top_left', 'top_right', 'bottom_left', 'bottom_right', 'center'].includes(p.where) ? p.where : null;
      return side ? [{ tool: 'window.tile', args: { window: w, side } }] : null;
    },
    async press_keys(p) {
      const n = Math.min(10, Math.max(1, Number(p.repeat) || 1));
      return Array.from({ length: n }, () => ({ tool: 'key', args: { keys: String(p.combo ?? '').toLowerCase() } }));
    },
    async browse(p) {
      if (p.op === 'url' && !p.new_tab) return [{ tool: 'browser.go', args: { url: String(p.url ?? '') } }];
      const tool = { back: 'browser.back', forward: 'browser.forward', refresh: 'browser.refresh' }[p.op];
      return tool ? [{ tool }] : null;
    },
    async drag(p, map) {
      // A divider a way by an amount ("make the sidebar a bit wider"): drag's direction and amount (main moves it by a
      // share of its pane). Otherwise from one element to another.
      if (WAYS.has(p.to) && p.amount) {
        const d = findDivider(map, p.what);
        return d ? [{ tool: 'drag', args: { element: d.ref, direction: p.to, amount: p.amount } }] : { line: `I don't see the ${String(p.what ?? 'divider').replace(/^the\s+/i, '')} on screen.` };
      }
      const e = findElement(map, p.what);
      const to = findElement(map, p.to);
      return e && to ? [{ tool: 'drag', args: { element: e.ref, to: to.ref } }] : { line: `I don't see ${e ? p.to : p.what} on screen.` };
    },
    async dialog(p, map) {
      const d = (map.window?.structure ?? []).find((s) => s.kind === 'dialog');
      if (!d) return { line: 'No dialog is open.' };
      const label = { ok: 'OK', cancel: 'Cancel', dont_save: "Don't Save", allow: 'Allow', replace: 'Replace', save: 'Save' }[p.button] || p.button || '';
      const b = label ? findElement(map, label, { roles: new Set(['button']), within: under(map, d.ref) }) : null;
      return [{ tool: 'dialog.dismiss', args: { dialog: d.ref, ...(b ? { button: b.ref } : {}) } }];
    },
  };

  return {
    /** Macros this port runs. */
    ported: (macro) => ((macro === 'yes' || macro === 'no') ? pending !== null : Object.hasOwn(handlers, macro)),
    /**
     * One pick, run through the API: {ok, line, asks, calls} (calls: the tool names run), or null when this port has
     * no tools for it.
     */
    async step(pick) {
      lines.length = 0;
      const p = pick?.params ?? {};
      if (pick?.macro === 'yes' || pick?.macro === 'no') {
        // A yes to a question the current path asked (its confirm macro) is the current path's to answer.
        if (!pending) return null;
        const call = pending;
        pending = null;
        if (pick.macro === 'no') return { ok: true, line: 'OK, I left it.', asks: false, calls: [] };
        const { r } = await run(call, { confirmed: true });
        return { ok: r.ok && r.verified, line: lines.join(' '), asks: false, calls: [call.tool] };
      }
      const handler = handlers[pick?.macro];
      if (!handler) return null;
      pending = null;
      resolved = {};
      // The app a pick names: in its params, else in its place (the picker puts "in slack" there).
      // A browser named as the place is only where the page is: the page in front stays.
      const placed = pick?.place?.app && !/^(?:google chrome|chrome|safari|firefox|microsoft edge|edge|arc|brave browser|chromium)$/i.test(pick.place.app) ? pick.place.app : null;
      const went = await inApp(p.app || placed);
      if (went?.stop) return { ok: false, line: lines.join(' ') || went.r.line, asks: Boolean(went.asked), calls: ['window.focus'] };
      const calls = await handler(p, await deps.map());
      if (calls === null) return null;
      if (!Array.isArray(calls)) return { ok: Boolean(calls.ok), line: calls.line, asks: false, calls: [] };
      const ran = went ? ['window.focus'] : [];
      let last = null;
      for (let i = 0; i < calls.length; i += 1) {
        const call = calls[i];
        // A step planned on the map the calls before it leave (the search in the direct messages once they show).
        if (typeof call.next === 'function') {
          const more = await call.next(await deps.map(), last);
          if (!Array.isArray(more)) { if (more?.line) lines.push(more.line); return { ok: Boolean(more?.ok), line: lines.join(' '), asks: false, calls: ran, params: { ...p, ...resolved } }; }
          calls.splice(i + 1, 0, ...more);
          continue;
        }
        const step = await run(call);
        ran.push(call.tool);
        last = step.r;
        if (step.asked) return { ok: false, line: lines.join(' '), asks: true, calls: ran, params: { ...p, ...resolved } };
        if (step.stop) break;
      }
      return { ok: Boolean(last?.ok && last?.verified), line: lines.join(' '), asks: false, calls: ran, params: { ...p, ...resolved } };
    },
  };
}
