import { formatList, useTranslation } from '../../../lib/i18n';
import Button from '../ui/Button';
import { Tooltip } from '../ui/Tooltip';
import { servedModelNames, type ServedModels } from '../../lib/servedModels';

/** "Auto → Claude Sonnet 5.5" under a reply a router answered (ENG-5543). */
export function ServedModelLabel({
  servedModels,
  modelLabels,
}: {
  servedModels?: ServedModels | null;
  modelLabels?: Record<string, string> | null;
}) {
  const { t } = useTranslation('chat');
  const names = servedModelNames(servedModels, { modelLabels });
  if (!names) return null;
  const routed = t('chatView.turn.servedModelTooltip', { router: names.router, model: names.served });
  const also = names.also.length ? t('chatView.turn.servedModelAlso', { models: formatList(names.also) }) : '';
  return (
    <Tooltip closeOnClick={false} content={also ? <span className="flex flex-col">{routed}<span>{also}</span></span> : routed}>
      {/* A button so keyboard users can focus it and see the tooltip. */}
      <Button variant="hint" className="turn-served">
        <span aria-hidden="true">{t('chatView.turn.servedModel', { router: names.router, model: names.served })}</span>
        <span className="sr-only">{routed}</span>
        {also && <span className="sr-only">{also}</span>}
      </Button>
    </Tooltip>
  );
}
