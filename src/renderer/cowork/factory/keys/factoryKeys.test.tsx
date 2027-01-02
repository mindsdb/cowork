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
import { useWorkspaceTabs } from '../workspace/useWorkspaceTabs';
import { factoryEditorOwnsFormatKey } from './factoryKeys';

interface WorkspaceProps {
  onStartWork: () => void;
  onToggleSidebar: () => void;
}

/* The Factory workspace with a Library page open in the Markdown editor. */
function Workspace({ onStartWork, onToggleSidebar }: WorkspaceProps) {
  const tabs = useWorkspaceTabs('account');
  return <>
    <button onClick={() => tabs.open({ kind: 'page', id: 'pg_1', title: 'Plan' })}>Open plan</button>
    <FactoryWorkspace tabs={tabs} keysActive onStartWork={onStartWork}
      onToggleSidebar={onToggleSidebar} terminal={<textarea aria-label="Shell" />}
      modeSwitch={<span>Mode switch</span>}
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
  it("reach CodeMirror's emacs motions on a Mac, while Command-N still reaches the workspace and Command-B stays in the editor", () => {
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
      expect(chord(text, 'n', 'metaKey')).toBe(false);
      expect(onStartWork).toHaveBeenCalledOnce();
      expect(view.state.selection.main.head).toBe(head);
      /* Command-B is the editor's bold key, so the side bar stays put. */
      chord(text, 'b', 'metaKey');
      expect(onToggleSidebar).not.toHaveBeenCalled();
    } finally { mac.mockRestore(); }
  });

  it('reach the workspace off a Mac, where Control is the shortcut key, except the editor\'s format keys', () => {
    const mac = vi.spyOn(host, 'isMac').mockReturnValue(false);
    try {
      const { onStartWork, onToggleSidebar, text } = openEditor();
      expect(chord(text, 'n', 'ctrlKey')).toBe(false);
      expect(onStartWork).toHaveBeenCalledOnce();
      chord(text, 'b', 'ctrlKey');
      expect(onToggleSidebar).not.toHaveBeenCalled();
    } finally { mac.mockRestore(); }
  });
});

/* Whether the editor owns a key, read as the workspace's window listener
   reads it in the capture phase, while the key is on its way. */
function editorOwns(target: Document | Element, init: KeyboardEventInit): boolean {
  let owns: boolean | undefined;
  const read = (event: KeyboardEvent) => { owns = factoryEditorOwnsFormatKey(event); };
  window.addEventListener('keydown', read, true);
  try { fireEvent.keyDown(target, init); } finally { window.removeEventListener('keydown', read, true); }
  if (owns === undefined) throw new Error('The key never reached the window.');
  return owns;
}

/* An editable and a read-only CodeMirror content element, as CodeMirror
   draws them, and a control outside both. */
function renderEditors() {
  render(<>
    <div className="cm-content" role="textbox" contentEditable suppressContentEditableWarning tabIndex={0} data-testid="editable">
      <div className="cm-line"><span>Editable text</span></div>
    </div>
    <div className="cm-content" role="textbox" contentEditable={false} suppressContentEditableWarning tabIndex={0} data-testid="read-only">
      <div className="cm-line"><span>Read-only text</span></div>
    </div>
    <button>Outside</button>
  </>);
  return {
    editable: screen.getByTestId('editable'),
    span: screen.getByText('Editable text'),
    readOnly: screen.getByText('Read-only text'),
    outside: screen.getByRole('button', { name: 'Outside' }),
  };
}

describe('factoryEditorOwnsFormatKey', () => {
  it.each([['a Mac', true], ['other platforms', false]] as const)('gives Cmd or Ctrl with B, I, E or K inside editable content to the editor on %s', (_, mac) => {
    const platform = vi.spyOn(host, 'isMac').mockReturnValue(mac);
    try {
      const { editable, span } = renderEditors();
      for (const key of ['b', 'i', 'e', 'k']) {
        for (const command of [true, false]) {
          const init = { key, metaKey: command, ctrlKey: !command };
          expect(editorOwns(span, init)).toBe(true);
          expect(editorOwns(editable, init)).toBe(true);
        }
      }
      /* A Russian keyboard types И with B's key. Its Cmd chords on a Mac type Latin letters. */
      expect(editorOwns(span, { key: 'и', code: 'KeyB', ctrlKey: true })).toBe(!mac);
      /* Caps Lock reports the letter in capitals. */
      expect(editorOwns(span, { key: 'B', metaKey: true })).toBe(true);
    } finally { platform.mockRestore(); }
  });

  it('reads the focused element when the key comes from no element', () => {
    const { editable, outside } = renderEditors();
    editable.focus();
    expect(editorOwns(document, { key: 'b', metaKey: true })).toBe(true);
    outside.focus();
    expect(editorOwns(document, { key: 'b', metaKey: true })).toBe(false);
  });

  it('leaves the key to the Factory in read-only content and outside any editor', () => {
    const { readOnly, outside } = renderEditors();
    for (const key of ['b', 'i', 'e', 'k']) {
      for (const command of [true, false]) {
        const init = { key, metaKey: command, ctrlKey: !command };
        expect(editorOwns(readOnly, init)).toBe(false);
        expect(editorOwns(outside, init)).toBe(false);
        expect(editorOwns(document.body, init)).toBe(false);
      }
    }
  });

  it('leaves Alt and Shift chords, bare letters and other letters to the Factory', () => {
    const { span } = renderEditors();
    expect(editorOwns(span, { key: 'b', metaKey: true, altKey: true })).toBe(false);
    expect(editorOwns(span, { key: 'k', ctrlKey: true, altKey: true })).toBe(false);
    expect(editorOwns(span, { key: 'B', metaKey: true, shiftKey: true })).toBe(false);
    expect(editorOwns(span, { key: 'K', ctrlKey: true, shiftKey: true })).toBe(false);
    expect(editorOwns(span, { key: 'b' })).toBe(false);
    for (const key of ['n', 's', 'w', '1']) {
      expect(editorOwns(span, { key, metaKey: true })).toBe(false);
      expect(editorOwns(span, { key, ctrlKey: true })).toBe(false);
    }
  });
});
