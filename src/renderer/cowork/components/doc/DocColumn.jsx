// The chat's doc column: the doc pane in the chat's right-hand column.
// `side` is useDocBesideChat's, `layout` useSideColumnLayout's.
import DocPane from './DocPane';
import SideColumn from '../layout/SideColumn';
import { useTranslation } from '../../../lib/i18n';

export default function DocColumn({ side, layout, narrow, areaRef }) {
  const { t } = useTranslation('docs');
  const { doc } = side;
  return (
    <SideColumn narrow={narrow} areaRef={areaRef} layout={layout} resizeLabel={t('column.resize')}>
      <DocPane
        key={doc.artifactId}
        projectRef={doc.projectRef}
        artifactId={doc.artifactId}
        title={doc.title}
        initialTab={doc.tabId}
        expanded={layout.expanded}
        fillsWindow={narrow}
        onToggleExpand={narrow ? undefined : layout.toggleExpand}
        onClose={() => side.close()}
        onAskAgent={side.askAgent}
        onViewChange={side.onViewChange}
      />
    </SideColumn>
  );
}
