import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import EditableHeaderTitle from './EditableHeaderTitle';

const labels = { renameLabel: 'Rename: Deck', fieldLabel: 'Name' };

describe('EditableHeaderTitle', () => {
  it('is plain text without onRename', () => {
    render(<EditableHeaderTitle title="Deck" {...labels} />);
    expect(screen.getByText('Deck').tagName).toBe('SPAN');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('renames on Enter with the text selected at first', async () => {
    const onRename = vi.fn();
    const user = userEvent.setup();
    render(<EditableHeaderTitle title="Deck" onRename={onRename} maxLength={200} {...labels} />);
    await user.click(screen.getByRole('button', { name: 'Rename: Deck' }));
    const field = screen.getByRole('textbox', { name: 'Name' });
    expect(field).toHaveAttribute('maxLength', '200');
    expect(field.selectionEnd).toBe('Deck'.length);
    await user.keyboard('November deck{Enter}');
    expect(onRename).toHaveBeenCalledWith('November deck');
  });

  it('puts the name back on Escape and keeps the key from the page', async () => {
    const onRename = vi.fn();
    const outside = vi.fn();
    document.addEventListener('keydown', outside);
    try {
      const user = userEvent.setup();
      render(<EditableHeaderTitle title="Deck" onRename={onRename} {...labels} />);
      await user.click(screen.getByRole('button', { name: 'Rename: Deck' }));
      await user.keyboard('Other{Escape}');
      expect(onRename).not.toHaveBeenCalled();
      expect(outside.mock.calls.map(([e]) => e.key)).not.toContain('Escape');
      expect(screen.getByRole('button', { name: 'Rename: Deck' })).toHaveFocus();
    } finally {
      document.removeEventListener('keydown', outside);
    }
  });

  it('renames when the field loses the focus', async () => {
    const onRename = vi.fn();
    const user = userEvent.setup();
    render(<><EditableHeaderTitle title="Deck" onRename={onRename} {...labels} /><button type="button">Elsewhere</button></>);
    await user.click(screen.getByRole('button', { name: 'Rename: Deck' }));
    await user.keyboard('Deck v2');
    await user.click(screen.getByRole('button', { name: 'Elsewhere' }));
    expect(onRename).toHaveBeenCalledWith('Deck v2');
  });

  it('closes an open field when the rename right goes', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<EditableHeaderTitle title="Deck" onRename={vi.fn()} {...labels} />);
    await user.click(screen.getByRole('button', { name: 'Rename: Deck' }));
    rerender(<EditableHeaderTitle title="Deck" {...labels} />);
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByText('Deck').tagName).toBe('SPAN');
  });

  it('does not reopen the field when the rename right comes back', async () => {
    const user = userEvent.setup();
    const onRename = vi.fn();
    const { rerender } = render(<EditableHeaderTitle title="Deck" onRename={onRename} {...labels} />);
    await user.click(screen.getByRole('button', { name: 'Rename: Deck' }));
    rerender(<EditableHeaderTitle title="Deck" {...labels} />);
    rerender(<EditableHeaderTitle title="Deck" onRename={onRename} {...labels} />);
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByRole('button', { name: 'Rename: Deck' })).toBeInTheDocument();
  });

  it('trims surrounding whitespace', async () => {
    const onRename = vi.fn();
    const user = userEvent.setup();
    render(<EditableHeaderTitle title="Deck" onRename={onRename} {...labels} />);
    await user.click(screen.getByRole('button', { name: 'Rename: Deck' }));
    await user.keyboard('  Deck v2 {Enter}');
    expect(onRename).toHaveBeenCalledWith('Deck v2');
  });

  it('sends nothing for a blank or unchanged name', async () => {
    const onRename = vi.fn();
    const user = userEvent.setup();
    render(<EditableHeaderTitle title="Deck" onRename={onRename} {...labels} />);
    await user.click(screen.getByRole('button', { name: 'Rename: Deck' }));
    await user.clear(screen.getByRole('textbox', { name: 'Name' }));
    await user.keyboard('   {Enter}');
    await user.click(screen.getByRole('button', { name: 'Rename: Deck' }));
    await user.keyboard('{Enter}');
    expect(onRename).not.toHaveBeenCalled();
  });
});
