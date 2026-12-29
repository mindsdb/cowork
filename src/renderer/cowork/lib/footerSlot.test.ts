import { describe, expect, it } from 'vitest';
import { footerSlot } from './footerSlot';

const ready = (tone: string) => ({ state: 'ready', tone });

describe('footerSlot', () => {
  it.each([
    ['usage while nothing else needs saying', ready('ok'), null, { kind: 'usage', tone: 'quiet' }],
    ['an update over usage that is fine', ready('ok'), { tone: 'ready' }, { kind: 'update', tone: 'ready' }],
    ['low usage over an update', ready('warn'), { tone: 'ready' }, { kind: 'usage', tone: 'warn' }],
    ['nothing for usage that failed to load', { state: 'error' }, null, null],
  ] as const)('shows %s', (_, gauge, banner, expected) => {
    expect(footerSlot(gauge, banner)).toEqual(expected);
  });
});
