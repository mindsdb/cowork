// App hands the gallery's wiring to its hook and to HomeView through
// homeGalleryWiring.js, which the gallery tests use. A source guard checks App
// still does, in the spirit of App.homePrefill.test.js.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const APP = readFileSync(resolve(__dirname, 'App.jsx'), 'utf-8');

describe('App wires the gallery to Home through homeGalleryWiring', () => {
  it('passes the page state, the phone width included, to the gallery hook', () => {
    expect(APP).toMatch(/\.\.\.homeGalleryInputs\(\{\s*route,\s*workspaceMode:\s*effectiveWorkspaceMode,\s*isMobile\s*\}\)/);
  });

  it('spreads the gallery props into HomeView', () => {
    const start = APP.indexOf('<HomeView');
    expect(APP.slice(start, APP.indexOf('/>', start))).toContain('{...homeGalleryProps(gallery)}');
  });
});
