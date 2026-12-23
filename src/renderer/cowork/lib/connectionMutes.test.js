import { describe, it, expect } from 'vitest';
import { connectionMuteKey, matchesConnectionEntry, normalizeComposerDisabledConnections, toggleConnectionMute } from './connectionMutes';

const GMAIL = { engine: 'gmail', name: 'mail' };
const SLACK = { engine: 'slack', name: 'team' };

describe('normalizeComposerDisabledConnections', () => {
  it('reads a missing list as no mutes', () => {
    expect(normalizeComposerDisabledConnections(undefined)).toEqual([]);
  });

  it('trims entries and drops incomplete ones', () => {
    expect(normalizeComposerDisabledConnections([
      { engine: ' gmail ', name: 'mail ' },
      { engine: 'slack' },
    ])).toEqual([GMAIL]);
  });
});

describe('connectionMuteKey', () => {
  it('matches a connection whatever the engine case and surrounding spaces', () => {
    expect(connectionMuteKey(' GMail ', 'mail ')).toBe(connectionMuteKey('gmail', 'mail'));
    expect(connectionMuteKey('gmail', 'Mail')).not.toBe(connectionMuteKey('gmail', 'mail'));
  });
});

describe('toggleConnectionMute', () => {
  it('mutes a connection once', () => {
    const muted = toggleConnectionMute([SLACK], GMAIL, false);
    expect(muted).toEqual([SLACK, GMAIL]);
    expect(toggleConnectionMute(muted, GMAIL, false)).toBe(muted);
  });

  it('unmutes a connection, matching the engine case-insensitively', () => {
    expect(toggleConnectionMute([GMAIL, SLACK], { engine: 'GMAIL', name: 'mail' }, true)).toEqual([SLACK]);
  });

  it('returns the same list when nothing changes, so a setter can skip the render', () => {
    const list = [SLACK];
    expect(toggleConnectionMute(list, GMAIL, true)).toBe(list);
    expect(toggleConnectionMute(list, { engine: '', name: 'x' }, false)).toBe(list);
  });

  it('starts a chat record with no mutes field from an empty list', () => {
    expect(toggleConnectionMute(undefined, GMAIL, false)).toEqual([GMAIL]);
    expect(toggleConnectionMute(undefined, GMAIL, true)).toEqual([]);
  });
});

describe('a database shared with you, beside your own of the same name', () => {
  const own = { engine: 'postgres', name: 'Sales', datasourceId: 80, status: 'connected' };
  const shared = { engine: 'postgres', name: 'Sales', datasourceId: 69, sharedWithYou: true, status: 'connected' };

  it('is muted by its id, marked shared, and leaves your own in use', () => {
    const mutes = toggleConnectionMute([], shared, false);

    expect(mutes).toEqual([{ engine: 'postgres', name: 'Sales', datasource_id: 69, shared: true }]);
    expect(matchesConnectionEntry(mutes[0], shared)).toBe(true);
    expect(matchesConnectionEntry(mutes[0], own)).toBe(false);
  });

  it('is not muted by muting your own', () => {
    const mutes = toggleConnectionMute([], own, false);

    expect(mutes).toEqual([{ engine: 'postgres', name: 'Sales' }]);
    expect(matchesConnectionEntry(mutes[0], shared)).toBe(false);
  });

  it('is given back on its own', () => {
    const both = toggleConnectionMute(toggleConnectionMute([], own, false), shared, false);

    expect(toggleConnectionMute(both, shared, true)).toEqual([{ engine: 'postgres', name: 'Sales' }]);
  });

  it('keeps its id and mark through a save and a reload, and drops a mark with no id', () => {
    expect(normalizeComposerDisabledConnections([
      { engine: 'postgres', name: 'Sales', datasource_id: 69, shared: true },
      { engine: 'postgres', name: 'Other', shared: true },
      { engine: 'postgres', name: 'Mine', datasource_id: 80, shared: false },
    ])).toEqual([
      { engine: 'postgres', name: 'Sales', datasource_id: 69, shared: true },
      { engine: 'postgres', name: 'Mine', datasource_id: 80 },
    ]);
  });
});
