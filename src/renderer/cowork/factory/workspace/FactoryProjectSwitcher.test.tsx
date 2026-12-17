import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FactoryProjectSwitcher, type FactoryProjectSwitcherProps } from './FactoryProjectSwitcher';

const openSettingsOf = vi.hoisted(() => ({ current: null as null | ((projectId: string) => void) }));
vi.mock('../projectSettings/FactoryProjectSettings', () => ({
  useOpenFactoryProjectSettingsIfMounted: () => openSettingsOf.current,
}));

const PROJECTS = [{ id: 'p1', name: 'general' }, { id: 'p2', name: 'auth' }];

function switcher(props: Partial<FactoryProjectSwitcherProps> = {}) {
  const all: FactoryProjectSwitcherProps = {
    projects: PROJECTS, projectId: 'p1', needs: new Map(), onPick: vi.fn(), onOpenSettings: vi.fn(), ...props,
  };
  render(<FactoryProjectSwitcher {...all} />);
  return all;
}

beforeEach(() => { openSettingsOf.current = null; });

describe("the side bar's project switcher", () => {
  it('names the open project at a glance', () => {
    switcher();
    const trigger = screen.getByRole('button', { name: 'Project: general. Switch project' });
    expect(trigger).toHaveTextContent('general');
    expect(trigger.querySelector('[data-factory-project-elsewhere]')).toBeNull();
  });

  it('lists the projects with the open one marked, and a pick of another switches to it', async () => {
    const user = userEvent.setup();
    const props = switcher();
    await user.click(screen.getByRole('button', { name: /^Project: general/ }));
    const open = screen.getByRole('menuitem', { name: /general/ });
    expect(open).toHaveAttribute('aria-current', 'true');
    expect(open).toHaveAttribute('aria-disabled', 'true');
    await user.click(screen.getByRole('menuitem', { name: /auth/ }));
    expect(props.onPick).toHaveBeenCalledExactlyOnceWith('p2');
  });

  it("shows what needs the user in another project, on its row and on the switcher, never for the open one", async () => {
    const user = userEvent.setup();
    switcher({ needs: new Map([['p1', 4], ['p2', 2]]) });
    const trigger = screen.getByRole('button', { name: 'Project: general. 2 asks wait in other projects. Switch project' });
    expect(trigger.querySelector('[data-factory-project-elsewhere]')).not.toBeNull();
    await user.click(trigger);
    expect(screen.getByLabelText('2 asks need you')).toBeVisible();
    expect(screen.queryByLabelText('4 asks need you')).toBeNull();
  });

  it("opens the open project's settings and Settings, each in one click from the menu", async () => {
    const user = userEvent.setup();
    const openProjectSettings = vi.fn();
    openSettingsOf.current = openProjectSettings;
    const props = switcher();
    await user.click(screen.getByRole('button', { name: /^Project: general/ }));
    await user.click(screen.getByRole('menuitem', { name: 'general settings' }));
    expect(openProjectSettings).toHaveBeenCalledExactlyOnceWith('p1');
    await user.click(screen.getByRole('button', { name: /^Project: general/ }));
    await user.click(screen.getByRole('menuitem', { name: 'Settings' }));
    expect(props.onOpenSettings).toHaveBeenCalledOnce();
  });

  it('leaves Project settings out where no settings provider is mounted, and while no project is open', async () => {
    const user = userEvent.setup();
    switcher();
    await user.click(screen.getByRole('button', { name: /^Project: general/ }));
    expect(screen.queryByRole('menuitem', { name: /settings$/ })).toBeNull();
    expect(screen.getByRole('menuitem', { name: 'Settings' })).toBeVisible();
  });

  it('says No project while none is open, and offers every project', async () => {
    const user = userEvent.setup();
    openSettingsOf.current = vi.fn();
    switcher({ projectId: null });
    await user.click(screen.getByRole('button', { name: 'Project: No project. Switch project' }));
    expect(screen.getByRole('menuitem', { name: /general/ })).not.toHaveAttribute('aria-current');
    expect(screen.getByRole('menuitem', { name: /auth/ })).toBeVisible();
    expect(screen.getAllByRole('menuitem')).toHaveLength(3);
  });
});
