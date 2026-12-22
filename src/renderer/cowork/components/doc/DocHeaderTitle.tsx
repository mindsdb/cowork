// The doc's name in the pane's header. Where the doc can be edited it is the
// way to rename the doc at any number of tabs (the page's title names the tab
// once there are two or more).
import EditableHeaderTitle from '../EditableHeaderTitle';
import { useTranslation } from '../../../lib/i18n';

type DocHeaderTitleProps = { title: string; onRename?: ((value: string) => void) | null };

export default function DocHeaderTitle({ title, onRename }: DocHeaderTitleProps) {
  const { t } = useTranslation('docs');
  return (
    <EditableHeaderTitle
      title={title}
      onRename={onRename}
      renameLabel={t('pane.renameDoc', { title })}
      fieldLabel={t('pane.docName')}
      className="doc-header__title"
      editableClassName="doc-header__title--editable"
      inputClassName="doc-header__title-input"
    />
  );
}
