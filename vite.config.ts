import { defineConfig } from 'vite'

const local = {
  host: '127.0.0.1',
  port: 8888,
  strictPort: true,
  headers: { 'Referrer-Policy': 'no-referrer' },
}

export default defineConfig({ base: './', server: local, preview: local })
