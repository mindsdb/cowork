import { Component, type ReactNode } from 'react';
import { diagnostic } from '../shared/diagnostics';

interface Props {
  children: ReactNode;
  fallback: ReactNode;
  scope: string;
}

export class ErrorBoundary extends Component<Props, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error) {
    diagnostic(this.props.scope, 'ERROR', 'render_failed', error);
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}
