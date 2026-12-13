import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

// Dev server proxies CAPE so the browser never sees the API token.
// Set CAPE_URL and CAPE_TOKEN in .env.local (never commit it).
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', '')
  const target = env.CAPE_URL || 'http://127.0.0.1:8000'
  const headers: Record<string, string> = env.CAPE_TOKEN ? { Authorization: `Token ${env.CAPE_TOKEN}` } : {}
  return {
    plugins: [react()],
    server: {
      host: true,
      proxy: {
        '/apiv2': { target, changeOrigin: true, headers },
        '/guac': { target, changeOrigin: true, ws: true },
        '/accounts': { target, changeOrigin: true },
        '/submit': { target, changeOrigin: true },
      },
    },
  }
})
