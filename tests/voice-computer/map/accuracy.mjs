// Map accuracy (ENG-5836, the rebuild, step 4): for each case whose first turn names something on screen (a channel
// to open, a control to press, a field, a menu, an area to scroll), whether computer-map.1 as read before that turn
// (live.mjs --map-dump) holds a ref the API could act on. Offline, over saved maps (fixture pages, made-up data).
//
//   node tests/voice-computer/map/accuracy.mjs --maps <dump dir> --sets <cases.jsonl,...> [--out <json>]
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { findArea, findElement, findField } from '../api/via-api.mjs';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), []));
const FIELD = new Set(['textfield', 'textarea', 'searchfield', 'combobox']);

/** What the first expected step needs from the map: [kind, words], or null when it names nothing on screen. */
export function needOf(expect) {
  const p = expect?.params || {};
  switch (expect?.macro) {
    case 'open_conversation': return p.name ? ['row', p.name] : null;
    case 'click': return p.target ? ['control', p.target] : null;
    case 'set_toggle': case 'set_value': return p.control ? ['control', p.control] : null;
    case 'pick_option': return p.control ? ['control', p.control] : null;
    case 'search': return ['search', ''];
    case 'type_text': case 'replace_text': return p.field ? ['field', p.field] : null;
    case 'scroll': case 'scroll_to_find': return ['area', p.area || ''];
    case 'tab': return p.title ? ['tab', p.title] : null;
    default: return null;
  }
}

/** Whether the map holds it. */
export function found(map, [kind, words]) {
  const els = map?.window?.elements ?? [];
  if (kind === 'search') return els.some((e) => e.role === 'searchfield' || (FIELD.has(e.role) && /search|find/i.test(e.label)));
  if (kind === 'field') return Boolean(findField(map, words));
  if (kind === 'area') return Boolean(findArea(map, words));
  if (kind === 'tab') return (map?.window?.structure ?? []).some((s) => s.kind === 'tab' && s.label.toLowerCase().includes(String(words).toLowerCase()));
  return Boolean(findElement(map, words));
}

if (args.maps && args.sets) {
  const cases = new Map(args.sets.split(',').flatMap((f) => readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))).map((c) => [c.id, c]));
  const rows = [];
  for (const f of readdirSync(args.maps).filter((x) => x.endsWith('.json'))) {
    const d = JSON.parse(readFileSync(join(args.maps, f), 'utf8'));
    const c = cases.get(d.case);
    const need = c && d.map ? needOf(c.expect?.[0]) : null;
    if (!need) continue;
    rows.push({ case: d.case, macro: c.expect[0].macro, kind: need[0], ok: found(d.map, need) });
  }
  const by = {};
  for (const r of rows) { const k = r.kind; by[k] ??= { have: 0, of: 0, missed: [] }; by[k].of += 1; if (r.ok) by[k].have += 1; else by[k].missed.push(r.case); }
  console.log(`computer-map.1 accuracy: ${rows.filter((r) => r.ok).length}/${rows.length} cases find what their first step names\n`);
  console.log('| needs | found | of | share | missed |\n|---|---:|---:|---:|---|');
  for (const [k, v] of Object.entries(by)) console.log(`| ${k} | ${v.have} | ${v.of} | ${Math.round((100 * v.have) / v.of)}% | ${v.missed.slice(0, 6).join(', ')}${v.missed.length > 6 ? ' …' : ''} |`);
  if (args.out) writeFileSync(args.out, JSON.stringify({ rows, by }, null, 1));
}
