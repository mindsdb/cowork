import { createRef, Suspense } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

import { MarkdownEditor } from '../ui';
import LazyMarkdownEditor from './LazyMarkdownEditor';

/* JavaScript, since the ui barrel is JavaScript with no type declarations. */
describe('the ui barrel', () => {
  it('exports the lazily loaded Markdown editor as MarkdownEditor', () => {
    expect(MarkdownEditor).toBe(LazyMarkdownEditor);
  });

  it('loads the editor inside Suspense, and a ref reaches its handle', async () => {
    const handle = createRef();
    render(
      <Suspense fallback={null}>
        <MarkdownEditor ref={handle} initialText="Body" separator={'\n'} docKey="pg_1" onChange={vi.fn()}
          onSave={vi.fn()} ariaLabel="Markdown" />
      </Suspense>,
    );
    expect(await screen.findByRole('textbox', { name: 'Markdown' })).toHaveTextContent('Body');
    expect(handle.current?.getText()).toBe('Body');
  });
});
