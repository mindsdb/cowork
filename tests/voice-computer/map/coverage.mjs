#!/usr/bin/env node
// computer-map.1 coverage audit (ENG-5836, the rebuild): what the map got from Accessibility, the window server,
// the Spaces API, a catalog, and what only a vision model could name, measured over maps the live harness saved
// (live.mjs --map-dump <dir>, fixture pages and the native fixture only). Prints a markdown matrix per app
// category and writes the JSON beside it.
//
//   npx tsc -p tsconfig.main.json
//   node tests/voice-computer/map/coverage.mjs --in <dir> [--out <file.json>]
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const require = createRequire(import.meta.url);
const REPO = resolve(import.meta.dirname, '../../..');
const { mapCoverage } = require(join(REPO, 'dist/main/shared/computer-map.js'));
const argv = process.argv.slice(2);
const arg = (name) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
const dir = arg('in');
if (!dir) { console.error('usage: coverage.mjs --in <dir> [--out <file.json>]'); process.exit(2); }

/** The app category of a fixture (its page or app name). */
export function categoryOf(app) {
  const a = String(app || '').toLowerCase();
  if (/slack|chat|teams|discord|messages/.test(a)) return 'chat';
  if (/mail|gmail|outlook/.test(a)) return 'mail';
  if (/calendar/.test(a)) return 'calendar';
  if (/docs|word|pages|notes/.test(a)) return 'documents';
  if (/sheets|excel|numbers|ledger/.test(a)) return 'spreadsheets';
  if (/slides|keynote|powerpoint/.test(a)) return 'slides';
  if (/search|chrome|browser|safari/.test(a)) return 'browser';
  if (/terminal/.test(a)) return 'terminal';
  return 'other';
}

const totals = new Map();
let maps = 0;
let errors = 0;
for (const f of readdirSync(dir).filter((x) => x.endsWith('.json'))) {
  const d = JSON.parse(readFileSync(join(dir, f), 'utf8'));
  if (!d.map) { errors += 1; continue; }
  maps += 1;
  // A fixture page's case id names its app (APP-SLACK-03); the owner sets are the chat fixture, N6 the native one.
  const id = String(d.case || '');
  const cat = categoryOf(/^APP-/.test(id) ? id.split('-')[1] : /^N6/.test(id) && d.app !== 'Slack' ? 'ledger' : d.app);
  for (const r of mapCoverage(d.map)) {
    const key = `${cat}\u0000${r.field}\u0000${r.source}`;
    const t = totals.get(key) || { category: cat, field: r.field, source: r.source, have: 0, of: 0, maps: 0 };
    t.have += r.have; t.of += r.of; t.maps += 1;
    totals.set(key, t);
  }
}
const rows = [...totals.values()].sort((a, b) => a.category.localeCompare(b.category) || a.field.localeCompare(b.field) || a.source.localeCompare(b.source));
const pct = (r) => (r.of ? `${Math.round((100 * r.have) / r.of)}%` : 'n/a');
console.log(`computer-map.1 coverage: ${maps} maps${errors ? `, ${errors} reads failed` : ''}\n`);
console.log('| category | field | source | have | of | share |');
console.log('|---|---|---|---:|---:|---:|');
for (const r of rows) console.log(`| ${r.category} | ${r.field} | ${r.source} | ${r.have} | ${r.of} | ${pct(r)} |`);
const out = arg('out');
if (out) writeFileSync(out, JSON.stringify({ version: 'computer-map.1', maps, errors, rows }, null, 1));
