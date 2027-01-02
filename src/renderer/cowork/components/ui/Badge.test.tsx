import { createRef } from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Badge, badgeVariants } from './Badge';

describe('Badge', () => {
  it('renders the label text', () => {
    render(<Badge>Active</Badge>);
    expect(screen.getByText('Active')).toBeInTheDocument();
  });

  it('defaults to the default variant + md size', () => {
    render(<Badge>Plain</Badge>);
    const el = screen.getByText('Plain');
    expect(el.className).toContain('bg-surface-2');
    expect(el.className).toContain('h-[22px]');
  });

  it('applies the expected foreground, background, and border classes for each variant', () => {
    const expectedClasses = {
      default: ['border-line', 'bg-surface-2', 'text-ink-2'],
      accent: [
        'border-[color-mix(in_srgb,var(--accent)_30%,transparent)]',
        'bg-accent-bg',
        'text-accent',
      ],
      success: ['border-success-border', 'bg-success-bg', 'text-success-text'],
      warning: ['border-warning-border', 'bg-warning-bg', 'text-warning'],
      danger: ['border-danger-border', 'bg-danger-bg', 'text-danger'],
      muted: ['border-transparent', 'bg-surface-2', 'text-ink-3'],
      inverse: [
        'border-[rgba(255,255,255,0.2)]',
        'bg-[rgba(255,255,255,0.16)]',
        'text-[rgba(255,255,255,0.86)]',
      ],
    } as const;

    for (const variant of Object.keys(expectedClasses) as Array<keyof typeof expectedClasses>) {
      const expected = expectedClasses[variant];
      const { unmount } = render(<Badge variant={variant}>{variant}</Badge>);
      expect(screen.getByText(variant).className.split(/\s+/)).toEqual(
        expect.arrayContaining([...expected]),
      );
      unmount();
    }
  });

  it('renders a leading dot when dot is set, and omits it otherwise', () => {
    const { container: withDot } = render(<Badge dot>Shared</Badge>);
    expect(withDot.querySelector('.rounded-full.bg-current')).not.toBeNull();

    const { container: withoutDot } = render(<Badge>Shared</Badge>);
    expect(withoutDot.querySelector('.rounded-full.bg-current')).toBeNull();
  });

  it('renders a leading icon when provided', () => {
    render(<Badge icon={<svg data-testid="icon" />}>Public</Badge>);
    expect(screen.getByTestId('icon')).toBeInTheDocument();
  });

  it('merges a caller className without dropping the variant classes', () => {
    render(<Badge variant="success" className="min-w-[22px]">3</Badge>);
    const el = screen.getByText('3');
    expect(el.className).toContain('min-w-[22px]');
    expect(el.className).toContain('text-success-text');
  });

  it('forwards rest props like title', () => {
    render(<Badge title="Public">Public</Badge>);
    expect(screen.getByText('Public')).toHaveAttribute('title', 'Public');
  });

  /* cn() drops leading-none beside a font size, so the span never has it. */
  it('draws the pill with exactly these classes by default', () => {
    const pill = 'inline-flex items-center gap-1 rounded-full border font-body font-medium whitespace-nowrap '
      + 'border-line bg-surface-2 text-ink-2 h-[22px] px-2 text-xs';
    render(<><Badge>Plain</Badge><Badge shape="pill">Named</Badge></>);
    expect(screen.getByText('Plain').className).toBe(pill);
    expect(screen.getByText('Named').className).toBe(pill);
    expect(badgeVariants()).toBe(pill.replace('font-body', 'font-body leading-none'));
  });
});

describe("Badge's chip shape", () => {
  it('draws a 22px box with a line and no fill', () => {
    render(<Badge shape="chip">PR #812</Badge>);
    expect(screen.getByText('PR #812')).toHaveClass(
      'h-[22px]', 'px-[8px]', 'gap-[5px]', 'rounded-[6px]', 'border', 'border-solid', 'border-line-2', 'bg-transparent', 'text-ink-2', 'text-[12px]',
    );
  });

  it("takes none of the pill's classes, and inherits its font, weight and line height", () => {
    render(<Badge shape="chip">PR #812</Badge>);
    const classes = screen.getByText('PR #812').className.split(' ');
    for (const name of ['rounded-full', 'border-line', 'bg-surface-2', 'text-xs']) expect(classes).not.toContain(name);
    expect(classes.filter(name => /^(font|leading)-/.test(name))).toEqual([]);
  });

  /* A replaced class is dropped, so the tint holds in either order of the CSS. */
  it("lets a caller's tint replace its border, fill and ink", () => {
    render(<Badge shape="chip" className="border-danger-border bg-danger-bg text-[color:var(--danger)]">Late</Badge>);
    const classes = screen.getByText('Late').className.split(' ');
    expect(classes).toEqual(expect.arrayContaining(['border-danger-border', 'bg-danger-bg', 'text-[color:var(--danger)]', 'text-[12px]']));
    for (const name of ['border-line-2', 'bg-transparent', 'text-ink-2']) expect(classes).not.toContain(name);
  });

  it("passes a ref and the span's own props through, so a tooltip can make it its trigger", () => {
    const ref = createRef<HTMLSpanElement>();
    render(<Badge shape="chip" ref={ref} tabIndex={0} aria-describedby="tip">Full access</Badge>);
    const chip = screen.getByText('Full access');
    expect(ref.current).toBe(chip);
    expect(chip).toHaveAttribute('tabindex', '0');
    expect(chip).toHaveAttribute('aria-describedby', 'tip');
  });
});
