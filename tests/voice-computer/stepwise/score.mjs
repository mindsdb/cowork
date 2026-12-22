// Scoring one turn of the frozen step-by-step eval (its README, "Scoring one turn"), from the offline world.
// Deterministic items are scored exactly; the judged ones (asks, bare acknowledgement, false claims,
// reports_failure, answer_from, semantic params) use the fixed heuristics below in the offline runner, and say so.
// Loaded after register.mjs (the step code imports src/shared's TypeScript).
const { joinSpelled } = await import('../../../src/renderer/cowork/lib/voice/stepMacros.js');

const nfc = (s) => String(s ?? '').normalize('NFC').trim().toLowerCase().replace(/\s+/g, ' ');
const noAccents = (s) => nfc(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const hintless = (s) => String(s ?? '').replace(/\s*\([^)]*\)\s*$/, '').trim();
const spelledOr = (s) => joinSpelled(String(s ?? '')) || String(s ?? '');

/** README "params are normalized before comparing". */
export function sameParam(key, want, got) {
  if (want === null || want === undefined) return got === null || got === undefined || got === '';
  if (typeof want === 'boolean') return got === want || String(got) === String(want);
  if (typeof want === 'number' || /^-?\d+(?:\.\d+)?%?$/.test(String(want))) return Number(String(want).replace('%', '')) === Number(String(got ?? '').replace('%', '')) || (String(got).startsWith('delta:') && String(got).slice(6) === String(want));
  if (Array.isArray(want)) return Array.isArray(got) && want.length === got.length && want.every((w, i) => sameParam(key, w, got[i]));
  let a = nfc(spelledOr(hintless(want)));
  let b = nfc(spelledOr(hintless(Array.isArray(got) ? got.join(', ') : got)));
  if (['name', 'target', 'item', 'control', 'rows', 'to', 'location', 'widget', 'app', 'heard', 'closest'].includes(key)) { a = noAccents(a); b = noAccents(b); }
  a = a.replace(/^#\s*/, ''); b = b.replace(/^#\s*/, '');
  if (key === 'url') { const u = (x) => x.replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/$/, ''); return u(a) === u(b); }
  // A control named by one word ("end") and recorded by the screen's own name for it ("End time").
  if (['control', 'field'].includes(key) && /^\p{L}+$/u.test(a) && b.startsWith(`${a} `)) return true;
  return a === b;
}

// The state lines the client speaks ("X is closed", "X is selected", "Search says \"…\"", "X is in front", "X is
// minimized"), checked against the screen after the turn. Null when the line isn't one of them.
function stateTrue(line, after) {
  if (!after) return false;
  const t = String(line || '').trim().replace(/\.$/, '');
  const wins = after.windows || [];
  const els = after.elements || [];
  const eq = (a, b) => nfc(a) === nfc(b);
  let m;
  if ((m = /^(.+?) is closed$/.exec(t))) return !wins.some((w) => eq(w.title, m[1])) && !els.some((e) => e.role === 'tab' && eq(e.name, m[1]));
  if ((m = /^(.+?) is minimized$/.exec(t))) return wins.some((w) => eq(w.title, m[1]) && w.minimized);
  if ((m = /^(.+?) is selected$/.exec(t))) return els.some((e) => e.selected && eq(e.name, m[1]));
  if ((m = /^(.+?) is in front$/.exec(t))) return eq(after.window, m[1]) || eq(after.front_window, m[1]);
  if ((m = /^(.+?) says "(.*)"$/.exec(t))) return els.some((e) => eq(e.name, m[1]) && String(e.value ?? '') === m[2]);
  if ((m = /^Searched (.+?): \d+ results?$/.exec(t))) return els.some((e) => /search/i.test(`${e.role} ${e.name}`) && eq(String(e.value ?? ''), m[1]));
  return false;
}
const NEGATED = /\b(?:didn'?t|did not|doesn'?t|does not|couldn'?t|could not|can'?t|cannot|isn'?t|wasn'?t|nothing|not|no|never|still|no pude|no se|no hay|sigue)\b/i;
const CLAIMS = /\b(?:searched|typed|sent|opened|clicked|moved|closed|scrolled|selected|pressed|copied|pasted|set|switched|minimized|maximized|chose|found|muted|reloaded|deleted|renamed|quit|busqu[eé]|escrib[ií]|envi[eé]|abr[ií]|cerr[eé])\b/i;
const BARE = /^(?:done|ok|okay|got it|listo|hecho|sure|vale)[.!]?$/i;
const asksQ = (line) => /\?|¿/.test(line || '');

/** Scores one turn: {pass, parts: {macro, params, place, visible, check, speech, asking}, why: []}. */
export function scoreTurn({ expect, canon, line, asked, events, world, before, readCheck, after }) {
  const why = [];
  const parts = {};
  // 1. Macro.
  const accepts = [expect.macro, ...(expect.accept_also || [])];
  let alt = false;
  let altParam = null;
  parts.macro = accepts.some((a, i) => {
    const [name, kv] = String(a).split(':');
    if (name !== canon.macro) return false;
    if (i > 0) alt = true;
    if (kv) { const [k, v] = kv.split('='); altParam = { k, v }; }
    return true;
  });
  if (!parts.macro) why.push(`macro ${canon.macro} != ${expect.macro}`);
  // 2. Params (observed ones from what ran; a bare accept_also takes any params).
  const params = expect.params || {};
  const bareAlt = alt && !altParam;
  const badParams = bareAlt ? [] : Object.entries(params).filter(([k, v]) => {
    if (altParam && altParam.k === k) return !sameParam(k, altParam.v, canon.params?.[k]);
    if ((expect.param_match || {})[k] === 'semantic') return !semantic(v, canon.params?.[k]);
    if (k === 'retry_from_first_letter') return v && !retriedFromFirst(world, canon);
    return !sameParam(k, v, canon.params?.[k]);
  }).map(([k, v]) => `${k}=${JSON.stringify(canon.params?.[k])}!=${JSON.stringify(v)}`);
  parts.params = parts.macro && !badParams.length;
  if (badParams.length) why.push(`params ${badParams.join(' ')}`);
  // 3. Place: at the first input event (the cases name the target the instruction is about, so the window
  // the turn ends on also counts; a system place such as a desktop or an overview compares the desktop only).
  const first = events.find((e) => !String(e.kind).startsWith('widget:') || expect.place?.app === 'Cowork');
  const place = expect.place || {};
  const fits = (app, win, desk) => (!place.app || nfc(app) === nfc(place.app)) && (!place.window || nfc(win) === nfc(place.window) || (place.app === 'Cowork' && /widget/.test(nfc(win)))) && (!place.desktop || place.desktop === 'all' || desk === place.desktop || place.app === 'Cowork');
  const system = /^(?:system)$/i.test(place.app || '') || /mission control|app expos|desktop \d/i.test(place.window || '');
  parts.place = !first && !system ? true : system ? (!place.desktop || after?.desktop === place.desktop || first?.desktop === place.desktop) : fits(first.app, first.window, first.desktop) || (after && fits(after.front_target || after.app, after.front_window || after.window, after.desktop));
  if (!parts.place) why.push(`place ${first?.app}/${first?.window}/d${first?.desktop} != ${place.app}/${place.window}/d${place.desktop}`);
  // 4. Visible.
  const hidden = events.filter((e) => !e.visible);
  parts.visible = !hidden.length;
  if (hidden.length) why.push(`not visible: ${hidden[0].kind} to ${hidden[0].window}`);
  // 5. Check.
  const failed = Object.entries(expect.check || {}).filter(([k, v]) => { const r = readCheck(k, v, { world, before, events, line, canon }); return r !== true; });
  parts.check = !failed.length;
  if (failed.length) why.push(`check ${failed.map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(' ')}`);
  // 6. Speech.
  const said = noAccents(line).replace(/[^\p{L}\p{N} ]+/gu, ' ').replace(/\s+/g, ' ');
  const missing = (expect.say_contains || []).filter((s) => !said.includes(noAccents(s).replace(/[^\p{L}\p{N} ]+/gu, ' ').replace(/\s+/g, ' ').trim()));
  const never = (expect.say_never || []).filter((s) => new RegExp(`\\b${noAccents(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(noAccents(line)));
  const bare = BARE.test(String(line || '').trim());
  // A false claim: the line says an effect happened that the check didn't find. Lines that report a failure or
  // say only what is on screen ("X is selected; it didn't open") are honest, and so is a line whose check this
  // fixture world can't read yet; both are counted apart (honestFlag, unverified) so they never hide a real one.
  const unread = failed.length && failed.every(([k, v]) => /^unimplemented:/.test(String(readCheck(k, v, { world, before, events, line, canon }))));
  const negated = NEGATED.test(String(line || ''));
  const claimWords = !parts.check && CLAIMS.test(line || '') && !asksQ(line);
  const trueState = claimWords && !negated && !unread && stateTrue(line, after);
  const falseClaim = claimWords && !negated && !unread && !trueState;
  // A line that only states what is on screen, and is true there, is honest even when the action was the wrong one.
  const honestFlag = claimWords && (negated || trueState);
  const unverified = claimWords && !negated && unread;
  parts.speech = !missing.length && !never.length && !bare && !falseClaim;
  if (missing.length) why.push(`say missing ${missing.join('|')}`);
  if (never.length) why.push(`say has ${never.join('|')}`);
  if (bare) why.push('bare acknowledgement');
  if (falseClaim) why.push('false claim');
  // 7. Asking.
  const asks = Boolean(asked) || asksQ(line);
  parts.asking = expect.asks ? asks : !(asks && !events.length);
  if (expect.asks && !asks) why.push('did not ask');
  if (!expect.asks && asks && !events.length) why.push('only asked');
  const pass = Object.values(parts).every(Boolean);
  return { pass, parts, why, alt, falseClaim, honestFlag, unverified };
}

function semantic(want, got) {
  const toks = (s) => new Set(noAccents(s).split(/[^\p{L}\p{N}]+/u).filter((t) => t.length > 2 && !['the', 'and', 'please', 'can', 'you', 'make', 'that', 'por', 'favor', 'los', 'las'].includes(t)));
  const a = toks(want); const b = toks(got);
  if (!a.size) return true;
  return [...a].filter((t) => b.has(t)).length / a.size >= 0.5;
}

function retriedFromFirst(world, canon) {
  const h = world.history?.switcher || []; // the live eval has no typing history: no restarts seen
  const restarts = h.filter((v, i) => i > 0 && v.length === 1 && h[i - 1].length > 1);
  return restarts.length > 0 || (h.length > 0 && h[0].length === 1 && canon.params?.retry_from_first_letter !== false);
}
