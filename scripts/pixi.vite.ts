import { defineConfig } from 'vite'
import { rook } from '../src/integrations/vite.ts'

export default defineConfig({
  plugins: [rook({ profile: false, declarations: false })],
  server: { open: '/examples/pixi.html' },
  build: { rollupOptions: { input: 'examples/pixi.html' } },
})
