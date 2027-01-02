import type { RefObject } from 'react';
import { useTranslation } from '../../../lib/i18n';
import { factoryLaunch, host } from '../../../platform/host';
import { HarnessMenu } from './HarnessMenu';

const chatHarnesses = { claudeOwn: 'claude-code', anton: 'anton' } as const;

/** Chat has two send paths. Its caller applies this check again to a saved
 * selection when the Settings toggle changes while the composer is open. */
export function chatHarnessPickerEnabled(codingModeEnabled: boolean, claudeEnabled: boolean) {
  return codingModeEnabled && claudeEnabled && !host.isWeb && factoryLaunch.supportsHostedClaude();
}

export function ChatHarnessMenu({ wrapper, value, onChange }: {
  wrapper: RefObject<HTMLElement | null>;
  value: 'anton' | 'claude-code';
  onChange: (value: 'anton' | 'claude-code') => void;
}) {
  const { t } = useTranslation('factory');
  return <HarnessMenu availability={{ paths: ['claudeOwn', 'anton'], terminalTabs: true }} agent={t('harnessMenu.chatAgent')}
    value={value === 'anton' ? 'anton' : 'claudeOwn'} composerWrapper={wrapper} agentsLabel="visible" help="line" showSignIn={false}
    onChange={path => onChange(chatHarnesses[path])} />;
}
