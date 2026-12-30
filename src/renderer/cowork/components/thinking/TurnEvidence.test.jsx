// A finished turn's panel is memoised: a long chat doesn't work out every
// turn's cited set again on each frame another turn streams.
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('../../../platform/host', () => ({ host: { isWeb: false, openExternal: vi.fn() } }));
vi.mock('../../lib/webSources', async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, citedSourceNumbers: vi.fn(real.citedSourceNumbers) };
});

import { TurnEvidence } from './EvidencePanel';
import { citedSourceNumbers, parseWebSources } from '../../lib/webSources';

const web = () => parseWebSources({
  route: 'direct',
  sources: [{ n: 1, url: 'https://a.example/x', site: 'a.example', quote: 'A.' }, { n: 2, url: 'https://b.example/x', site: 'b.example', quote: 'B.' }],
});

describe('TurnEvidence', () => {
  it('works out the cited set once while its props stay the same', () => {
    const sources = web();
    const { rerender } = render(<TurnEvidence webSources={sources} content="It is so [1]." />);
    rerender(<TurnEvidence webSources={sources} content="It is so [1]." />);
    rerender(<TurnEvidence webSources={sources} content="It is so [1]." />);
    expect(citedSourceNumbers).toHaveBeenCalledTimes(1);
    rerender(<TurnEvidence webSources={sources} content="It is so [1][2]." />);
    expect(citedSourceNumbers).toHaveBeenCalledTimes(2);
  });

  it('renders nothing with neither sources nor a search under way', () => {
    const { container } = render(<TurnEvidence webSources={null} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('marks no card cited on an agent turn', () => {
    render(<TurnEvidence live webSources={{ ...web(), route: 'agent' }} content="See [1]." />);
    expect(screen.getByTestId('evidence-panel').textContent).toContain('Found so far');
    expect(screen.queryByTestId('evidence-cited')).toBeNull();
  });

  it('shows on the live turn and while a just-finished turn folds away, not on older turns', () => {
    const sources = web();
    const { rerender } = render(<TurnEvidence webSources={sources} live />);
    expect(screen.getByTestId('evidence-panel')).toBeTruthy();
    rerender(<TurnEvidence webSources={sources} justFinished />);
    expect(screen.getByTestId('evidence-panel')).toBeTruthy();
    rerender(<TurnEvidence webSources={sources} />);
    expect(screen.queryByTestId('evidence-panel')).toBeNull();
  });
});
