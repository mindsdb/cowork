import { render } from '@testing-library/react';
import { expect, it } from 'vitest';
import { TEXT_SLOT, withTextSlot } from './textSlot';

it('draws the value where the slot sits, in any word order', () => {
  const { container, rerender } = render(<p>{withTextSlot(`${TEXT_SLOT} is still running.`, <code>sleep</code>)}</p>);
  expect(container.innerHTML).toBe('<p><code>sleep</code> is still running.</p>');
  rerender(<p>{withTextSlot(`このタブでは ${TEXT_SLOT} がまだ実行中です。`, <code>sleep</code>)}</p>);
  expect(container.innerHTML).toBe('<p>このタブでは <code>sleep</code> がまだ実行中です。</p>');
  rerender(<p>{withTextSlot('No slot here.', <code>sleep</code>)}</p>);
  expect(container.innerHTML).toBe('<p>No slot here.<code>sleep</code></p>');
});
