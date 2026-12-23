import { afterEach, describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { WelcomeLoading } from './WelcomeLoading';

vi.mock('./cowork/components/ui/OrbitMorph', () => ({ default: () => null }));

const mountAt = (now: number, props: Partial<Parameters<typeof WelcomeLoading>[0]> = {}) => {
  vi.spyOn(performance, 'now').mockReturnValue(now);
  const { container } = render(<WelcomeLoading phase="starting" {...props} />);
  return container.querySelector<HTMLElement>('.launch')!;
};

describe('WelcomeLoading', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('names the boot step under an indeterminate bar', () => {
    mountAt(0);
    expect(screen.getByRole('status')).toHaveTextContent('Starting the engine…');
    expect(screen.getByRole('progressbar')).not.toHaveAttribute('aria-valuenow');
  });

  it('holds back its fade-in until the launch has run past the show delay', () => {
    const veil = mountAt(150);
    expect(veil.dataset.state).toBe('entering');
    expect(veil.style.animationDelay).toBe('250ms');
  });

  it('shows at once when mounted after the delay, so a remount does not blink', () => {
    const veil = mountAt(2000);
    expect(veil.dataset.state).toBeUndefined();
    expect(veil.style.animationDelay).toBe('');
  });

  it('fades out when leaving, without the show delay', () => {
    const veil = mountAt(150, { leaving: true });
    expect(veil.dataset.state).toBe('leaving');
    expect(veil.style.animationDelay).toBe('');
  });
});
