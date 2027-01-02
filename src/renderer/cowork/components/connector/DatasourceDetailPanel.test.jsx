import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import DatasourceDetailPanel from './DatasourceDetailPanel';

/* The drawer fills the window's right edge, where Linux
   draws the window's own buttons. Its header starts below them. */
it("starts its header below the window's own buttons", () => {
  render(<DatasourceDetailPanel connection={{ name: 'Orders', engine: 'postgres', status: 'connected' }} onClose={() => {}} />);
  expect(screen.getByRole('dialog', { name: /Orders/ })).toHaveClass('inset-y-0', 'right-0', 'pt-[var(--window-controls-height)]');
});
