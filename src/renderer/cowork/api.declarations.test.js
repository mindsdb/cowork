// api.d.ts says every export of api.js is declared there. A .jsx caller is
// not type-checked against it, so a missing declaration breaks nothing until
// a .ts caller appears; this test holds the two files to the rule.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (name) => readFileSync(fileURLToPath(new URL(name, import.meta.url)), 'utf8');

/** The names a module exports, from its top-level `export` lines, re-exports included. */
function exportedNames(source) {
  const names = new Set();
  for (const m of source.matchAll(/^export (?:async )?(?:function\*?|const|let|class) ([A-Za-z0-9_$]+)/gm)) {
    names.add(m[1]);
  }
  for (const m of source.matchAll(/^export \{([^}]*)\}/gm)) {
    for (const name of m[1].split(',')) names.add(name.trim().split(/\s+as\s+/).pop());
  }
  names.delete('');
  return names;
}

describe('api.d.ts', () => {
  it('declares every export of api.js', () => {
    const declared = exportedNames(read('./api.d.ts'));
    const missing = [...exportedNames(read('./api.js'))].filter((name) => !declared.has(name));
    expect(missing).toEqual([]);
  });
});
