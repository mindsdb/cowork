// Type-level pins for api.d.ts: typecheck refuses this file if a declared
// shape drifts from what api.js and its helpers build.
import { describe, it, expect } from 'vitest';
import type { DisabledConnection } from './api';

describe('DisabledConnection', () => {
  it('names a muted database by a numeric id, the only form connectionMutes keeps', () => {
    const entry: DisabledConnection = { engine: 'postgres', name: 'Sales warehouse', datasource_id: 7, shared: true };
    expect(entry.datasource_id).toBe(7);
  });
});
