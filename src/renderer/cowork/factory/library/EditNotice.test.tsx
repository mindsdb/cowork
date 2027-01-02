import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { EditNotice } from './EditNotice';

/* The line's text grows into the room beside its buttons and wraps there, so
   a sentence longer than that room keeps the buttons on its row. jsdom lays
   nothing out, so the test pins the classes that give the text that room. */
it('lets the sentence wrap beside the buttons, which keep their width', () => {
  render(<EditNotice tone="warning" role="alert" actions={<button type="button">Back to the draft</button>}>
    Merge stopped: you and Build changed the same lines. Each clash is marked.
  </EditNotice>);
  const line = screen.getByRole('alert');
  expect(line).toHaveClass('flex', 'flex-wrap');
  const text = screen.getByText(/Merge stopped/);
  expect(text).toHaveClass('min-w-0', 'flex-[1_1_16rem]');
  const actions = screen.getByRole('button', { name: 'Back to the draft' }).parentElement!;
  expect(actions).toHaveClass('shrink-0');
});

it('draws no actions box for a line without buttons', () => {
  render(<EditNotice tone="neutral" role="alert">Restored your draft.</EditNotice>);
  expect(screen.getByRole('alert').children).toHaveLength(1);
});
