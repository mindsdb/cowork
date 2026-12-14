import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';

import '../cowork/styles/globals.css';
import '../styles.css';
import '../cowork/styles/tailwind.css';
import GalleryColumn from '../cowork/components/gallery/GalleryColumn';
import { readGalleryManifest } from '../cowork/components/gallery/galleryManifest';
import RAW from './home-gallery.manifest.json';

/* The Use Case Gallery column beside Home, with a cut of the console's real
   list (six examples, pictures from the staging console). Open with
   `npm run dev:renderer` at /home-gallery-fixture.html; ?theme=dark for the
   dark pass, ?width=390 for a phone, ?state=failed for the can't-load state,
   ?mode=slides for the column opened on a use case (ENG-5106).
   Clicking through (search, an example, previous / next) is the real column. */

const params = new URLSearchParams(window.location.search);
const manifest = readGalleryManifest(RAW, 'https://console.staging.mindshub.ai/gallery-examples/manifest.json');
const failed = params.get('state') === 'failed';
const width = Number(params.get('width')) || 440;
const phone = width <= 400;

document.body.dataset.theme = params.get('theme') === 'dark' ? 'dark' : 'light';
document.body.style.background = 'var(--bg)';

// Opened on a use case (?mode=…), as a pill under Home's box opens it.
function Column(props) {
  const [place, setPlace] = useState({ query: '', category: 'all', mode: params.get('mode'), openId: null, openedFrom: null });
  return <GalleryColumn {...props} place={place} onPlaceChange={setPlace} />;
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <div style={{ display: 'flex', height: '100vh' }}>
      {width > 400 && <div style={{ flex: 1, display: 'grid', placeItems: 'center', color: 'var(--ink-3)' }}>Home</div>}
      <div style={{ width, height: '100%', boxSizing: 'border-box', padding: phone ? 0 : '9px 9px 9px 0', display: 'flex', flexDirection: 'column' }}>
        <Column
          variant={phone ? 'sheet' : 'panel'}
          reserveCorner={!phone}
          manifest={failed ? null : manifest}
          failure={failed ? 'network' : null}
          onRetry={() => {}}
          onHide={() => {}}
          onStart={(entry) => window.alert(`Start from ${entry.id}`)}
          onOwnWork={() => {}}
          openExternal={(url) => window.open(url, '_blank', 'noopener')}
        />
      </div>
    </div>
  </StrictMode>,
);
