import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import fs from 'node:fs';

// single source of truth for colours: src/theme.css
const themeCss = fs.readFileSync(new URL('./src/theme.css', import.meta.url), 'utf8');
const themeColor = themeCss.match(/--manifest-color:\s*(#[0-9a-fA-F]{3,8})/)?.[1] ?? '#0E3B2E';

// The API listens on 127.0.0.1 only; browsers (and phones on the same Wi-Fi) reach it through this proxy.
const api = { '/api': { target: process.env.API_PROXY_TARGET ?? 'http://127.0.0.1:4200', changeOrigin: false, xfwd: true } };

export default defineConfig({
  server: { host: true, port: 5200, strictPort: true, proxy: api },
  preview: { port: 5200, strictPort: true, proxy: api },
  plugins: [
    react(),
    { name: 'theme-color-meta', transformIndexHtml: (html: string) => html.replace('%THEME_COLOR%', themeColor) },
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['apple-touch-icon.png', 'favicon.svg'],
      manifest: {
        name: 'Phunziro',
        short_name: 'Phunziro',
        description: 'School management: pupils, fees, attendance and results',
        theme_color: themeColor,
        background_color: themeCss.match(/--bg:\s*(#[0-9a-fA-F]{3,8})/)?.[1] ?? '#E3E9E6',
        display: 'standalone',
        start_url: '/',
        scope: '/',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/api\//],
        globPatterns: ['**/*.{js,css,html,png,svg}'],
      },
    }),
  ],
});
