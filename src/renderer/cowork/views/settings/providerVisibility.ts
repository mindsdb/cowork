import { isMindsBaseUrl } from '../../../../shared/minds-endpoint';
import { providerValueToType } from '../../lib/settingsTransform';

type ProviderSettings = {
  openaiBaseUrl?: string | null;
  mindsUrl?: string;
  planningProvider?: string | null;
  codingProvider?: string | null;
  routerProvider?: string | null;
};

// A publishing credential also backfills a MindsHub card in settingsTransform.
// Only inference routed to MindsHub warrants that card without platform UI.
export function visibleProviderCards<T extends { type: string }>(
  settings: ProviderSettings,
  providers: T[],
  platformUi: boolean,
) {
  if (platformUi) return providers;
  const baseUrl = (settings.openaiBaseUrl || '').trim();
  const usesMindsEndpoint = [settings.planningProvider, settings.codingProvider, settings.routerProvider]
    .some((type) => providerValueToType(type) === 'minds-cloud')
    || (Boolean(baseUrl) && isMindsBaseUrl(baseUrl, settings.mindsUrl));
  // Clearing a credential is also the first step of replacing it. Keep the
  // inference card editable while its draft key is empty.
  return providers.filter((provider) => provider.type !== 'minds-cloud' || usesMindsEndpoint);
}
