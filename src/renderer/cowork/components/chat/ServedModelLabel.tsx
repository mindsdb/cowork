import { useTranslation } from '../../../lib/i18n';
import { Tooltip } from '../ui/Tooltip';
import { servedModelNames, type ServedModels } from '../../lib/servedModels';
import type { RouterModelMeta } from '../../lib/modelCatalog';

/** "Auto → Claude Sonnet 5.5" under a reply a router answered (ENG-5543). */
export function ServedModelLabel({
  servedModels,
  routerMeta,
  modelLabels,
}: {
  servedModels?: ServedModels | null;
  routerMeta?: RouterModelMeta | null;
  modelLabels?: Record<string, string> | null;
}) {
  const { t } = useTranslation('chat');
  const names = servedModelNames(servedModels, { routerMeta, modelLabels });
  if (!names) return null;
  const routed = t('chatView.turn.servedModelTooltip', { router: names.router, model: names.served });
  const also = names.also.length ? t('chatView.turn.servedModelAlso', { models: names.also.join(', ') }) : '';
  return (
    <Tooltip content={also ? <span className="flex flex-col">{routed}<span>{also}</span></span> : routed}>
      <span className="turn-served">
        <span aria-hidden="true">{t('chatView.turn.servedModel', { router: names.router, model: names.served })}</span>
        <span className="sr-only">{also ? `${routed}. ${also}` : routed}</span>
      </span>
    </Tooltip>
  );
}
