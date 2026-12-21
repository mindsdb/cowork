import { ArtifactInlinePreview } from '../cowork/components/artifact/ArtifactInlinePreview';

/** The card main put in the page's query: the artifact to show and its title. */
export interface WidgetPageCard { title: string; artifact: { path: string; mtime?: number; draftUrl?: string } }

/** The card from `?card=<json>`, or null when it's missing or not one. */
export function cardFromSearch(search: string): WidgetPageCard | null {
  try {
    const raw = new URLSearchParams(search).get('card');
    const card = raw ? (JSON.parse(raw) as Partial<WidgetPageCard>) : null;
    if (!card || typeof card.artifact?.path !== 'string' || !card.artifact.path) return null;
    return { title: typeof card.title === 'string' ? card.title.slice(0, 200) : '', artifact: { path: card.artifact.path, ...(typeof card.artifact.mtime === 'number' ? { mtime: card.artifact.mtime } : {}), ...(typeof card.artifact.draftUrl === 'string' ? { draftUrl: card.artifact.draftUrl } : {}) } };
  } catch {
    return null;
  }
}

/** The widget's live frame, filling its window; nothing when the card is missing. */
export default function ArtifactWidget({ card }: { card: WidgetPageCard | null }) {
  if (!card) return null;
  return (
    <main className="h-screen w-screen overflow-auto" style={{ background: 'var(--bg)' }}>
      <ArtifactInlinePreview artifact={{ ...card.artifact, display: 'widget' }} title={card.title} />
    </main>
  );
}
