import { describe, it, expect } from 'vitest';
import { navBrand } from './sidebarBrand';

describe('navBrand', () => {
  it('marks only the stock product for the stock mark', () => {
    expect(navBrand(null, null)).toEqual({ wordmark: 'MindsHub', logo: null, stockMark: true });
    expect(navBrand('Lumen Labs', null).stockMark).toBe(false);
    expect(navBrand(null, 'data:image/png;base64,abc').stockMark).toBe(false);
  });
});
