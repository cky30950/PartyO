import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

/**
 * 按 URL 預載啱嗰個 view chunk（有 ?p= 載活動頁，否則載首頁），
 * 令佢同入口 chunk 平行下載，唔使等入口執行完先發現要載邊個。
 */
function preloadRouteChunk(): Plugin {
  return {
    name: 'partyo-preload-route-chunk',
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        if (!ctx.bundle) return html;
        const find = (prefix: string) =>
          Object.keys(ctx.bundle!).find(
            (file) => file.startsWith(`assets/${prefix}-`) && file.endsWith('.js')
          );
        const home = find('HomeView');
        const dashboard = find('PartyDashboard');
        const themeSwitcher = find('ThemeSwitcher');
        if (!home || !dashboard) return html;
        const script = `<script>(function(){var p=new URLSearchParams(location.search);var files=p.get('go')?[]:[p.get('p')||p.get('party')?${JSON.stringify(
          './' + dashboard
        )}:${JSON.stringify('./' + home)}${
          themeSwitcher ? `,${JSON.stringify('./' + themeSwitcher)}` : ''
        }];files.forEach(function(href){var l=document.createElement('link');l.rel='modulepreload';l.crossOrigin='';l.href=href;document.head.appendChild(l);});})();</script>`;
        return html.replace('</head>', `${script}</head>`);
      },
    },
  };
}

export default defineConfig({
  base: './',
  build: {
    rollupOptions: {
      output: {
        // React / Firebase 獨立成 chunk：可以平行下載，而且 app code 更新時
        // 唔使重新下載成個 vendor bundle（hash 不變就用返 cache）。
        manualChunks(id) {
          if (id.includes('node_modules/react/') || id.includes('node_modules/react-dom/') || id.includes('node_modules/scheduler/')) {
            return 'react';
          }
          // messaging 只喺推送功能用時先載入，唔好併入初始 firebase chunk
          if (id.includes('node_modules/@firebase/messaging') || id.includes('node_modules/firebase/messaging')) {
            return 'firebase-messaging';
          }
          if (id.includes('node_modules/firebase/') || id.includes('node_modules/@firebase/')) {
            return 'firebase';
          }
          return undefined;
        },
      },
    },
  },
  plugins: [
    react(),
    preloadRouteChunk(),
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: false,
      manifest: false,
      includeAssets: [],
      workbox: {
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        skipWaiting: true,
        // 只 precache app shell（入口 JS/CSS + html + 細 icon）。
        // 大 icon（192/512/apple-touch）同 lazy 分頁 chunk 唔再喺首次入站時
        // 背景下載晒，改為用時先經 runtime cache 保存。
        globPatterns: [
          'index.html',
          'assets/index-*.{js,css}',
          'assets/react-*.js',
          'assets/firebase-*.js',
          // 首頁／活動頁 route chunk 一併 precache，離線重開都入到；
          // 其餘分頁 chunk 用時先經 runtime cache 保存。
          'assets/HomeView-*.js',
          'assets/PartyDashboard-*.js',
          'assets/ThemeSwitcher-*.js',
          'assets/mediaApiBase-*.js',
          'assets/arrow-right-*.js',
          'assets/check-*.js',
          'icon.svg',
          'favicon-32.png',
          'manifest.webmanifest',
        ],
        globIgnores: ['**/firebase-messaging-sw.js', '**/firebase-messaging-*.js'],
        runtimeCaching: [
          {
            // hashed chunk 檔名不可變，CacheFirst 安全
            urlPattern: /\/assets\/[^/]+\.(?:js|css)$/,
            handler: 'CacheFirst',
            options: {
              cacheName: 'partyo-assets',
              expiration: {
                maxEntries: 80,
                maxAgeSeconds: 60 * 60 * 24 * 30,
              },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
        ],
      },
    }),
  ],
});
