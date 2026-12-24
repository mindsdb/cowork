// The appearance panel: tiles and the theme they select, the controls that make
// a Custom theme, Save and Delete for saved themes, and read-only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('./docApi');

import AppearancePanel from './AppearancePanel';
import * as api from './docApi';
import { resetDocThemesForTests } from './docThemesStore';

const DARK = { name: 'Dark', font: 'inter', text: '#e6e6e6', background: '#1e1f22', pageWidth: 760, tabs: 'left' };
const OCEAN_THEME = { name: 'Ocean', font: 'sans', text: '#dff6ff', background: '#0b3954', pageWidth: 1000, tabs: 'top' };
// As the server sends it (DocThemeResponse); the panel ignores createdAt.
const OCEAN = { id: 'th_1', ...OCEAN_THEME, createdAt: '2026-12-14T10:00:00Z' };

const isDisabled = (el) => el.disabled || el.getAttribute('aria-disabled') === 'true' || el.hasAttribute('data-disabled');
const tiles = () => within(screen.getByRole('group', { name: 'Theme' }));

function setup(props = {}) {
  const handlers = {
    onApply: vi.fn(async () => {}),
    onPreview: vi.fn(),
    onError: vi.fn(),
    autoColours: vi.fn(() => ({ text: '#0e0f10', background: '#ffffff' })),
  };
  const view = render(<AppearancePanel theme={undefined} {...handlers} {...props} />);
  const rerender = (next) => view.rerender(<AppearancePanel theme={undefined} {...handlers} {...props} {...next} />);
  return { ...view, ...handlers, rerender };
}

beforeEach(() => {
  resetDocThemesForTests();
  api.resetDocApi();
  api.fetchDocThemes.mockResolvedValue([OCEAN]);
});

describe('the tiles', () => {
  it('select Default for a doc without a theme, then the tile alike in name and every value', async () => {
    const { rerender } = setup();
    expect(await tiles().findByRole('button', { name: 'Ocean' })).toHaveAttribute('aria-pressed', 'false');
    expect(tiles().getByRole('button', { name: 'Default' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText('Theme name')).toHaveValue('Default');
    expect(screen.getByLabelText('Theme name')).toBeDisabled();
    rerender({ theme: OCEAN_THEME });
    expect(tiles().getByRole('button', { name: 'Ocean' })).toHaveAttribute('aria-pressed', 'true');
    rerender({ theme: { ...DARK, pageWidth: 1000 } });
    expect(tiles().getAllByRole('button').filter((b) => b.getAttribute('aria-pressed') === 'true')).toEqual([]);
  });

  it('send their theme, and Default sends none', async () => {
    const user = userEvent.setup();
    const { onApply } = setup({ theme: DARK });
    await user.click(await tiles().findByRole('button', { name: 'Ocean' }));
    expect(onApply).toHaveBeenLastCalledWith(OCEAN_THEME);
    await user.click(tiles().getByRole('button', { name: 'Default' }));
    expect(onApply).toHaveBeenLastCalledWith(null);
  });

  it('send nothing for the tile already selected', async () => {
    const user = userEvent.setup();
    const { onApply } = setup({ theme: DARK });
    await user.click(await tiles().findByRole('button', { name: 'Dark' }));
    expect(onApply).not.toHaveBeenCalled();
  });

  it('show only the built-in themes, and Save stays off, when the list fails to load', async () => {
    api.fetchDocThemes.mockRejectedValue(new Error('down'));
    const user = userEvent.setup();
    setup({ theme: { ...DARK, name: 'Custom' } });
    await waitFor(() => expect(api.fetchDocThemes).toHaveBeenCalled());
    await act(async () => {});
    expect(tiles().getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['Default', 'Light', 'Dark']);
    await user.type(screen.getByLabelText('Theme name'), 'Night');
    expect(screen.getByRole('button', { name: 'Save theme' })).toBeDisabled();
  });
});

describe('the controls', () => {
  it('make a Custom theme from a tile, its name left to the Name field', async () => {
    const user = userEvent.setup();
    const { onApply, rerender } = setup({ theme: DARK });
    await user.click(screen.getByRole('button', { name: 'Mono' }));
    expect(onApply).toHaveBeenLastCalledWith({ ...DARK, font: 'mono', name: 'Custom' });
    rerender({ theme: { ...DARK, font: 'mono', name: 'Custom' } });
    const name = screen.getByLabelText('Theme name');
    expect(name).toHaveValue('');
    expect(name).toHaveAttribute('placeholder', 'Custom theme');
    expect(name).toBeEnabled();
    expect(screen.queryByText('Custom')).toBeNull();
  });

  it('keep the name of an unsaved theme, and send the width and tab position', async () => {
    const user = userEvent.setup();
    const sea = { ...DARK, name: 'Sea', pageWidth: 900 };
    const { onApply } = setup({ theme: sea });
    expect(screen.getByLabelText('Theme name')).toHaveValue('Sea');
    for (const width of ['Narrow', 'Normal', 'Wide', 'Full']) {
      expect(screen.getByRole('button', { name: width })).toHaveAttribute('aria-pressed', 'false');
    }
    await user.click(screen.getByRole('button', { name: 'Full' }));
    expect(onApply).toHaveBeenLastCalledWith({ ...sea, pageWidth: 0 });
    await user.click(screen.getByRole('button', { name: 'Top' }));
    expect(onApply).toHaveBeenLastCalledWith({ ...sea, tabs: 'top' });
  });

  it('show Auto colours, and fill the other colour from the page when one is picked', () => {
    const { onApply, autoColours } = setup();
    expect(screen.getAllByText('Auto')).toHaveLength(2);
    fireEvent.change(screen.getByLabelText('Background'), { target: { value: '#222222' } });
    expect(autoColours).toHaveBeenCalled();
    expect(onApply).toHaveBeenCalledWith({
      name: 'Custom', font: 'inter', text: '#0e0f10', background: '#222222', pageWidth: 760, tabs: 'left',
    });
  });

  it('read Auto\'s colours once per picker use, not per drag event', () => {
    const { autoColours } = setup();
    const background = screen.getByLabelText('Background');
    fireEvent.focus(background);
    for (const value of ['#111111', '#222222', '#333333']) fireEvent.input(background, { target: { value } });
    expect(autoColours).toHaveBeenCalledTimes(1);
    fireEvent.blur(background);
    fireEvent.focus(background);
    expect(autoColours).toHaveBeenCalledTimes(2);
  });

  it('draw a colour while it is picked and send it only when the picker commits it', () => {
    const { onApply, onPreview } = setup({ theme: DARK });
    const text = screen.getByLabelText('Text color');
    fireEvent.input(text, { target: { value: '#ffcc00' } });
    expect(onPreview).toHaveBeenLastCalledWith({ ...DARK, name: 'Custom', text: '#ffcc00' });
    expect(onApply).not.toHaveBeenCalled();
    fireEvent.change(text, { target: { value: '#ffcc00' } });
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply).toHaveBeenCalledWith({ ...DARK, name: 'Custom', text: '#ffcc00' });
    fireEvent.blur(text);
    expect(onPreview).toHaveBeenLastCalledWith(null);
  });

  it('warn about low contrast without blocking anything', () => {
    const { rerender } = setup({ theme: { ...DARK, name: 'Custom', text: '#777777', background: '#808080' } });
    expect(screen.getByText('Low contrast: the text may be hard to read.')).toBeInTheDocument();
    rerender({ theme: DARK });
    expect(screen.queryByText('Low contrast: the text may be hard to read.')).toBeNull();
  });

  it('are all off read-only', async () => {
    setup({ theme: OCEAN_THEME, disabled: true });
    await tiles().findByRole('button', { name: 'Ocean' });
    for (const tile of tiles().getAllByRole('button')) expect(tile).toBeDisabled();
    for (const option of ['Inter', 'Sans', 'Mono', 'Narrow', 'Full', 'Left', 'Top']) {
      expect(isDisabled(screen.getByRole('button', { name: option }))).toBe(true);
    }
    expect(screen.getByLabelText('Text color')).toBeDisabled();
    expect(screen.getByLabelText('Background')).toBeDisabled();
    expect(screen.getByLabelText('Theme name')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save theme' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeDisabled();
  });
});

describe('Save and Delete', () => {
  it('save the doc\'s theme under a free name, then select it', async () => {
    const user = userEvent.setup();
    const custom = { ...OCEAN_THEME, name: 'Custom', font: 'mono' };
    api.createDocTheme.mockResolvedValue({ id: 'th_2', ...custom, name: 'Night', createdAt: '2026-12-14T10:05:00Z' });
    const { onApply } = setup({ theme: custom });
    await tiles().findByRole('button', { name: 'Ocean' });
    const save = screen.getByRole('button', { name: 'Save theme' });
    expect(save).toBeDisabled();
    await user.type(screen.getByLabelText('Theme name'), 'Night');
    expect(onApply).not.toHaveBeenCalled();
    await user.click(save);
    await waitFor(() => expect(onApply).toHaveBeenCalledWith({ ...custom, name: 'Night' }));
    expect(api.createDocTheme).toHaveBeenCalledWith({ ...custom, name: 'Night' });
    expect(await tiles().findByRole('button', { name: 'Night' })).toBeInTheDocument();
    expect(api.fetchDocThemes).toHaveBeenCalledTimes(1);
  });

  it('refuse a reserved or taken name, and say why', async () => {
    const user = userEvent.setup();
    setup({ theme: { ...DARK, name: 'Custom' } });
    await tiles().findByRole('button', { name: 'Ocean' });
    const name = screen.getByLabelText('Theme name');
    await user.type(name, 'dark');
    expect(screen.getByText('This name is reserved. Choose another.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save theme' })).toBeDisabled();
    await user.clear(name);
    await user.type(name, ' OCEAN ');
    expect(screen.getByText('You already have a theme with this name.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save theme' })).toBeDisabled();
    await user.clear(name);
    expect(screen.queryByText(/already/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Save theme' })).toBeDisabled();
  });

  describe('for a saved theme changed in the doc', () => {
    const changed = { ...OCEAN_THEME, font: 'mono' };

    it('keep its name through the change, and turn Save on', async () => {
      const user = userEvent.setup();
      const { onApply, rerender } = setup({ theme: OCEAN_THEME });
      await tiles().findByRole('button', { name: 'Ocean' });
      expect(screen.getByRole('button', { name: 'Save theme' })).toBeDisabled();
      await user.click(screen.getByRole('button', { name: 'Mono' }));
      expect(onApply).toHaveBeenLastCalledWith(changed);
      rerender({ theme: changed });
      expect(screen.getByLabelText('Theme name')).toHaveValue('Ocean');
      expect(screen.getByLabelText('Theme name')).toBeEnabled();
      expect(screen.queryByText(/already/)).toBeNull();
      expect(screen.getByRole('button', { name: 'Save theme' })).toBeEnabled();
    });

    it('say that Save replaces it, and only under its own name', async () => {
      const user = userEvent.setup();
      const replaces = 'Saving replaces your theme “Ocean”.';
      const { rerender } = setup({ theme: OCEAN_THEME });
      await tiles().findByRole('button', { name: 'Ocean' });
      expect(screen.queryByText(replaces)).toBeNull();
      rerender({ theme: changed });
      expect(screen.getByText(replaces)).toBeInTheDocument();
      expect(screen.getByLabelText('Theme name')).toHaveAccessibleDescription(replaces);
      await user.type(screen.getByLabelText('Theme name'), ' 2');
      expect(screen.queryByText(replaces)).toBeNull();
      rerender({ theme: changed, disabled: true });
      expect(screen.queryByText(replaces)).toBeNull();
    });

    it('overwrite it under its own name, and select its tile', async () => {
      const user = userEvent.setup();
      api.updateDocTheme.mockResolvedValue({ ...OCEAN, font: 'mono' });
      const { onApply } = setup({ theme: changed });
      await tiles().findByRole('button', { name: 'Ocean' });
      await user.click(screen.getByRole('button', { name: 'Save theme' }));
      expect(api.updateDocTheme).toHaveBeenCalledWith('th_1', changed);
      expect(api.createDocTheme).not.toHaveBeenCalled();
      await waitFor(() => expect(tiles().getByRole('button', { name: 'Ocean' })).toHaveAttribute('aria-pressed', 'true'));
      // The doc holds these values already.
      expect(onApply).not.toHaveBeenCalled();
      await waitFor(() => expect(tiles().getByRole('button', { name: 'Ocean' })).toHaveFocus());
      expect(screen.getByRole('button', { name: 'Save theme' })).toBeDisabled();
    });

    it('overwrite it with its name in another case, which the doc then takes', async () => {
      const user = userEvent.setup();
      const renamed = { ...changed, name: 'OCEAN' };
      api.updateDocTheme.mockResolvedValue({ ...OCEAN, ...renamed });
      const { onApply } = setup({ theme: changed });
      await tiles().findByRole('button', { name: 'Ocean' });
      await user.clear(screen.getByLabelText('Theme name'));
      await user.type(screen.getByLabelText('Theme name'), 'OCEAN');
      await user.click(screen.getByRole('button', { name: 'Save theme' }));
      expect(api.updateDocTheme).toHaveBeenCalledWith('th_1', renamed);
      await waitFor(() => expect(onApply).toHaveBeenCalledWith(renamed));
    });

    it('make a new one under another name, and leave it as it was', async () => {
      const user = userEvent.setup();
      const deep = { ...changed, name: 'Ocean 2' };
      api.createDocTheme.mockResolvedValue({ id: 'th_2', ...deep });
      const { onApply } = setup({ theme: changed });
      await tiles().findByRole('button', { name: 'Ocean' });
      await user.type(screen.getByLabelText('Theme name'), ' 2');
      await user.click(screen.getByRole('button', { name: 'Save theme' }));
      await waitFor(() => expect(onApply).toHaveBeenCalledWith(deep));
      expect(api.createDocTheme).toHaveBeenCalledWith(deep);
      expect(api.updateDocTheme).not.toHaveBeenCalled();
      expect(tiles().getByRole('button', { name: 'Ocean' })).toBeInTheDocument();
    });

    it('never overwrite another saved theme', async () => {
      const user = userEvent.setup();
      api.fetchDocThemes.mockResolvedValue([OCEAN, { ...OCEAN, id: 'th_2', name: 'Paper' }]);
      setup({ theme: changed });
      await tiles().findByRole('button', { name: 'Paper' });
      await user.clear(screen.getByLabelText('Theme name'));
      await user.type(screen.getByLabelText('Theme name'), 'paper');
      expect(screen.getByText('You already have a theme with this name.')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Save theme' })).toBeDisabled();
    });

    it('forget a typed name when its tile is picked again', async () => {
      const user = userEvent.setup();
      const { rerender } = setup({ theme: changed });
      await tiles().findByRole('button', { name: 'Ocean' });
      await user.type(screen.getByLabelText('Theme name'), ' 2');
      rerender({ theme: OCEAN_THEME });
      expect(screen.getByLabelText('Theme name')).toHaveValue('Ocean');
    });

    it('make it anew once it is gone elsewhere', async () => {
      const user = userEvent.setup();
      api.fetchDocThemes.mockResolvedValueOnce([OCEAN]).mockResolvedValueOnce([]);
      api.updateDocTheme.mockRejectedValue(Object.assign(new Error('gone'), { status: 404, code: 'not_found' }));
      api.createDocTheme.mockResolvedValue({ ...OCEAN, id: 'th_2', font: 'mono' });
      const { onError } = setup({ theme: changed });
      await tiles().findByRole('button', { name: 'Ocean' });
      await user.click(screen.getByRole('button', { name: 'Save theme' }));
      await waitFor(() => expect(onError).toHaveBeenCalledWith('This theme no longer exists.'));
      await waitFor(() => expect(tiles().queryByRole('button', { name: 'Ocean' })).toBeNull());
      await user.click(screen.getByRole('button', { name: 'Save theme' }));
      await waitFor(() => expect(api.createDocTheme).toHaveBeenCalledWith(changed));
    });
  });

  const refusal = (status, code, message = `server says ${code}`) => Object.assign(new Error(message), { status, code });

  it.each([
    [409, 'name_taken', 'You already have a theme with this name.'],
    [409, 'name_reserved', 'This name is reserved. Choose another.'],
    [409, 'limit_reached', 'You can save up to 50 themes. Delete one to save another.'],
    [403, 'no_person', 'Sign in to save themes.'],
    [422, 'invalid_theme', 'This theme has a value that can’t be saved.'],
    [409, 'something_new', 'server says something_new'],
  ])('show a refused save (%i %s) in the app\'s words, or the server\'s for an unknown code', async (status, code, words) => {
    const user = userEvent.setup();
    api.createDocTheme.mockRejectedValue(refusal(status, code));
    const { onError, onApply } = setup({ theme: { ...DARK, name: 'Custom' } });
    await tiles().findByRole('button', { name: 'Ocean' });
    await user.type(screen.getByLabelText('Theme name'), 'Night');
    await user.click(screen.getByRole('button', { name: 'Save theme' }));
    await waitFor(() => expect(onError).toHaveBeenCalledWith(words));
    expect(onApply).not.toHaveBeenCalled();
  });

  it('reread the saved list when a save is refused as name_taken', async () => {
    const user = userEvent.setup();
    api.createDocTheme.mockRejectedValue(refusal(409, 'name_taken'));
    setup({ theme: { ...DARK, name: 'Custom' } });
    await tiles().findByRole('button', { name: 'Ocean' });
    await user.type(screen.getByLabelText('Theme name'), 'Night');
    api.fetchDocThemes.mockClear();
    await user.click(screen.getByRole('button', { name: 'Save theme' }));
    await waitFor(() => expect(api.fetchDocThemes).toHaveBeenCalledTimes(1));
  });

  it('turn every control off while a save is in flight, so no change is lost to it', async () => {
    const user = userEvent.setup();
    let finish;
    api.createDocTheme.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    setup({ theme: { ...DARK, name: 'Custom' } });
    await tiles().findByRole('button', { name: 'Ocean' });
    await user.type(screen.getByLabelText('Theme name'), 'Night');
    await user.click(screen.getByRole('button', { name: 'Save theme' }));
    const controls = () => [...tiles().getAllByRole('button'), screen.getByLabelText('Text color'),
      screen.getByLabelText('Background'), screen.getByLabelText('Theme name'),
      ...['Mono', 'Wide', 'Top'].map((name) => screen.getByRole('button', { name }))];
    for (const control of controls()) expect(isDisabled(control)).toBe(true);
    await act(async () => finish({ id: 'th_2', ...DARK, name: 'Night' }));
    for (const control of controls()) expect(isDisabled(control)).toBe(false);
  });

  it('show a save that failed without a server reply in the app\'s words', async () => {
    const user = userEvent.setup();
    api.createDocTheme.mockRejectedValue(new TypeError('Failed to fetch'));
    const { onError } = setup({ theme: { ...DARK, name: 'Custom' } });
    await tiles().findByRole('button', { name: 'Ocean' });
    await user.type(screen.getByLabelText('Theme name'), 'Night');
    await user.click(screen.getByRole('button', { name: 'Save theme' }));
    await waitFor(() => expect(onError).toHaveBeenCalledWith('Could not save the theme.'));
  });

  it('forget a typed name once the doc\'s theme is named anew', async () => {
    const user = userEvent.setup();
    const custom = { ...OCEAN_THEME, name: 'Custom', font: 'mono' };
    const night = { ...custom, name: 'Night' };
    api.createDocTheme.mockResolvedValue({ id: 'th_2', ...night });
    const { onApply, rerender } = setup({ theme: custom });
    await tiles().findByRole('button', { name: 'Ocean' });
    await user.type(screen.getByLabelText('Theme name'), 'Night');
    await user.click(screen.getByRole('button', { name: 'Save theme' }));
    await waitFor(() => expect(onApply).toHaveBeenCalledWith(night));
    rerender({ theme: night });
    expect(await tiles().findByRole('button', { name: 'Night' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText('Theme name')).toHaveValue('Night');
    rerender({ theme: { ...night, font: 'sans', name: 'Custom' } });
    expect(screen.getByLabelText('Theme name')).toHaveValue('');
    expect(screen.queryByText(/already/)).toBeNull();
  });

  it('say a theme deleted elsewhere is gone, and show the list as it is now', async () => {
    const user = userEvent.setup();
    api.fetchDocThemes.mockResolvedValueOnce([OCEAN]).mockResolvedValueOnce([]);
    api.deleteDocTheme.mockRejectedValue(refusal(404, 'not_found'));
    const { onError } = setup({ theme: OCEAN_THEME });
    await tiles().findByRole('button', { name: 'Ocean' });
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete theme' }));
    await waitFor(() => expect(onError).toHaveBeenCalledWith('This theme no longer exists.'));
    await waitFor(() => expect(tiles().queryByRole('button', { name: 'Ocean' })).toBeNull());
    expect(api.fetchDocThemes).toHaveBeenCalledTimes(2);
  });

  it('leave Save off while a tile is selected, and Delete off for a built-in one, which a note explains', async () => {
    const note = 'Built-in themes can’t be overwritten or deleted.';
    const { rerender } = setup({ theme: OCEAN_THEME });
    await tiles().findByRole('button', { name: 'Ocean' });
    expect(screen.queryByText(note)).toBeNull();
    rerender({ theme: { ...DARK, name: 'Custom', font: 'mono' } });
    expect(screen.queryByText(note)).toBeNull();
    rerender({ theme: DARK });
    expect(screen.getByText(note)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save theme' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeDisabled();
  });

  it('delete a saved theme after asking; the doc keeps its values, now unsaved', async () => {
    const user = userEvent.setup();
    api.deleteDocTheme.mockResolvedValue(null);
    const { onApply } = setup({ theme: OCEAN_THEME });
    await tiles().findByRole('button', { name: 'Ocean' });
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Delete the theme "Ocean"?');
    await user.click(within(dialog).getByRole('button', { name: 'Delete theme' }));
    await waitFor(() => expect(api.deleteDocTheme).toHaveBeenCalledWith('th_1'));
    await waitFor(() => expect(tiles().queryByRole('button', { name: 'Ocean' })).toBeNull());
    expect(api.fetchDocThemes).toHaveBeenCalledTimes(1);
    expect(onApply).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Theme name')).toHaveValue('Ocean');
    expect(screen.getByLabelText('Theme name')).toBeEnabled();
  });
});
