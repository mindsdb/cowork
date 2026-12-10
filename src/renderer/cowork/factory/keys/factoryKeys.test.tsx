import { describe, expect, it, vi } from 'vitest';

/* CodeMirror reads the platform once, as it loads, and binds its emacs
   motions only on a Mac, so the editor below runs as it does on one. */
vi.hoisted(() => {
  Object.defineProperty(window.navigator, 'platform', { value: 'MacIntel', configurable: true });
});

import { fireEvent, render, screen } from '@testing-library/react';
import { EditorView } from '@codemirror/view';
import { host } from '../../../platform/host';
import MarkdownEditor from '../../components/markdown/MarkdownEditor';
import { FactoryWorkspace } from '../workspace/FactoryWorkspace';
import { useWorkspacePanes } from '../workspace/useWorkspacePanes';

interface WorkspaceProps {
  onStartWork: () => void;
  onToggleSidebar: () => void;
}

/* The Factory workspace with a Library page open in the Markdown editor. */
function Workspace({ onStartWork, onToggleSidebar }: WorkspaceProps) {
  const panes = useWorkspacePanes('account');
  return <>
    <button onClick={() => panes.open({ kind: 'page', id: 'pg_1', title: 'Plan' })}>Open plan</button>
    <FactoryWorkspace panes={panes} keysActive startBox={<p>Composer</p>} onStartWork={onStartWork}
      onToggleSidebar={onToggleSidebar} terminal={<textarea aria-label="Shell" />}
      modeSwitch={<span>Mode switch</span>} coordinator={<span>Coordinator panel</span>}
      renderRoute={() => <MarkdownEditor initialText={'one\ntwo\nthree'} separator={'\n'} docKey="pg_1"
        onChange={() => {}} onSave={() => {}} ariaLabel="Page text" />} />
  </>;
}

function openEditor() {
  const props = { onStartWork: vi.fn(), onToggleSidebar: vi.fn() };
  render(<Workspace {...props} />);
  fireEvent.click(screen.getByRole('button', { name: 'Open plan' }));
  const text = screen.getByRole('textbox', { name: 'Page text' });
  const view = EditorView.findFromDOM(text);
  if (!view) throw new Error('No editor view is mounted.');
  return { ...props, text, view };
}

/* A letter chord as a browser builds it, with the fields CodeMirror reads. */
const chord = (target: Element, letter: 'b' | 'n', modifier: 'ctrlKey' | 'metaKey') => fireEvent.keyDown(target, {
  key: letter, code: `Key${letter.toUpperCase()}`, keyCode: letter.toUpperCase().charCodeAt(0), [modifier]: true,
});

describe('Control chords in the Markdown editor', () => {
  it("reach CodeMirror's emacs motions on a Mac, while Command-B and Command-N still reach the workspace", () => {
    const mac = vi.spyOn(host, 'isMac').mockReturnValue(true);
    try {
      const { onStartWork, onToggleSidebar, text, view } = openEditor();
      view.dispatch({ selection: { anchor: 2 } });
      expect(chord(text, 'b', 'ctrlKey')).toBe(false);
      expect(view.state.selection.main.head).toBe(1);
      expect(chord(text, 'n', 'ctrlKey')).toBe(false);
      expect(view.state.selection.main.head).not.toBe(1);
      expect(onToggleSidebar).not.toHaveBeenCalled();
      expect(onStartWork).not.toHaveBeenCalled();

      const head = view.state.selection.main.head;
      expect(chord(text, 'b', 'metaKey')).toBe(false);
      expect(chord(text, 'n', 'metaKey')).toBe(false);
      expect(onToggleSidebar).toHaveBeenCalledOnce();
      expect(onStartWork).toHaveBeenCalledOnce();
      expect(view.state.selection.main.head).toBe(head);
    } finally { mac.mockRestore(); }
  });

  it('reach the workspace off a Mac, where Control is the shortcut key', () => {
    const mac = vi.spyOn(host, 'isMac').mockReturnValue(false);
    try {
      const { onStartWork, onToggleSidebar, text } = openEditor();
      expect(chord(text, 'b', 'ctrlKey')).toBe(false);
      expect(chord(text, 'n', 'ctrlKey')).toBe(false);
      expect(onToggleSidebar).toHaveBeenCalledOnce();
      expect(onStartWork).toHaveBeenCalledOnce();
    } finally { mac.mockRestore(); }
  });
});
