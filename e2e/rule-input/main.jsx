import { createRoot } from 'react-dom/client';
import { AgentTerminal } from '../../src/renderer/cowork/factory/agent/AgentTerminal';
import { CodeComposer } from '../../src/renderer/cowork/code/CodeComposer';
import { changeLocale } from '../../src/renderer/lib/i18n';

const session = {
  id: 'fixture-session', status: 'completed', engine_id: 'codex', permission_mode: 'workspace',
  project_id: 'project', source_path: '/project', workspace_path: '/workspace', event_count: 1,
};
async function send(prompt, delivery, attachments, spans) {
  const response = await fetch('/fixture/turn', { method: 'POST', body: JSON.stringify({ prompt, spans }) });
  if (!response.ok) throw new Error('Send failed');
}

changeLocale('en').then(() => {
  createRoot(document.getElementById('root')).render(location.search === '?terminal'
    ? <div style={{ width: 640, height: 320 }}><AgentTerminal sessionId={session.id} launchSeq={12} /></div>
    : <CodeComposer session={session} commands={[]} onSend={send} trackInputOrigins />);
});
