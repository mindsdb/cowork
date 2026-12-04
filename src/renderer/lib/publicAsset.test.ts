import { describe, it, expect } from 'vitest';
import { publicAsset } from './publicAsset';

describe('publicAsset', () => {
  it('roots a logo at the web base, so a nested route still finds it', () => {
    expect(publicAsset('logos/slack.svg', '/')).toBe('/logos/slack.svg');
  });

  it('keeps it relative to index.html on desktop', () => {
    expect(publicAsset('logos/slack.svg', './')).toBe('./logos/slack.svg');
  });

  it('leaves absolute and remote URLs alone', () => {
    expect(publicAsset('/logos/slack.svg', './')).toBe('/logos/slack.svg');
    expect(publicAsset('https://cdn.example.com/x.svg', '/')).toBe('https://cdn.example.com/x.svg');
    expect(publicAsset('data:image/svg+xml;base64,AA', '/')).toBe('data:image/svg+xml;base64,AA');
  });
});
