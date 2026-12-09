import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { PageHeader } from './PageHeader';

describe('collection/PageHeader', () => {
  it('title shape renders an h1 + subtitle and no breadcrumb links', () => {
    render(<PageHeader title="Projects" subtitle="All your workspaces" />);
    expect(screen.getByRole('heading', { level: 1, name: 'Projects' })).toBeInTheDocument();
    expect(screen.getByText('All your workspaces')).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('trail shape renders crumb links + the current leaf, and no h1', () => {
    const onClick = vi.fn();
    render(<PageHeader crumbs={[{ label: 'Scheduled Tasks', onClick }]} current="Daily digest" />);
    const link = screen.getByRole('button', { name: 'Scheduled Tasks' });
    link.click();
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Daily digest')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
  });

  it('trail with a title puts the ancestors above an h1 and the actions beside it', () => {
    render(
      <PageHeader
        crumbs={[{ label: 'Scheduled Tasks', onClick: () => {} }]}
        title="Daily digest"
        subtitle="Every day at 9:00 AM"
        actions={<button>Run now</button>}
      />,
    );
    expect(screen.getByRole('navigation', { name: 'Breadcrumb' })).toHaveTextContent('Scheduled Tasks');
    expect(screen.getByRole('navigation', { name: 'Breadcrumb' })).not.toHaveTextContent('Daily digest');
    expect(screen.getByRole('heading', { level: 1, name: 'Daily digest' })).toBeInTheDocument();
    expect(screen.getByText('Every day at 9:00 AM')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Run now' })).toBeInTheDocument();
  });

  it('trail with a title puts the kicker on its own row between the trail and the h1, outside the heading', () => {
    render(
      <PageHeader
        crumbs={[{ label: 'Library', onClick: () => {} }]}
        title="Login flake"
        kicker={<span>Finding</span>}
      />,
    );
    const kicker = screen.getByText('Finding');
    const heading = screen.getByRole('heading', { level: 1, name: 'Login flake' });
    const nav = screen.getByRole('navigation', { name: 'Breadcrumb' });
    expect(heading).not.toContainElement(kicker);
    expect(nav).not.toContainElement(kicker);
    expect(nav.compareDocumentPosition(kicker) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(kicker.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('trail with a title and no kicker draws no kicker row', () => {
    const { container } = render(<PageHeader crumbs={[{ label: 'Library' }]} title="Login flake" />);
    const header = container.querySelector('header');
    expect(header?.children).toHaveLength(2);
  });

  it('back shape renders a "← label" link that invokes onBack', () => {
    const onBack = vi.fn();
    render(<PageHeader onBack={onBack} backLabel="Skills" current="My skill" />);
    screen.getByRole('button', { name: '← Skills' }).click();
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  // ENG-3998: a `max-w-[64ch]` cap broke every description after ~64
  // characters, short of the column edge. The column (beside the actions, or
  // the full page) is the only width bound; happy-dom has no layout, so guard
  // against any cap on the paragraph itself.
  it('title shape lets a long description fill its column', () => {
    const subtitle =
      'Run a prompt on a schedule. Each run starts a fresh task, so you can review what happened on every occurrence.';
    render(<PageHeader title="Scheduled Tasks" subtitle={subtitle} actions={<button>Schedule task</button>} />);
    const p = screen.getByText(subtitle);
    expect(p.className).not.toMatch(/(^|\s)max-w-/);
    expect(p.style.maxWidth).toBe('');
  });

  it('renders the actions slot in both shapes', () => {
    render(<PageHeader title="Tasks" actions={<button>New task</button>} />);
    expect(screen.getByRole('button', { name: 'New task' })).toBeInTheDocument();
  });

  // The trail header floats above the body with no divider. Guard against a
  // border creeping back in: preflight is disabled, so any `border-solid`
  // without a `border-0` reset would leave the other three sides at the UA's
  // default `medium` width and draw a full box (the old ENG-1038 bug).
  it('trail shape renders no border', () => {
    const { container } = render(
      <PageHeader crumbs={[{ label: 'Scheduled Tasks', onClick: () => {} }]} current="test" />,
    );
    const header = container.querySelector('header')!;
    expect(header.className).not.toContain('border');
  });
});
