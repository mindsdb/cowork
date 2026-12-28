import { useLayoutEffect } from 'react';
import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { useLiveAnnouncement } from './useLiveAnnouncement';

it('mounts an empty live region before announcing, updating and clearing text', () => {
  const commits: string[] = [];
  function Probe({ message }: { message: string }) {
    const announcement = useLiveAnnouncement(message);
    useLayoutEffect(() => {
      commits.push(screen.getByRole('status').textContent ?? '');
    });
    return <div role="status">{announcement}</div>;
  }

  const { rerender } = render(<Probe message="First" />);
  expect(commits[0]).toBe('');
  const live = screen.getByRole('status');
  expect(live).toHaveTextContent('First');
  rerender(<Probe message="Second" />);
  expect(live).toHaveTextContent('Second');
  rerender(<Probe message="" />);
  expect(live).toBeEmptyDOMElement();
});
