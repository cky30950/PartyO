import { Component, StrictMode, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { Toaster } from 'sonner';
import { registerSW } from 'virtual:pwa-register';
import './index.css';
import App from './App';

// 主動檢查 PWA 新版本：每次切回前景或每 5 分鐘檢查一次，發現新版立即切換並自動重整
if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading) return;
    reloading = true;
    window.location.reload();
  });

  registerSW({
    immediate: true,
    onRegisteredSW(_swUrl, registration) {
      if (!registration) return;
      const checkForUpdate = () => {
        registration.update().catch(() => {});
      };
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          checkForUpdate();
        }
      });
      window.addEventListener('online', checkForUpdate);
      window.setInterval(checkForUpdate, 5 * 60 * 1000);
    },
  });
}

/**
 * Lazy chunk 載入失敗（例如部署後舊版快取指向已不存在的 chunk）時，
 * 顯示重新載入按鈕，唔好成個白畫面。
 */
class AppErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-slate-50 px-4 text-center">
        <p className="text-sm font-bold text-slate-800">載入唔到最新版本</p>
        <p className="max-w-sm text-xs text-slate-500">
          可能係網絡問題，或者啱啱更新咗版本。重新載入通常就可以解決。
        </p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="rounded-xl bg-brand-600 px-4 py-2 text-xs font-semibold text-white hover:bg-brand-700"
        >
          重新載入
        </button>
      </div>
    );
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Toaster position="top-center" toastOptions={{ className: 'rpg-toast' }} />
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </StrictMode>
);
