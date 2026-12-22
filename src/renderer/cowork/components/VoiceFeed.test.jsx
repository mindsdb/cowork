import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import VoiceFeed from './VoiceFeed';
import { recentCards } from '../lib/voice/useVoiceFeed';

const card = (id, text, status, extra = {}) => ({ id, text, status, kind: 'goal', t: 1000, ...extra });

describe('VoiceFeed', () => {
  it("shows the call's goals, newest last, each with how it went; at most five", () => {
    const cards = Array.from({ length: 7 }, (_, i) => card(`c${i}`, `goal ${i}`, i === 6 ? 'failed' : 'done'));
    render(<VoiceFeed cards={cards} />);
    const items = screen.getAllByRole('listitem');
    expect(items).toHaveLength(5);
    expect(items[0]).toHaveTextContent('goal 2');
    expect(items[4]).toHaveTextContent("goal 6Didn't work");
  });
  it("names what Anton told the person, shows nothing with no cards, and a title only on its own", () => {
    const { container, rerender } = render(<VoiceFeed cards={[card('t1', 'The report is ready', 'done', { kind: 'tell' })]} agentLabel="Anton" standalone />);
    expect(screen.getByText('From Anton')).toBeInTheDocument();
    expect(screen.getByText('Voice activity')).toBeInTheDocument();
    rerender(<VoiceFeed cards={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
  it('labels who served each goal (draft.12 tiers): on screen, from the screen, or Anton', () => {
    render(<VoiceFeed cards={[card('a', 'press enter', 'done', { tier: 'act' }), card('b', 'what does it say?', 'done', { tier: 'think' }), card('c', 'make a widget', 'working', { tier: 'agent' }), card('d', 'old', 'done')]} agentLabel="Anton" />);
    const items = screen.getAllByRole('listitem');
    expect(items[0]).toHaveTextContent('press enterDone · On screen');
    expect(items[1]).toHaveTextContent('From the screen');
    expect(items[2]).toHaveTextContent('Working · With Anton');
    expect(items[3]).toHaveTextContent(/^oldDone$/);
  });
  it('keeps the recent cards for the feed with no call', () => {
    expect(recentCards([card('a', 'x', 'done', { t: 0 }), card('b', 'y', 'done', { t: 100_000 })], 150_000, 120_000).map((c) => c.id)).toEqual(['b']);
  });
});
