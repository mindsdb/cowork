import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import AppTitlebar from './AppTitlebar';
import { AppHeader, AppHeaderProvider, AppHeaderScope, AppAttention, useAppHeaderSlots } from './appHeader';

const shell = (titlebar, children) => render(
  <AppHeaderProvider>
    <AppTitlebar {...titlebar} />
    {children}
  </AppHeaderProvider>,
);

// Stands in for the sidebar, which hosts the attention slot.
function AttentionHost() {
  const { setAttention } = useAppHeaderSlots();
  return <div ref={setAttention} data-testid="attention-host" />;
}

describe('AppTitlebar', () => {
  it('opens the sidebar drawer from the row only in the narrow band', () => {
    const onOpenDrawer = vi.fn();
    const { rerender } = shell({});
    expect(screen.queryByRole('button', { name: 'Open sidebar' })).toBeNull();
    rerender(
      <AppHeaderProvider>
        <AppTitlebar onOpenDrawer={onOpenDrawer} openDrawerLabel="Open sidebar" />
      </AppHeaderProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open sidebar' }));
    expect(onOpenDrawer).toHaveBeenCalledOnce();
  });

  it('portals the active view header into the row', () => {
    shell({}, (
      <main>
        <AppHeader><span>Q3 launch › Draft</span></AppHeader>
      </main>
    ));
    const row = screen.getByTestId('app-titlebar');
    expect(row).toHaveTextContent('Q3 launch › Draft');
    expect(screen.getByRole('main')).not.toHaveTextContent('Q3 launch');
  });

  it('writes only the visible workspace into the header slot', () => {
    shell({}, (
      <>
        <AppHeaderScope active={false}><AppHeader><span>hidden cowork header</span></AppHeader></AppHeaderScope>
        <AppHeaderScope active><AppHeader><span>visible code header</span></AppHeader></AppHeaderScope>
      </>
    ));
    const row = screen.getByTestId('app-titlebar');
    expect(row).toHaveTextContent('visible code header');
    expect(screen.queryByText('hidden cowork header')).toBeNull();
  });

  it('shows attention in the sidebar\'s slot regardless of workspace scope', () => {
    shell({}, (
      <>
        <AttentionHost />
        <AppHeaderScope active={false}>
          <AppAttention><button type="button">1 task needs you</button></AppAttention>
        </AppHeaderScope>
      </>
    ));
    expect(screen.getByTestId('attention-host')).toHaveTextContent('1 task needs you');
  });
});

describe('AppHeader without a titlebar', () => {
  it('renders inline, as on mobile', () => {
    render(<main><AppHeader><span>inline crumbs</span></AppHeader></main>);
    expect(screen.getByRole('main')).toHaveTextContent('inline crumbs');
  });

  it('renders the attention fallback in place', () => {
    render(<AppAttention fallback={<span>bar</span>}><span>bell</span></AppAttention>);
    expect(screen.getByText('bar')).toBeInTheDocument();
    expect(screen.queryByText('bell')).toBeNull();
  });
});
