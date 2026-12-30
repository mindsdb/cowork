// The chat's artifact column: the artifact pane in the chat's right-hand
// column. `side` is useArtifactBesideChat's, `layout` useSideColumnLayout's.
//
// The agent may rebuild the artifact while the person watches: while the chat
// streams the store is refreshed every 3 s, and a newer listed mtime reloads
// the preview. Only mtime and title come from the listed card, and only when
// its mtime is higher: the pane writes client-side mtimes after its own
// changes, and the listed card can name another file or a longer id.
import { useEffect, useMemo, useRef, useState } from 'react';
import SideColumn from '../layout/SideColumn';
import { ArtifactPane } from './ArtifactPane';
import { artifactIdentity } from '../../lib/artifactIdentity';
import { noteArtifactChanged, revalidate, useArtifactCardById } from '../../lib/artifactsStore';
import { useTranslation } from '../../../lib/i18n';

const POLL_MS = 3000;
const AFTER_TURN_MS = 1000;

export default function ArtifactColumn({
  side, layout, narrow, areaRef, streaming = false, conversationId = null, onInlineSubmit = null, onAddressWithAgent,
  // Owned by the host: a copy goes on after the column closes.
  deckCopies,
}) {
  const { t } = useTranslation('artifacts');
  const { item, openSeq } = side;
  const identity = artifactIdentity(item.artifact);
  const listedNow = useArtifactCardById(identity || '');
  // The last listed card stays in use when the store drops it (a delete, a
  // change of scope): going back to the older mtime would reload the preview,
  // and a failed load would replace what the pane says about the delete.
  const [lastListed, setLastListed] = useState({ openSeq, card: listedNow });
  if (lastListed.openSeq !== openSeq || (listedNow && listedNow !== lastListed.card)) {
    setLastListed({ openSeq, card: listedNow });
  }
  const listed = listedNow || (lastListed.openSeq === openSeq ? lastListed.card : null);
  const artifact = useMemo(() => {
    const base = item.artifact;
    if (!listed || !(Number(listed.mtime) > Number(base.mtime || 0))) return base;
    return { ...base, mtime: listed.mtime, ...(listed.title ? { title: listed.title } : null) };
  }, [item.artifact, listed]);

  const wasStreaming = useRef(false);
  useEffect(() => {
    if (!identity) return undefined;
    const refresh = () => { revalidate().catch(() => {}); };
    if (streaming) {
      wasStreaming.current = true;
      const timer = setInterval(refresh, POLL_MS);
      return () => clearInterval(timer);
    }
    if (wasStreaming.current) {
      wasStreaming.current = false;
      const timer = setTimeout(refresh, AFTER_TURN_MS);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [streaming, identity]);

  const showChat = narrow ? side.close : layout.expanded ? () => layout.setExpanded(false) : undefined;

  return (
    <SideColumn narrow={narrow} areaRef={areaRef} layout={layout} resizeLabel={t('column.resize')}>
      <ArtifactPane
        key={openSeq}
        openNonce={openSeq}
        variant="side"
        artifact={artifact}
        expanded={layout.expanded}
        onToggleExpand={narrow ? undefined : layout.toggleExpand}
        fillsWindow={narrow}
        onShowChat={showChat}
        shareRequest={item.shareRequest}
        shareEntry={item.shareRequest ? item.shareEntry : 'viewer'}
        viewRequest={item.viewRequest}
        onClose={side.close}
        onChange={(updated) => {
          side.update(updated);
          noteArtifactChanged(updated);
        }}
        registerLeave={side.registerLeave}
        deckCopies={deckCopies}
        conversationId={conversationId}
        onInlineSubmit={onInlineSubmit}
        onAddressWithAgent={onAddressWithAgent}
      />
    </SideColumn>
  );
}
