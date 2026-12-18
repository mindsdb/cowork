// Every place ChatView opens an artifact viewer sends a deck's Export copy the
// same way: a turn of its own in this chat, never the answer to the agent's
// question nor an add-on, without the composer's files or the doc beside it.
import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/react';

const captured = vi.hoisted(() => ({ rail: null, viewer: null }));
vi.mock('../../platform/host', () => ({
  host: { isElectron: false, isMac: () => false, getApiOrigin: () => 'http://localhost:1', openPath: vi.fn(), openExternal: vi.fn() },
  getAccessToken: vi.fn(async () => null),
  isElectron: false,
}));
vi.mock('../components/rail', async (orig) => {
  const real = await orig();
  return { ...real, WorkingFolderBox: (props) => { captured.rail = props; return null; } };
});
vi.mock('../components/artifact', async (orig) => {
  const real = await orig();
  return { ...real, ArtifactViewer: (props) => { captured.viewer = props; return null; } };
});

import ChatView from './ChatView';
import { deckCopyPrompt } from '../lib/deckExport';

const task = {
  id: 'conv-a',
  title: 'A',
  status: 'active',
  messages: [{ role: 'user', content: 'x' }, { role: '_streaming', content: '', streamStatus: 'in_progress', steps: [] }],
};
const prompt = deckCopyPrompt({ slug: 'retro-cccccccc' }, 'pptx');

describe('a deck copy from each artifact viewer ChatView opens', () => {
  it.each([['the chat card\'s viewer', 'viewer'], ['the right rail\'s Artifacts', 'rail']])('%s sends it as its own turn here', async (_name, mount) => {
    const onSend = vi.fn(async () => true);
    render(<ChatView task={task} agentLabel="Anton" onSend={onSend} />);
    expect(captured[mount]).toBeTruthy();
    await captured[mount].onAddressWithAgent({ prompt, conversationId: 'conv-a', attachments: [], inBackground: true });
    expect(onSend).toHaveBeenCalledWith(prompt, [], expect.objectContaining({ targetTask: task, skipPendingAnswer: true, docContext: null }));
  });
});
