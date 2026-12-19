import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';
import { viteSingleFile } from 'vite-plugin-singlefile';

/**
 * Strict CSP, production builds only (the dev server needs its own websocket).
 * frame-ancestors can't be set from a meta tag; the deploy bundles send it as a header.
 * connect-src: Pionex, the optional localhost relay, and the configured push service. Nothing else.
 */
function csp(pushUrl: string, relayUrl: string): Plugin {
  const connect = ["'self'", 'https://api.pionex.com', 'wss://ws.pionex.com', relayUrl, pushUrl]
    .filter(Boolean)
    .join(' ');
  const policy = [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src ${connect}`,
    "worker-src 'self'",
    "manifest-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "object-src 'none'",
  ].join('; ');
  return {
    name: 'gridwatch-csp',
    apply: 'build',
    transformIndexHtml: (html) =>
      html.replace('<!--CSP-->', `<meta http-equiv="Content-Security-Policy" content="${policy}">`),
  };
}

/**
 * `vite build --mode standalone`: one self-contained HTML file that opens with a double-click
 * (file://). Demo mode only, so it may contact nothing at all: connect-src 'none'.
 */
const STANDALONE_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'wasm-unsafe-eval'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  "connect-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "object-src 'none'",
].join('; ');

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  const relay = env.VITE_RELAY_URL ?? 'http://127.0.0.1:8788';
  if (mode === 'standalone') {
    return {
      plugins: [
        react(),
        tailwindcss(),
        viteSingleFile(),
        {
          name: 'gridwatch-standalone-csp',
          transformIndexHtml: (html: string) =>
            html
              .replace(
                '<!--CSP-->',
                `<meta http-equiv="Content-Security-Policy" content="${STANDALONE_CSP}">`,
              )
              .replace(/<link rel="icon"[^>]*>/, ''),
        },
      ],
      build: {
        target: 'es2022',
        outDir: 'dist-standalone',
        assetsInlineLimit: 100_000_000,
        chunkSizeWarningLimit: 5_000,
      },
    };
  }
  return {
    plugins: [
      react(),
      tailwindcss(),
      csp(env.VITE_PUSH_URL ?? '', relay),
      VitePWA({
        // Registered from src/main.tsx, and only on the web: the phone and Mac apps ship their files
        // inside the app, where a service worker would keep serving the previous version after an update.
        registerType: 'autoUpdate',
        injectRegister: false,
        includeAssets: ['icon.svg'],
        manifest: {
          name: 'GridPilot',
          short_name: 'GridPilot',
          description: 'Watch your Pionex grid bots and pause fast. Your key stays on your device.',
          theme_color: '#000000',
          background_color: '#000000',
          display: 'standalone',
          orientation: 'portrait',
          start_url: '.',
          icons: [
            { src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
            { src: 'icon-maskable.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'maskable' },
          ],
        },
        workbox: { globPatterns: ['**/*.{js,css,html,svg,woff2,wasm}'], navigateFallback: 'index.html' },
      }),
    ],
    build: {
      target: 'es2022',
      sourcemap: env.VITE_SOURCEMAP === 'true',
      assetsInlineLimit: 0,
      chunkSizeWarningLimit: 800,
    },
    server: { port: 5173, strictPort: true },
    preview: { port: 5173, strictPort: true },
  };
});
