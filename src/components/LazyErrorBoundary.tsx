import { Component, type ReactNode } from 'react';

/**
 * Lazy chunk 載入失敗（離線未快取／部署後舊 chunk 消失）時只隱藏該部分，
 * 唔好成個 app 白畫面。
 */
export class LazyErrorBoundary extends Component<
  { children: ReactNode; fallback?: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (this.state.failed) return this.props.fallback ?? null;
    return this.props.children;
  }
}
