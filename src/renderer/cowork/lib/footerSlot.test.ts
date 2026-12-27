import { describe, expect, it } from 'vitest';
import { footerSlot } from './footerSlot';

const ready = (tone: string) => ({ state: 'ready', tone });

describe('footerSlot', () => {
  it.each([
    ['usage while nothing else needs saying', ready('ok'), null, { kind: 'usage', tone: 'quiet' }],
    ['an update over usage that is fine', ready('ok'), { tone: 'ready' }, { kind: 'update', tone: 'ready' }],
    ['low usage over an update', ready('warn'), { tone: 'ready' }, { kind: 'usage', tone: 'warn' }],
    ['used-up usage over a failed update', ready('danger'), { tone: 'error' }, { kind: 'usage', tone: 'danger' }],
    ['an update being installed, quietly', ready('ok'), { tone: 'progress' }, { kind: 'update', tone: 'quiet' }],
    ['a failed update as a warning', ready('quiet'), { tone: 'error' }, { kind: 'update', tone: 'warn' }],
    ['an update while usage loads', { state: 'loading' }, { tone: 'ready' }, { kind: 'update', tone: 'ready' }],
    ['nothing for usage that failed to load', { state: 'error' }, null, null],
    ['nothing with no usage and no update', null, null, null],
  ] as const)('shows %s', (_, gauge, banner, expected) => {
    expect(footerSlot(gauge, banner)).toEqual(expected);
  });
});
