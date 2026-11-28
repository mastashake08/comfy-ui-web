import { fileURLToPath, URL } from 'node:url'
import { defineConfig, loadEnv } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'

// In dev, requests to /api (HTTP + websocket) are proxied to the ComfyUI server,
// so no CORS setup is needed. Override the target with COMFY_URL=http://host:port.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const target = env.COMFY_URL || 'http://127.0.0.1:8188'
  // ComfyUI rejects requests whose Origin doesn't match its own host (403), which breaks the
  // websocket and POST /prompt when proxied. Present the target as the origin instead.
  const proxy = {
    '/api': {
      target,
      changeOrigin: true,
      ws: true,
      configure(p) {
        const rewrite = (req) => req.getHeader('origin') && req.setHeader('origin', new URL(target).origin)
        p.on('proxyReq', rewrite)
        p.on('proxyReqWs', rewrite)
      },
    },
  }
  return {
    base: './',
    plugins: [
      vue(),
      tailwindcss(),
      VitePWA({
        registerType: 'prompt',
        includeAssets: ['favicon.ico', 'favicon.svg', 'apple-touch-icon-180x180.png'],
        manifest: {
          name: 'Comfy UI Web',
          short_name: 'ComfyWeb',
          description: 'A node-graph frontend for ComfyUI servers.',
          theme_color: '#1b1e27',
          background_color: '#1b1e27',
          display: 'standalone',
          orientation: 'any',
          start_url: './',
          scope: './',
          icons: [
            { src: 'pwa-64x64.png', sizes: '64x64', type: 'image/png' },
            { src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png' },
            { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png' },
            { src: 'maskable-icon-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          ],
        },
        workbox: {
          globPatterns: ['**/*.{js,css,html,svg,png,ico,woff2}'],
          // The ComfyUI API is live data: never serve it from cache or the SPA fallback.
          navigateFallbackDenylist: [/^\/api\//],
          runtimeCaching: [
            {
              urlPattern: ({ url }) => url.pathname.startsWith('/api/'),
              handler: 'NetworkOnly',
            },
            {
              urlPattern: /^https:\/\/fonts\.(googleapis|gstatic)\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts',
                expiration: { maxEntries: 20, maxAgeSeconds: 60 * 60 * 24 * 365 },
                cacheableResponse: { statuses: [0, 200] },
              },
            },
          ],
        },
        devOptions: { enabled: false },
      }),
    ],
    resolve: {
      alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
    },
    server: { proxy },
    preview: { proxy },
  }
})
