import { Component, type ReactNode } from 'react';

/**
 * Keeps one card's rendering error inside that card, so a bad bot can never blank the whole app.
 * It retries on the next data update (resetKey changes) in case the error came from half-loaded data.
 */
export class CardBoundary extends Component<
  { children: ReactNode; label: string; resetKey?: unknown },
  { error: Error | null; key: unknown }
> {
  override state = { error: null as Error | null, key: this.props.resetKey };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  static getDerivedStateFromProps(
    props: { resetKey?: unknown },
    state: { error: Error | null; key: unknown },
  ) {
    if (props.resetKey !== state.key) return { error: null, key: props.resetKey };
    return null;
  }

  override componentDidCatch(error: Error) {
    console.error('Card failed to render', error);
  }

  override render() {
    if (!this.state.error) return this.props.children;
    return (
      <div
        className="rounded-2xl border border-border-strong bg-surface p-4 text-[13px] text-muted"
        data-testid="card-error"
      >
        <div className="font-medium text-text">{this.props.label}</div>
        <div className="mt-1">This card couldn't be shown. It will try again on the next update.</div>
        <div className="mt-1 text-[11px] text-faint">{this.state.error.message}</div>
      </div>
    );
  }
}
