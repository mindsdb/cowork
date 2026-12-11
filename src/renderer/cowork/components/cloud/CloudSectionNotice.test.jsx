import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

const store = vi.hoisted(() => ({ refreshCloud: vi.fn(async () => ({})), signInToCloud: vi.fn(async () => ({})) }));
vi.mock('../../lib/cloudAvailability', () => store);

import CloudSectionNotice from './CloudSectionNotice';
import CloudBadge from './CloudBadge';

describe('cloud section states (ENG-4938)', () => {
  it('offers sign-in when signed out, never "session expired"', () => {
    render(<CloudSectionNotice state="signedOut" />);
    expect(screen.getByText('Sign in to see your cloud')).toBeInTheDocument();
    expect(screen.queryByText(/session expired/i)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(store.signInToCloud).toHaveBeenCalled();
  });

  it("says the cloud can't be reached, and tries again", () => {
    render(<CloudSectionNotice state="unreachable" />);
    expect(screen.getByText("Can't reach MindsHub cloud right now")).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(store.refreshCloud).toHaveBeenCalled();
  });

  it('says nothing with no cloud or a ready one', () => {
    const { container: a } = render(<CloudSectionNotice state="unavailable" />);
    expect(a).toBeEmptyDOMElement();
    const { container: b } = render(<CloudSectionNotice state="ready" />);
    expect(b).toBeEmptyDOMElement();
  });

  it('labels cloud things "Cloud"', () => {
    render(<CloudBadge />);
    expect(screen.getByText('Cloud')).toBeInTheDocument();
  });
});
