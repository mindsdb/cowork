import { diagnostic } from '../../../../shared/diagnostics';
// Error boundary specifically for the data-vault form panel. The
// panel renders user-controlled markdown blocks (the `data-vault-form`
// JSON spec from anton's response) — a malformed spec or a render
// glitch shouldn't take down the whole chat surface. Anything that
// throws inside DataVaultFormPanel falls through to a small inline
// notice with the error message; the rest of the app keeps working.

import { Component } from 'react';
import { Alert } from '../ui';
import i18n from '../../../lib/i18n';

export class FormErrorBoundary extends Component<React.PropsWithChildren, { error: Error | null }> {
  constructor(props: React.PropsWithChildren) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    diagnostic("renderer.cowork.components.datavault.FormErrorBoundary", "ERROR", "datavaultformpanel_render_crash", '[DataVaultFormPanel] render crash', error, info);
  }

  render() {
    if (this.state.error) {
      return (
        <Alert variant="danger" className="my-2">
          {i18n.t('dataVault.formCrashed', { ns: 'library' })} <code className="font-mono">{String(this.state.error?.message || this.state.error)}</code>
        </Alert>
      );
    }
    return this.props.children;
  }
}
