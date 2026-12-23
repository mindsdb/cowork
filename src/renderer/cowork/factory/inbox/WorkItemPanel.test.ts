import { createElement } from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { agent, workItemUuid } from './inboxFixtures';
import { clockSpan, CostCard } from './WorkItemPanel';

const t = ((key: string, values: { from: string; to: string }) => `${values.from} to ${values.to}`) as Parameters<typeof clockSpan>[0];
const at = (hours: number, minutes: number) => new Date(2026, 11, 7, hours, minutes).toISOString();

describe("the Time and cost card's spans", () => {
  it('writes AM or PM once when both ends share it', () => {
    expect(clockSpan(t, at(9, 14), at(9, 52), 'en-US')).toBe('9:14 to 9:52 AM');
  });

  it('keeps both when the span crosses noon', () => {
    expect(clockSpan(t, at(11, 40), at(12, 10), 'en-US')).toBe('11:40 AM to 12:10 PM');
  });

  it('keeps a locale that writes the period first as it is', () => {
    expect(clockSpan(t, at(9, 14), at(9, 52), 'ko')).toBe('오전 9:14 to 오전 9:52');
  });

  it('reads how long an agent between turns worked, never as when it stopped', () => {
    const idle = agent('b1', workItemUuid(1), { group: 'idle', state: 'idle' });
    render(createElement(CostCard, { summary: { workSeconds: 1260, usd: 0.41, rows: [{ agent: idle, work: 'stopped', workSeconds: 1260, usd: 0.41, share: 100 }] } }));
    expect(screen.getByRole('listitem')).toHaveTextContent('Worked 21 min');
  });
});
