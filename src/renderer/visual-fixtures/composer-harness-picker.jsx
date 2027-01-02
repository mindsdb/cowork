import './composer-harness-picker-bridge';
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';

import '../cowork/styles/globals.css';
import '../cowork/styles/skin-8bit.css';
import '../styles.css';
import '../cowork/styles/tailwind.css';
import Composer from '../cowork/components/Composer';
import { ToastProvider } from '../cowork/components/ui/Toast';
import { FactoryStartBox } from '../cowork/factory/start/FactoryStartBox';
import { changeLocale } from '../lib/i18n';

/* The composer's harness picker, which no app view shows while both composers
   pass codingModeEnabled={false}. Open with `npm run dev:renderer` at
   /composer-harness-picker-fixture.html; ?lng=de or ?lng=ja switches the
   language, ?installed=0 reports Claude Code missing, and ?theme=dark gives
   the dark pass. ?surface=factory shows the same picker in the Start box. */

const params = new URLSearchParams(window.location.search);
document.body.dataset.theme = params.get('theme') === 'dark' ? 'dark' : 'light';
document.body.style.background = 'var(--bg)';

const MODEL_META = {
  modelProviders: { mindshub_air: 'anthropic', sonnet: 'anthropic' },
  modelFamilies: { mindshub_air: 'mindshub_air', sonnet: 'sonnet' },
};
const MODELS = [
  { id: 'mindshub_air', name: 'MindsHub Air' },
  { id: 'sonnet', name: 'Claude Sonnet 5' },
];

function Fixture() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    changeLocale(params.get('lng') || 'en').then(() => setReady(true));
  }, []);
  if (!ready) return null;
  if (params.get('surface') === 'factory') {
    return <FactoryStartBox projects={[]} storeKey="harness-preview" models={MODELS} modelMeta={MODEL_META} />;
  }
  return (
    <ToastProvider>
      <div style={{ width: 720, margin: '40px auto' }}>
        <Composer
          onSend={() => {}}
          project={{ name: 'general' }}
          projects={[{ name: 'general' }]}
          onProjectChange={() => {}}
          onCreateProject={async ({ name }) => ({ name })}
          models={MODELS}
          modelMeta={MODEL_META}
          model={MODELS[0]}
          codingModeEnabled
        />
      </div>
    </ToastProvider>
  );
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <Fixture />
  </StrictMode>,
);
