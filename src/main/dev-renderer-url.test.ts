import { describe, expect, it } from 'vitest';
import { devRendererUrl } from './dev-renderer-url';

describe('devRendererUrl', () => {
  it('is Vite on 5173 by default', () => {
    expect(devRendererUrl({})).toEqual({ url: 'http://localhost:5173', port: '5173' });
  });

  it("follows VITE_RENDERER_PORT, so a second checkout loads its own Vite and not another's on 5173", () => {
    expect(devRendererUrl({ VITE_RENDERER_PORT: '5193' })).toEqual({ url: 'http://localhost:5193', port: '5193' });
  });

  it('takes VITE_RENDERER_URL as given', () => {
    expect(devRendererUrl({ VITE_RENDERER_URL: 'http://127.0.0.1:6000', VITE_RENDERER_PORT: '6000' }))
      .toEqual({ url: 'http://127.0.0.1:6000', port: '6000' });
  });
});
