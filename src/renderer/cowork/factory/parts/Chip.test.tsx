import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { GitPullRequest } from 'lucide-react';
import { describe, expect, it } from 'vitest';
import { badgeVariants } from '../../components/ui/Badge';
import { AccessChip, AttentionChip, Chip, PropertyChip, UltracodeChip } from './Chip';

const FULL_ACCESS_TIP = 'Runs commands and edits files without asking you';

/* The box's own border, fill and ink, which a tint replaces. */
const PLAIN = ['border-line-2', 'bg-transparent', 'text-ink-2'];

function expectTint(chip: HTMLElement, ...tint: string[]) {
  expect(chip).toHaveClass(...tint);
  for (const name of PLAIN) expect(chip).not.toHaveClass(name);
}

describe('Chip', () => {
  it("draws Badge's chip, with its lead before its value", () => {
    render(<Chip lead={<i data-testid="lead" />}>High</Chip>);
    const chip = screen.getByText('High');
    expect(chip).toHaveClass('factory-chip', ...badgeVariants({ shape: 'chip' }).split(' '));
    expect(chip.firstElementChild).toContainElement(screen.getByTestId('lead'));
  });
});

describe('PropertyChip', () => {
  it('shows its icon in the muted ink before its value', () => {
    const { container } = render(<PropertyChip icon={GitPullRequest}>PR #812</PropertyChip>);
    const chip = screen.getByText('PR #812');
    expect(chip).toHaveClass('factory-chip');
    expect(container.querySelector('svg')).toHaveClass('factory-chip__icon');
  });
});

describe('AttentionChip', () => {
  it('shows nothing with no open ask', () => {
    const { container } = render(<AttentionChip count={0} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('counts the open asks in amber', () => {
    const { rerender } = render(<AttentionChip count={2} />);
    expectTint(screen.getByText('2 asks'), 'text-warning-text',
      'border-[color-mix(in_srgb,var(--warning)_35%,transparent)]', 'bg-[color-mix(in_srgb,var(--warning)_8%,transparent)]');
    rerender(<AttentionChip count={1} />);
    expect(screen.getByText('1 ask')).toBeInTheDocument();
  });
});

describe('UltracodeChip', () => {
  it('shows on a Claude Code agent with Ultracode on', () => {
    render(<UltracodeChip harness="claude_code" on />);
    expectTint(screen.getByText('Ultracode'), 'text-[color:var(--factory-ultracode-ink)]',
      'border-[color-mix(in_srgb,var(--accent)_30%,transparent)]', 'bg-[color-mix(in_srgb,var(--accent)_10%,transparent)]');
  });

  it.each([
    ['codex_engine', true], ['codex_tab', true], ['anton', true], ['claude_code', false],
  ] as const)('shows nothing for %s with Ultracode %s', (harness, on) => {
    const { container } = render(<UltracodeChip harness={harness} on={on} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('AccessChip', () => {
  it("names a Codex engine agent's mode beside a shield", () => {
    const { container } = render(<AccessChip harness="codex_engine" mode="full_access" />);
    expect(screen.getByText('Full access')).toHaveClass('factory-chip');
    expect(container.querySelector('svg')).toHaveClass('factory-chip__icon');
  });

  it.each([
    ['anton', 'full_access'], ['claude_code', 'full_access'], ['codex_tab', 'full_access'],
    ['codex_engine', null], ['codex_engine', 'acceptEdits'],
  ] as const)('shows nothing for %s with mode %s', (harness, mode) => {
    const { container } = render(<AccessChip harness={harness} mode={mode} />);
    expect(container).toBeEmptyDOMElement();
  });

  /* The tip's bubble, apart from the chip's visually hidden copy of its words. */
  const bubble = () => screen.queryAllByText(FULL_ACCESS_TIP).find(element => !element.hidden);

  it('shows the Full access tip on hover', async () => {
    render(<AccessChip harness="codex_engine" mode="full_access" />);
    expect(bubble()).toBeUndefined();
    await userEvent.hover(screen.getByText('Full access'));
    await waitFor(() => expect(bubble()).toBeInTheDocument());
  });

  it('shows the Full access tip when the keyboard reaches it', async () => {
    render(<AccessChip harness="codex_engine" mode="full_access" />);
    await userEvent.tab();
    expect(screen.getByText('Full access')).toHaveFocus();
    expect(screen.getByText('Full access')).toHaveClass('cursor-default', 'focus-visible:[outline:2px_solid_var(--accent)]', 'hover:border-[color:var(--factory-line-hover)]');
    await waitFor(() => expect(bubble()).toBeInTheDocument());
  });

  it('gives a screen reader the Full access tip as the chip\'s description, and not as its content too', () => {
    render(<AccessChip harness="codex_engine" mode="full_access" />);
    expect(screen.getByText('Full access')).toHaveAccessibleDescription(FULL_ACCESS_TIP);
    expect(screen.getByText(FULL_ACCESS_TIP)).not.toBeVisible();
  });

  it('keeps any other mode out of the tab order, with no tip', async () => {
    render(<AccessChip harness="codex_engine" mode="workspace" />);
    const chip = screen.getByText('Approve for me');
    expect(chip).not.toHaveAttribute('tabindex');
    expect(chip).not.toHaveClass('cursor-default');
    await userEvent.hover(chip);
    expect(screen.queryByText(FULL_ACCESS_TIP)).toBeNull();
  });
});
