import { expect, it } from 'vitest';
import { STEP_ICONS } from './stepIcons';

// Every `icon:` value lib/responseStreamAdapter.js and the browser steps emit.
// One the map lacks falls back to the sparkle, which looks like a chosen glyph
// and hides the gap. Code Mode's names are checked by the compiler.
it.each(['code', 'compact', 'cube', 'doc', 'globe', 'image', 'link', 'memory', 'note', 'question'])('maps the %s step icon', (name) => {
  expect(STEP_ICONS).toHaveProperty(name);
});
